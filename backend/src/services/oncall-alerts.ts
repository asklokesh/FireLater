import type { PoolClient } from 'pg';
import { pool } from '../config/database.js';
import { tenantService } from './tenant.js';
import { oncallScheduleService } from './oncall.js';
import { notificationDeliveryService, type PageChannel } from './notification-delivery.js';
import { cancelEscalation, scheduleEscalation } from '../jobs/oncallEscalationQueue.js';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { getOffset } from '../utils/pagination.js';
import type { PaginationParams } from '../types/index.js';
import { DEFAULT_LANGUAGE, languageOf, sharedLanguage, translate } from '../i18n/index.js';
import { userLanguageService } from './user-language.js';

// ============================================
// ON-CALL ALERTS
// ============================================
// Lifecycle: triggered -> acknowledged | resolved | exhausted.
// The database holds the truth (step, cycle, next_escalation_at). The BullMQ
// job only says "look at this alert now", so running it twice is harmless.

export const ALERT_STATUSES = ['triggered', 'acknowledged', 'resolved', 'exhausted'] as const;
export type AlertStatus = (typeof ALERT_STATUSES)[number];

const PAGEABLE_PRIORITIES = ['critical', 'high'];
const CLOSED_ISSUE_STATUSES = ['resolved', 'closed', 'cancelled'];
const PAGE_CHANNELS: readonly PageChannel[] = ['email', 'slack', 'teams'];
const DELIVERY_BATCH_SIZE = 5;
const QUEUE_BATCH_SIZE = 100;
const DEFAULT_STEP_DELAY_MINUTES = 5;
const DEFAULT_REPEAT_COUNT = 3;
const DEFAULT_REPEAT_DELAY_MINUTES = 5;

export function isPageablePriority(priority: unknown): boolean {
  return typeof priority === 'string' && PAGEABLE_PRIORITIES.includes(priority);
}

export function isClosedIssueStatus(status: unknown): boolean {
  return typeof status === 'string' && CLOSED_ISSUE_STATUSES.includes(status);
}

export interface AlertActor {
  userId: string;
  /** Holds `oncall:manage` (or is an admin). */
  canManage: boolean;
}

export interface AlertFilters {
  status?: AlertStatus;
  applicationId?: string;
  scheduleId?: string;
  from?: Date;
  to?: Date;
}

export interface OncallAlert {
  id: string;
  issue_id: string;
  application_id: string;
  policy_id: string;
  status: AlertStatus;
  current_step: number;
  cycle: number;
  triggered_at: Date;
  next_escalation_at: Date | null;
  acknowledged_at: Date | null;
  acknowledged_by: string | null;
  resolved_at: Date | null;
}

export interface OncallAlertSummary extends OncallAlert {
  issue_number: string | null;
  issue_title: string | null;
  issue_priority: string | null;
  application_name: string | null;
  policy_name: string | null;
  acknowledged_by_name: string | null;
  /** Whole seconds (truncated) from triggered_at to acknowledged_at; null until acknowledged. */
  seconds_to_acknowledge: number | null;
  /** Same value as seconds_to_acknowledge, kept for existing clients. */
  time_to_acknowledge_seconds: number | null;
  /** Step the responder was paged at; the current step if they were not paged. */
  acknowledged_step: number | null;
}

export interface OncallAlertEvent {
  id: string;
  alert_id: string;
  event_type: 'notified' | 'escalated' | 'acknowledged' | 'resolved';
  step_number: number | null;
  cycle: number;
  user_id: string | null;
  user_name: string | null;
  channel: string | null;
  delivery_status: 'pending' | 'sent' | 'failed' | 'skipped' | 'cancelled' | null;
  details: Record<string, unknown>;
  created_at: Date;
}

interface EscalationStep {
  step_number: number;
  delay_minutes: number | null;
  notify_type: string;
  schedule_id: string | null;
  user_id: string | null;
  group_id: string | null;
  notification_channels: string[] | null;
}

interface NewEvent {
  type: OncallAlertEvent['event_type'];
  stepNumber?: number | null;
  cycle: number;
  userId?: string | null;
  channel?: PageChannel | null;
  deliveryStatus?: OncallAlertEvent['delivery_status'];
  details?: Record<string, unknown>;
}

interface PendingDelivery {
  id: string;
  channel: PageChannel;
  user_id: string | null;
  email: string | null;
  step_number: number | null;
  cycle: number;
  details: { reason?: string; recipients?: string[] };
}

interface OnCallRow {
  user_id: string;
  shift_type: string;
  original_user_id?: string | null;
}

/**
 * Overrides win over the primary shift they cover. An override that names the
 * user it replaces leaves other primaries on call; one that does not replaces
 * them all.
 */
export function effectiveOnCallUsers(rows: OnCallRow[]): string[] {
  const overrides = rows.filter((r) => r.shift_type === 'override');
  let selected = rows;
  if (overrides.length > 0) {
    const replacesAll = overrides.some((r) => !r.original_user_id);
    const replaced = new Set(overrides.map((r) => r.original_user_id));
    selected = replacesAll
      ? overrides
      : rows.filter((r) => r.shift_type === 'override' || !replaced.has(r.user_id));
  }
  return [...new Set(selected.map((r) => r.user_id))];
}

function stepChannels(step: EscalationStep): PageChannel[] {
  const channels = PAGE_CHANNELS.filter((c) => step.notification_channels?.includes(c));
  // Email is the default, also when a step only lists channels that cannot be paged yet (sms, phone).
  return channels.length > 0 ? channels : ['email'];
}

async function inTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function insertEvent(client: PoolClient, schema: string, alertId: string, event: NewEvent): Promise<void> {
  await client.query(
    `INSERT INTO ${schema}.oncall_alert_events
       (alert_id, event_type, step_number, cycle, user_id, channel, delivery_status, details)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      alertId,
      event.type,
      event.stepNumber ?? null,
      event.cycle,
      event.userId ?? null,
      event.channel ?? null,
      event.deliveryStatus ?? null,
      JSON.stringify(event.details ?? {}),
    ]
  );
}

async function cancelPendingDeliveries(client: PoolClient, schema: string, alertId: string): Promise<void> {
  await client.query(
    `UPDATE ${schema}.oncall_alert_events SET delivery_status = 'cancelled'
     WHERE alert_id = $1 AND delivery_status = 'pending'`,
    [alertId]
  );
}

/**
 * Run one queue operation per alert, a batch at a time. If a whole batch fails
 * the queue is unreachable, so the rest is skipped rather than timing out batch
 * after batch inside a request.
 */
async function forEachQueued(alertIds: string[], operation: (id: string) => Promise<void>): Promise<void> {
  for (let i = 0; i < alertIds.length; i += QUEUE_BATCH_SIZE) {
    const batch = alertIds.slice(i, i + QUEUE_BATCH_SIZE);
    const results = await Promise.allSettled(batch.map((id) => operation(id)));
    const failures = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failures.length > 0) {
      logger.warn(
        { err: failures[0].reason, alertIds: batch, failed: failures.length },
        'On-call escalation queue operation failed'
      );
    }
    if (failures.length === batch.length) return;
  }
}

/** A job that could not be cancelled is harmless: it re-reads the alert first. */
async function cancelJobs(alertIds: string[]): Promise<void> {
  await forEachQueued(alertIds, (id) => cancelEscalation(id));
}

class OncallAlertService {
  // ============================================
  // TRIGGER
  // ============================================

  /**
   * Create an alert for each of these issues that is open, critical or high, on
   * an application with a linked active schedule, and has no open alert yet.
   */
  async triggerForIssues(tenantSlug: string, issueIds: string[]): Promise<string[]> {
    if (issueIds.length === 0) return [];
    const schema = tenantService.getSchemaName(tenantSlug);

    const alertIds = await this.insertAlerts(pool, schema, issueIds, false);

    // The first job runs immediately and pages step 1. If Redis is unreachable
    // the reconcile sweep queues it later.
    await forEachQueued(alertIds, (id) => scheduleEscalation(tenantSlug, id, 0));

    if (alertIds.length > 0) {
      logger.info({ tenantSlug, alertIds }, 'On-call alerts triggered');
    }
    return alertIds;
  }

  private async insertAlerts(db: Pick<PoolClient, 'query'>, schema: string, issueIds: string[], manual: boolean): Promise<string[]> {
    const result = await db.query(
      `INSERT INTO ${schema}.oncall_alerts (issue_id, application_id, policy_id, next_escalation_at)
       SELECT i.id, i.application_id, p.id, NOW()
       FROM ${schema}.issues i
       CROSS JOIN (
         SELECT id FROM ${schema}.oncall_escalation_policies
         WHERE is_default = true AND is_active = true
         ORDER BY updated_at DESC
         LIMIT 1
       ) p
       WHERE i.id = ANY($1::uuid[])
         AND ($4::boolean OR i.priority = ANY($2::text[]))
         AND COALESCE(i.status, '') <> ALL($3::text[])
         AND EXISTS (
           SELECT 1 FROM ${schema}.oncall_schedule_applications sa
           JOIN ${schema}.oncall_schedules s ON s.id = sa.schedule_id AND s.is_active = true
           WHERE sa.application_id = i.application_id
         )
       ON CONFLICT (issue_id) WHERE status IN ('triggered', 'acknowledged') DO NOTHING
       RETURNING id`,
      [issueIds, PAGEABLE_PRIORITIES, CLOSED_ISSUE_STATUSES, manual]
    );
    return result.rows.map((r: { id: string }) => r.id);
  }

  async manuallyEscalateIssue(tenantSlug: string, issueId: string, actor: string | null, requestKey?: string, targetLevel?: number): Promise<void> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const newAlerts = await inTransaction(client => this.escalateIssueInTransaction(client, schema, issueId, actor, requestKey, targetLevel));
    await this.enqueueEscalations(tenantSlug, newAlerts);
  }

  async enqueueEscalations(tenant: string, ids: string[]) {
    await forEachQueued(ids, id => scheduleEscalation(tenant, id, 0));
  }

  async escalateIssueInTransaction(client: PoolClient, schema: string, issueId: string, actor: string | null,
    requestKey?: string, targetLevel?: number, source: 'manual'|'workflow' = actor ? 'manual' : 'workflow') {
    const issue = (await client.query(
      `SELECT id, status, escalation_level FROM ${schema}.issues WHERE id = $1 FOR UPDATE`, [issueId],
    )).rows[0];
    if (!issue) throw new NotFoundError('Issue', issueId);
    // Locking the issue serializes retries, status changes and simultaneous manual escalations.
    if (requestKey && (await client.query(
      `SELECT 1 FROM ${schema}.issue_status_history
       WHERE issue_id=$1 AND changed_by=$2 AND escalation_request_key=$3`, [issueId, actor, requestKey],
    )).rowCount) return [];
    if (isClosedIssueStatus(issue.status)) throw new BadRequestError('Reopen this issue before escalating it.');

    if (targetLevel !== undefined && issue.escalation_level >= targetLevel) return [];
    const created = await this.insertAlerts(client, schema, [issueId], true);
    const alertId = created[0] ?? (await client.query(
      `SELECT id FROM ${schema}.oncall_alerts WHERE issue_id=$1 AND status IN ('triggered','acknowledged')`, [issueId],
    )).rows[0]?.id;
    const update = await client.query(
      `UPDATE ${schema}.issues SET escalation_level = COALESCE($2::integer, escalation_level + 1), escalated_at = NOW(),
       updated_at = GREATEST(NOW(), updated_at + interval '1 millisecond') WHERE id=$1 RETURNING escalation_level`, [issueId, targetLevel ?? null],
    );
    const outcome = created.length ? 'On-call paging queued.'
      : alertId ? 'The existing on-call alert remains active.' : 'No active on-call schedule and default escalation policy matched this issue.';
    await client.query(
      `INSERT INTO ${schema}.issue_status_history
       (issue_id, from_status, to_status, changed_by, reason, escalation_alert_id, escalation_request_key)
       VALUES ($1,$2,$2,$3,$4,$5,$6)`,
      [issueId, issue.status, actor, `${source === 'manual' ? 'Manually escalated' : 'Workflow escalated'} to level ${update.rows[0].escalation_level}. ${outcome}`, alertId ?? null, requestKey ?? null],
    );
    return created;
  }

  /** Issue write paths call this; paging problems never fail the issue write. */
  async handleIssuesRaised(tenantSlug: string, issueIds: string[]): Promise<void> {
    try {
      await this.triggerForIssues(tenantSlug, issueIds);
    } catch (error) {
      logger.error({ err: error, tenantSlug, issueIds }, 'Failed to trigger on-call alerts');
    }
  }

  /**
   * Resolve alerts whose issue is resolved, closed or deleted. Pass null to
   * check every alert in the tenant.
   */
  async resolveForClosedIssues(tenantSlug: string, issueIds: string[] | null, userId?: string): Promise<string[]> {
    if (issueIds && issueIds.length === 0) return [];
    const schema = tenantService.getSchemaName(tenantSlug);

    const result = await pool.query(
      `WITH closed AS (
         UPDATE ${schema}.oncall_alerts a
         SET status = 'resolved', resolved_at = NOW(), next_escalation_at = NULL
         WHERE a.status <> 'resolved'
           AND ($1::uuid[] IS NULL OR a.issue_id = ANY($1::uuid[]))
           AND NOT EXISTS (
             SELECT 1 FROM ${schema}.issues i
             WHERE i.id = a.issue_id AND COALESCE(i.status, '') <> ALL($2::text[])
           )
         RETURNING a.id, a.current_step, a.cycle
       ), logged AS (
         INSERT INTO ${schema}.oncall_alert_events (alert_id, event_type, step_number, cycle, user_id, details)
         SELECT id, 'resolved', NULLIF(current_step, 0), cycle, $3::uuid, '{"reason": "issue_closed"}'::jsonb
         FROM closed
       )
       SELECT id FROM closed`,
      [issueIds, CLOSED_ISSUE_STATUSES, userId ?? null]
    );
    const alertIds: string[] = result.rows.map((r: { id: string }) => r.id);
    if (alertIds.length > 0) {
      // A separate statement: it takes a new snapshot, so it also sees the pending
      // notifications of a step that was firing (and had to commit first, as it
      // holds the alert row lock) while the statement above waited for that lock.
      await pool.query(
        `UPDATE ${schema}.oncall_alert_events SET delivery_status = 'cancelled'
         WHERE alert_id = ANY($1::uuid[]) AND delivery_status = 'pending'`,
        [alertIds]
      );
    }
    await cancelJobs(alertIds);
    return alertIds;
  }

  async handleIssuesClosed(tenantSlug: string, issueIds: string[], userId?: string): Promise<void> {
    try {
      await this.resolveForClosedIssues(tenantSlug, issueIds, userId);
    } catch (error) {
      // The escalation job and the reconcile sweep re-check the issue.
      logger.error({ err: error, tenantSlug, issueIds }, 'Failed to resolve on-call alerts for closed issues');
    }
  }

  // ============================================
  // STEP EXECUTION AND ESCALATION
  // ============================================

  /**
   * Do whatever is due for an alert: finish unsent notifications, then fire the
   * next step if its time has come. Returns the milliseconds until the alert
   * needs attention again, or null when it never will.
   */
  async processAlert(tenantSlug: string, alertId: string): Promise<number | null> {
    await this.deliverPending(tenantSlug, alertId);
    await this.advanceIfDue(tenantSlug, alertId);
    await this.deliverPending(tenantSlug, alertId);
    return this.millisecondsUntilDue(tenantSlug, alertId);
  }

  async millisecondsUntilDue(tenantSlug: string, alertId: string): Promise<number | null> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const result = await pool.query(
      `SELECT GREATEST(CEIL(EXTRACT(EPOCH FROM (next_escalation_at - NOW())) * 1000), 0) AS delay_ms
       FROM ${schema}.oncall_alerts
       WHERE id = $1 AND status = 'triggered'`,
      [alertId]
    );
    return result.rows.length > 0 ? Number(result.rows[0].delay_ms) : null;
  }

  private async advanceIfDue(tenantSlug: string, alertId: string): Promise<void> {
    const schema = tenantService.getSchemaName(tenantSlug);

    const closedIssueId = await inTransaction(async (client) => {
      // The row lock serialises this with acknowledge and resolve.
      const found = await client.query(
        `SELECT a.*, i.status AS issue_status, i.id AS found_issue_id,
                (a.next_escalation_at <= NOW()) AS due
         FROM ${schema}.oncall_alerts a
         LEFT JOIN ${schema}.issues i ON i.id = a.issue_id
         WHERE a.id = $1
         FOR UPDATE OF a`,
        [alertId]
      );
      const alert = found.rows[0];
      if (!alert || alert.status !== 'triggered') return null;
      if (!alert.found_issue_id || isClosedIssueStatus(alert.issue_status)) return alert.issue_id as string;
      if (!alert.due) return null;

      const steps: EscalationStep[] = (await client.query(
        `SELECT * FROM ${schema}.oncall_escalation_steps WHERE policy_id = $1 ORDER BY step_number`,
        [alert.policy_id]
      )).rows;
      const policy = (await client.query(
        `SELECT repeat_count, repeat_delay_minutes FROM ${schema}.oncall_escalation_policies WHERE id = $1`,
        [alert.policy_id]
      )).rows[0];
      const repeatCount: number = policy?.repeat_count ?? DEFAULT_REPEAT_COUNT;
      const repeatDelay: number = policy?.repeat_delay_minutes ?? DEFAULT_REPEAT_DELAY_MINUTES;

      // cycle 0 is the first pass; repeats are cycles 1..repeat_count.
      let cycle: number = alert.cycle;
      let step = steps.find((s) => s.step_number > alert.current_step);
      if (!step && cycle < repeatCount) {
        step = steps[0];
        if (step) cycle += 1;
      }

      if (!step) {
        await this.exhaust(client, schema, alert);
        return null;
      }

      if (alert.current_step > 0) {
        await insertEvent(client, schema, alertId, {
          type: 'escalated',
          stepNumber: step.step_number,
          cycle,
          details: { from_step: alert.current_step, from_cycle: alert.cycle },
        });
      }
      await this.queueStepNotifications(client, tenantSlug, schema, alertId, step, cycle);

      const isLastStep = !steps.some((s) => s.step_number > step!.step_number);
      // The last step keeps its own response window, then the repeat delay applies.
      const delayMinutes =
        (step.delay_minutes ?? DEFAULT_STEP_DELAY_MINUTES) +
        (isLastStep && cycle < repeatCount ? repeatDelay : 0);

      await client.query(
        `UPDATE ${schema}.oncall_alerts
         SET current_step = $2, cycle = $3, next_escalation_at = NOW() + make_interval(mins => $4::int)
         WHERE id = $1`,
        [alertId, step.step_number, cycle, delayMinutes]
      );
      logger.info({ tenantSlug, alertId, step: step.step_number, cycle }, 'On-call escalation step fired');
      return null;
    });

    if (closedIssueId) {
      await this.resolveForClosedIssues(tenantSlug, [closedIssueId]);
    }
  }

  private async resolveStepTargets(
    client: PoolClient,
    tenantSlug: string,
    schema: string,
    step: EscalationStep
  ): Promise<string[]> {
    if (step.notify_type === 'user') {
      return step.user_id ? [step.user_id] : [];
    }
    if (step.notify_type === 'group') {
      const members = await client.query(
        `SELECT user_id FROM ${schema}.group_members WHERE group_id = $1`,
        [step.group_id]
      );
      return members.rows.map((r: { user_id: string }) => r.user_id);
    }
    // whoIsOnCall without a schedule id would return every schedule.
    if (step.notify_type === 'schedule' && step.schedule_id) {
      const rows = await oncallScheduleService.whoIsOnCall(tenantSlug, step.schedule_id);
      return effectiveOnCallUsers(rows as OnCallRow[]);
    }
    return [];
  }

  private async queueStepNotifications(
    client: PoolClient,
    tenantSlug: string,
    schema: string,
    alertId: string,
    step: EscalationStep,
    cycle: number
  ): Promise<void> {
    const targets = await this.resolveStepTargets(client, tenantSlug, schema, step);
    const details = { notify_type: step.notify_type, ...(step.schedule_id ? { schedule_id: step.schedule_id } : {}) };
    const base = { type: 'notified' as const, stepNumber: step.step_number, cycle };

    for (const channel of stepChannels(step)) {
      if (channel !== 'email') {
        await insertEvent(client, schema, alertId, {
          ...base, channel, deliveryStatus: 'pending', details: { ...details, recipients: targets },
        });
      } else if (targets.length === 0) {
        logger.warn({ tenantSlug, alertId, step: step.step_number }, 'Escalation step has nobody to page');
        await insertEvent(client, schema, alertId, {
          ...base, channel, deliveryStatus: 'skipped', details: { ...details, reason: 'no_targets' },
        });
      } else {
        for (const userId of targets) {
          await insertEvent(client, schema, alertId, {
            ...base, channel, userId, deliveryStatus: 'pending', details,
          });
        }
      }
    }
  }

  /** Nobody answered: stop paging and tell the application owner. */
  private async exhaust(client: PoolClient, schema: string, alert: OncallAlert): Promise<void> {
    await client.query(
      `UPDATE ${schema}.oncall_alerts SET status = 'exhausted', next_escalation_at = NULL WHERE id = $1`,
      [alert.id]
    );
    await insertEvent(client, schema, alert.id, {
      type: 'escalated',
      cycle: alert.cycle,
      details: { reason: 'exhausted', from_step: alert.current_step, to: 'application_owner' },
    });

    // The owning user, or the members of the owning group when no user is set.
    const owners = await client.query(
      `SELECT a.owner_user_id AS user_id FROM ${schema}.applications a
        WHERE a.id = $1 AND a.owner_user_id IS NOT NULL
       UNION
       SELECT gm.user_id FROM ${schema}.applications a
        JOIN ${schema}.group_members gm ON gm.group_id = a.owner_group_id
        WHERE a.id = $1 AND a.owner_user_id IS NULL`,
      [alert.application_id]
    );
    const base = { type: 'notified' as const, cycle: alert.cycle, channel: 'email' as const };
    if (owners.rows.length === 0) {
      logger.warn({ alertId: alert.id }, 'On-call alert exhausted and the application has no owner');
      await insertEvent(client, schema, alert.id, {
        ...base, deliveryStatus: 'skipped', details: { reason: 'exhausted', skipped: 'no_owner' },
      });
    }
    for (const owner of owners.rows) {
      await insertEvent(client, schema, alert.id, {
        ...base, userId: owner.user_id, deliveryStatus: 'pending', details: { reason: 'exhausted' },
      });
    }
  }

  /**
   * Send the notifications recorded for an alert. Each one is marked after it is
   * sent, so a crash resends at most the message that was in flight. The alert
   * is re-read before every send: nothing goes out once it has been handled.
   */
  private async deliverPending(tenantSlug: string, alertId: string): Promise<void> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const pending = await pool.query(
      `SELECT e.id, e.channel, e.user_id, e.step_number, e.cycle, e.details, u.email
       FROM ${schema}.oncall_alert_events e
       LEFT JOIN ${schema}.users u ON u.id = e.user_id
       WHERE e.alert_id = $1 AND e.event_type = 'notified' AND e.delivery_status = 'pending'
       ORDER BY e.created_at, e.id`,
      [alertId]
    );
    const rows: PendingDelivery[] = pending.rows;

    for (let i = 0; i < rows.length; i += DELIVERY_BATCH_SIZE) {
      await Promise.all(
        rows.slice(i, i + DELIVERY_BATCH_SIZE).map((row) => this.deliverOne(tenantSlug, schema, alertId, row))
      );
    }
  }

  private async deliverOne(tenantSlug: string, schema: string, alertId: string, row: PendingDelivery): Promise<void> {
    const recipients = row.details.recipients ?? [];
    const current = await pool.query(
      `SELECT a.status, i.issue_number, i.title, i.priority, i.status AS issue_status, i.id AS issue_id,
              app.name AS application_name,
              (SELECT string_agg(u.name, ', ' ORDER BY u.name) FROM ${schema}.users u
                WHERE u.id = ANY($2::uuid[])) AS recipient_names,
              (SELECT array_agg(u.preferred_language) FROM ${schema}.users u
                WHERE u.id = ANY($2::uuid[])) AS recipient_languages
       FROM ${schema}.oncall_alerts a
       LEFT JOIN ${schema}.issues i ON i.id = a.issue_id
       LEFT JOIN ${schema}.applications app ON app.id = a.application_id
       WHERE a.id = $1`,
      [alertId, recipients]
    );
    const alert = current.rows[0];
    const exhausted = row.details.reason === 'exhausted';
    // A closed issue is left pending here; resolving the alert cancels it.
    if (!alert || alert.status !== (exhausted ? 'exhausted' : 'triggered')) return;
    if (!alert.issue_id || isClosedIssueStatus(alert.issue_status)) return;

    // An email goes to one person, in their language. A chat channel is shared: it reads in the
    // language the paged people have in common, else English.
    const language = row.channel === 'email' && row.email
      ? languageOf(await userLanguageService.forEmail(tenantSlug, row.email)) ?? DEFAULT_LANGUAGE
      : sharedLanguage(alert.recipient_languages ?? []);
    const say = (key: string, params?: Record<string, string | number>) => translate(language, 'email', key, params);
    const lines = [
      say('pageApplication', { name: alert.application_name ?? say('pageUnknown') }),
      exhausted ? say('pageExhausted') : say('pageStep', { step: String(row.step_number), cycle: String(row.cycle) }),
    ];
    if (row.channel !== 'email') {
      lines.push(say('pagePaged', { names: alert.recipient_names ?? say('pageNobody') }));
    }
    lines.push(say('pageAcknowledge', { how: `POST /v1/oncall/alerts/${alertId}/acknowledge` }));

    const result = await notificationDeliveryService.deliverPage(
      tenantSlug,
      row.channel,
      {
        title: `${say(exhausted ? 'pageUnacknowledged' : 'pageTitle')}: ${alert.issue_number} (${alert.priority}) ${alert.title}`,
        body: lines.join('\n'),
        entityId: alertId,
        language,
      },
      row.email ?? undefined
    );

    await pool.query(
      `UPDATE ${schema}.oncall_alert_events
       SET delivery_status = $2, details = details || $3::jsonb
       WHERE id = $1`,
      [row.id, result.success ? 'sent' : 'failed', JSON.stringify(result.error ? { error: result.error } : {})]
    );
  }

  /**
   * Repair anything the queue lost (Redis outage or flush, exhausted retries, a
   * crash right after the alert was created) and resolve alerts for issues
   * closed outside the issue service.
   */
  async reconcile(tenantSlug: string): Promise<void> {
    const schema = tenantService.getSchemaName(tenantSlug);
    await this.resolveForClosedIssues(tenantSlug, null);

    // Nothing is sent for an alert that is resolved or acknowledged, so a
    // notification still pending on one is residue; clear it so it is not queued forever.
    await pool.query(
      `UPDATE ${schema}.oncall_alert_events SET delivery_status = 'cancelled'
       WHERE delivery_status = 'pending'
         AND alert_id IN (SELECT id FROM ${schema}.oncall_alerts WHERE status IN ('resolved', 'acknowledged'))`
    );

    const open = await pool.query(
      `SELECT a.id,
              CASE WHEN EXISTS (SELECT 1 FROM ${schema}.oncall_alert_events e
                                 WHERE e.alert_id = a.id AND e.delivery_status = 'pending')
                   THEN 0
                   ELSE GREATEST(CEIL(EXTRACT(EPOCH FROM (a.next_escalation_at - NOW())) * 1000), 0)
              END AS delay_ms
       FROM ${schema}.oncall_alerts a
       WHERE a.status = 'triggered'
          OR (a.status = 'exhausted'
              AND a.id IN (SELECT alert_id FROM ${schema}.oncall_alert_events WHERE delivery_status = 'pending'))`
    );
    for (const row of open.rows) {
      await scheduleEscalation(tenantSlug, row.id, Number(row.delay_ms ?? 0));
    }
  }

  // ============================================
  // ACKNOWLEDGE AND RESOLVE
  // ============================================

  async acknowledge(tenantSlug: string, alertId: string, actor: AlertActor) {
    return this.respond(tenantSlug, alertId, actor, 'acknowledged');
  }

  async resolve(tenantSlug: string, alertId: string, actor: AlertActor) {
    return this.respond(tenantSlug, alertId, actor, 'resolved');
  }

  private async respond(
    tenantSlug: string,
    alertId: string,
    actor: AlertActor,
    action: 'acknowledged' | 'resolved'
  ): Promise<OncallAlertSummary & { events: OncallAlertEvent[] }> {
    const schema = tenantService.getSchemaName(tenantSlug);

    await inTransaction(async (client) => {
      const found = await client.query(
        `SELECT * FROM ${schema}.oncall_alerts WHERE id = $1 FOR UPDATE`,
        [alertId]
      );
      const alert: OncallAlert | undefined = found.rows[0];
      if (!alert) {
        throw new NotFoundError('On-call alert', alertId);
      }

      // Paged at this or an earlier step; owner notifications have no step.
      const paged = await client.query(
        `SELECT step_number FROM ${schema}.oncall_alert_events
         WHERE alert_id = $1 AND event_type = 'notified' AND step_number IS NOT NULL
           AND (user_id = $2::uuid OR details->'recipients' ? $3::text)
         ORDER BY created_at DESC
         LIMIT 1`,
        [alertId, actor.userId, actor.userId]
      );
      if (!actor.canManage && paged.rows.length === 0) {
        throw new ForbiddenError(`Only a paged user or an on-call manager can mark this alert ${action}`);
      }

      if (alert.status === 'resolved' || alert.status === action) {
        throw new ConflictError(`Alert is already ${alert.status}`);
      }

      try {
        await client.query(
          action === 'acknowledged'
            ? `UPDATE ${schema}.oncall_alerts
               SET status = 'acknowledged', acknowledged_at = NOW(), acknowledged_by = $2, next_escalation_at = NULL
               WHERE id = $1`
            : `UPDATE ${schema}.oncall_alerts
               SET status = 'resolved', resolved_at = NOW(), next_escalation_at = NULL
               WHERE id = $1`,
          action === 'acknowledged' ? [alertId, actor.userId] : [alertId]
        );
      } catch (error) {
        // An exhausted alert cannot be reopened while a newer alert is open.
        if ((error as { code?: string }).code === '23505') {
          throw new ConflictError('A newer alert is already open for this issue');
        }
        throw error;
      }

      await cancelPendingDeliveries(client, schema, alertId);
      await insertEvent(client, schema, alertId, {
        type: action,
        stepNumber: paged.rows[0]?.step_number ?? (alert.current_step || null),
        cycle: alert.cycle,
        userId: actor.userId,
        details: { current_step: alert.current_step },
      });
    });

    await cancelJobs([alertId]);
    logger.info({ tenantSlug, alertId, userId: actor.userId }, `On-call alert ${action}`);
    return this.findById(tenantSlug, alertId);
  }

  // ============================================
  // READ
  // ============================================
  // Not cached: the escalation worker changes alerts continuously.

  private summarySelect(schema: string): string {
    return `
      SELECT a.*, i.issue_number, i.title AS issue_title, i.priority AS issue_priority,
             app.name AS application_name, p.name AS policy_name, u.name AS acknowledged_by_name,
             FLOOR(EXTRACT(EPOCH FROM (a.acknowledged_at - a.triggered_at)))::int AS seconds_to_acknowledge,
             FLOOR(EXTRACT(EPOCH FROM (a.acknowledged_at - a.triggered_at)))::int AS time_to_acknowledge_seconds,
             (SELECT e.step_number FROM ${schema}.oncall_alert_events e
               WHERE e.alert_id = a.id AND e.event_type = 'acknowledged' LIMIT 1) AS acknowledged_step
      FROM ${schema}.oncall_alerts a
      LEFT JOIN ${schema}.issues i ON i.id = a.issue_id
      LEFT JOIN ${schema}.applications app ON app.id = a.application_id
      LEFT JOIN ${schema}.oncall_escalation_policies p ON p.id = a.policy_id
      LEFT JOIN ${schema}.users u ON u.id = a.acknowledged_by`;
  }

  async list(
    tenantSlug: string,
    pagination: PaginationParams,
    filters: AlertFilters = {}
  ): Promise<{ alerts: OncallAlertSummary[]; total: number }> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const conditions: string[] = [];
    const values: unknown[] = [];
    const add = (condition: (placeholder: string) => string, value: unknown) => {
      values.push(value);
      conditions.push(condition(`$${values.length}`));
    };

    if (filters.status) add((p) => `a.status = ${p}`, filters.status);
    if (filters.applicationId) add((p) => `a.application_id = ${p}`, filters.applicationId);
    if (filters.scheduleId) {
      add((p) => `EXISTS (SELECT 1 FROM ${schema}.oncall_schedule_applications sa
        WHERE sa.application_id = a.application_id AND sa.schedule_id = ${p})`, filters.scheduleId);
    }
    if (filters.from) add((p) => `a.triggered_at >= ${p}`, filters.from);
    if (filters.to) add((p) => `a.triggered_at <= ${p}`, filters.to);
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const count = await pool.query(`SELECT COUNT(*) FROM ${schema}.oncall_alerts a ${where}`, values);
    const result = await pool.query(
      `${this.summarySelect(schema)} ${where}
       ORDER BY a.triggered_at DESC, a.id
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, pagination.perPage, getOffset(pagination)]
    );

    return { alerts: result.rows, total: parseInt(count.rows[0].count, 10) };
  }

  async findById(tenantSlug: string, alertId: string): Promise<OncallAlertSummary & { events: OncallAlertEvent[] }> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const result = await pool.query(`${this.summarySelect(schema)} WHERE a.id = $1`, [alertId]);
    if (result.rows.length === 0) {
      throw new NotFoundError('On-call alert', alertId);
    }
    const events = await pool.query(
      `SELECT e.*, u.name AS user_name
       FROM ${schema}.oncall_alert_events e
       LEFT JOIN ${schema}.users u ON u.id = e.user_id
       WHERE e.alert_id = $1
       ORDER BY e.created_at, e.id`,
      [alertId]
    );
    return { ...result.rows[0], events: events.rows };
  }
}

export const oncallAlertService = new OncallAlertService();
