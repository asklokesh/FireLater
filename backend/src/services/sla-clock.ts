/**
 * The SLA clock of one issue: due dates, pause and resume, and warnings.
 *
 * The calendar, pause statuses and warning thresholds in force when an issue is
 * raised are copied onto it (issues.sla_snapshot), so later edits to a policy
 * or calendar only affect new issues.
 */
import { pool } from '../config/database.js';
import { tenantService } from './tenant.js';
import { logger } from '../utils/logger.js';
import { invalidateOperationalData } from './operations-cache.js';
import {
  addBusinessMinutes,
  businessMsBetween,
  type BusinessCalendar,
} from '../utils/businessTime.js';

export type SlaMetric = 'response_time' | 'resolution_time';

export const DEFAULT_WARNING_PERCENTAGES = [75, 90];
export const PAUSABLE_STATUSES = ['new', 'assigned', 'in_progress', 'pending'] as const;

export interface SlaSnapshot {
  calendar: (BusinessCalendar & { name: string }) | null;
  targets: Partial<Record<SlaMetric, { minutes: number; businessHours: boolean }>>;
  pauseStatuses: string[];
  warningPercentages: number[];
  /** The priority `targets` belong to, and when the clock started. */
  priority: string;
  startedAt: string;
  /** Every priority's targets, so that a priority change can move the due dates. */
  byPriority: Record<string, SlaSnapshot['targets']>;
  /** All time spent paused: what a 24x7 target is owed. sla_paused_minutes counts calendar time only. */
  pausedWallMs?: number;
}

export interface SlaClock {
  policyId: string | null;
  responseDueAt: Date | null;
  resolutionDueAt: Date | null;
  snapshot: SlaSnapshot | null;
  /** Set when the issue is raised in a status that already pauses the clock. */
  pausedAt: Date | null;
}

interface Queryable {
  query: (text: string, values?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }>;
}

const METRICS: Array<{ metric: SlaMetric; label: 'response' | 'resolution'; due: string; done: string }> = [
  { metric: 'response_time', label: 'response', due: 'response_due_at', done: 'first_response_at' },
  { metric: 'resolution_time', label: 'resolution', due: 'resolution_due_at', done: 'resolved_at' },
];

/** The calendar a metric runs on; null is 24x7. */
function calendarFor(snapshot: SlaSnapshot | null, metric: SlaMetric): BusinessCalendar | null {
  if (!snapshot || snapshot.targets[metric]?.businessHours === false) return null;
  return snapshot.calendar;
}

async function loadCalendar(
  db: Queryable,
  schema: string,
  calendarId: string
): Promise<SlaSnapshot['calendar']> {
  const result = await db.query(
    `SELECT c.name, c.timezone, c.working_windows,
            ARRAY(SELECT to_char(h.date, 'YYYY-MM-DD') FROM ${schema}.sla_calendar_holidays h
                  WHERE h.calendar_id = c.id ORDER BY h.date) AS holidays
     FROM ${schema}.sla_calendars c WHERE c.id = $1`,
    [calendarId]
  );
  const row = result.rows[0];
  if (!row) return null;
  return { name: row.name, timezone: row.timezone, windows: row.working_windows, holidays: row.holidays };
}

/** Due dates for a new issue under the tenant's default issue policy. */
export async function buildIssueSlaClock(
  db: Queryable,
  schema: string,
  priority: string,
  start: Date,
  status = 'new'
): Promise<SlaClock> {
  const result = await db.query(
    `SELECT sp.id, sp.calendar_id, sp.pause_statuses, sp.warning_percentages,
            st.target_minutes, st.metric_type, st.business_hours_only,
            (SELECT json_agg(a) FROM ${schema}.sla_targets a WHERE a.policy_id = sp.id) AS all_targets
     FROM ${schema}.sla_policies sp
     JOIN ${schema}.sla_targets st ON sp.id = st.policy_id
     WHERE sp.entity_type = 'issue' AND sp.is_default = true
     AND st.priority = $1`,
    [priority]
  );

  const clock: SlaClock = {
    policyId: null,
    responseDueAt: null,
    resolutionDueAt: null,
    snapshot: null,
    pausedAt: null,
  };
  const policy = result.rows[0];
  if (!policy) return clock;

  const snapshot: SlaSnapshot = {
    calendar: policy.calendar_id ? await loadCalendar(db, schema, policy.calendar_id) : null,
    targets: {},
    pauseStatuses: policy.pause_statuses ?? [],
    warningPercentages: policy.warning_percentages ?? DEFAULT_WARNING_PERCENTAGES,
    priority,
    startedAt: start.toISOString(),
    byPriority: {},
  };
  for (const target of policy.all_targets ?? []) {
    if (target.metric_type !== 'response_time' && target.metric_type !== 'resolution_time') continue;
    (snapshot.byPriority[target.priority] ??= {})[target.metric_type as SlaMetric] = {
      minutes: target.target_minutes,
      businessHours: target.business_hours_only !== false,
    };
  }

  for (const row of result.rows) {
    clock.policyId = row.id;
    if (row.metric_type !== 'response_time' && row.metric_type !== 'resolution_time') continue;
    const metric: SlaMetric = row.metric_type;
    snapshot.targets[metric] = { minutes: row.target_minutes, businessHours: row.business_hours_only !== false };
    const due = addBusinessMinutes(start, row.target_minutes, calendarFor(snapshot, metric));
    if (metric === 'response_time') clock.responseDueAt = due;
    else clock.resolutionDueAt = due;
  }

  clock.snapshot = snapshot;
  if (snapshot.pauseStatuses.includes(status)) clock.pausedAt = start;
  return clock;
}

/** True when the target was already missed at `asOf`; its due date is then history. */
function missed(issue: Record<string, any>, due: string, done: string, asOf: Date): boolean {
  if (!issue[done]) return false;
  const doneAt = new Date(issue[done]);
  return doneAt <= asOf && doneAt > new Date(issue[due]);
}

/**
 * After a priority change under a policy with a calendar, recompute the unfinished targets from the start of
 * the clock under the new priority, keeping the time already spent paused.
 * Updates `issue` in place; false when there is nothing to change. A 24x7
 * policy keeps its due dates, as it did before calendars existed.
 */
function applyPriority(issue: Record<string, any>): boolean {
  const snapshot: SlaSnapshot = issue.sla_snapshot;
  const targets = snapshot.byPriority?.[issue.priority];
  if (!snapshot.calendar || !targets || issue.priority === snapshot.priority) return false;

  snapshot.priority = issue.priority;
  snapshot.targets = targets;
  for (const { metric, due, done } of METRICS) {
    if (issue[done]) continue;
    const target = targets[metric];
    const calendar = calendarFor(snapshot, metric);
    const pausedMinutes = calendar ? issue.sla_paused_minutes : (snapshot.pausedWallMs ?? 0) / 60_000;
    issue[due] = target
      ? addBusinessMinutes(
          addBusinessMinutes(new Date(snapshot.startedAt), target.minutes, calendar),
          pausedMinutes,
          calendar
        )
      : null;
  }
  return true;
}

/**
 * Bring the clocks of issues in line with their status and priority. Entering a
 * pause status records sla_paused_at; leaving it moves both due dates out by
 * the business time spent paused. Safe to call after any write, any number of
 * times.
 */
export async function syncSlaClock(tenantSlug: string, issueIds: string[], now = new Date()): Promise<string[]> {
  if (issueIds.length === 0) return [];
  const schema = tenantService.getSchemaName(tenantSlug);
  const client = await pool.connect();
  let changed: string[];
  try {
    await client.query('BEGIN');
    changed = await syncSlaInTransaction(client, schema, issueIds, now);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  if (changed.length > 0) {
    await invalidateOperationalData(tenantSlug, 'issues', changed);
  }
  return changed;
}

/** A status writer uses its existing locks so a second writer cannot skip a pause interval. */
export async function syncSlaInTransaction(client: Queryable, schema: string, issueIds: string[], now: Date) {
  if (!issueIds.length) return [];
  const changed: string[] = [];
  const result = await client.query(
    `SELECT id, status, priority, sla_snapshot, sla_paused_at, sla_paused_minutes,
            response_due_at, resolution_due_at, first_response_at, resolved_at
     FROM ${schema}.issues
     WHERE id = ANY($1) AND sla_snapshot IS NOT NULL
     ORDER BY id FOR UPDATE`,
    [issueIds]
  );

  for (const issue of result.rows) {
    const snapshot: SlaSnapshot = issue.sla_snapshot;
    const shouldPause = snapshot.pauseStatuses.includes(issue.status);

    if (applyPriority(issue)) {
      await client.query(
        `UPDATE ${schema}.issues
         SET response_due_at = $2, resolution_due_at = $3, sla_snapshot = $4, updated_at = GREATEST(updated_at, NOW())
         WHERE id = $1`,
        [issue.id, issue.response_due_at, issue.resolution_due_at, JSON.stringify(snapshot)]
      );
      changed.push(issue.id);
    }

    if (shouldPause && !issue.sla_paused_at) {
      await client.query(
        `UPDATE ${schema}.issues SET sla_paused_at = $2 WHERE id = $1`,
        [issue.id, now]
      );
      changed.push(issue.id);
    } else if (!shouldPause && issue.sla_paused_at) {
      const pausedAt = new Date(issue.sla_paused_at);
      const [responseDue, resolutionDue] = METRICS.map(({ metric, due, done }) => {
        if (!issue[due]) return null;
        // Moving it would make a late response or resolution look on time.
        if (missed(issue, due, done, pausedAt)) return issue[due];
        const calendar = calendarFor(snapshot, metric);
        // A target completed during the pause only waited until then; moving it
        // by the whole pause could make a late one look on time.
        const doneAt = issue[done] ? new Date(issue[done]) : null;
        const until = doneAt && doneAt > pausedAt && doneAt < now ? doneAt : now;
        const pausedMs = Math.max(0, businessMsBetween(pausedAt, until, calendar));
        return addBusinessMinutes(new Date(issue[due]), pausedMs / 60_000, calendar);
      });
      const pausedMinutes = Math.round(Math.max(0, businessMsBetween(pausedAt, now, snapshot.calendar)) / 60_000);

      snapshot.pausedWallMs = (snapshot.pausedWallMs ?? 0) + Math.max(0, now.getTime() - pausedAt.getTime());

      await client.query(
        `UPDATE ${schema}.issues
         SET response_due_at = $2, resolution_due_at = $3,
             sla_paused_minutes = sla_paused_minutes + $4, sla_paused_at = NULL,
             sla_snapshot = $5, updated_at = GREATEST(updated_at, NOW())
         WHERE id = $1`,
        [issue.id, responseDue, resolutionDue, pausedMinutes, JSON.stringify(snapshot)]
      );
      changed.push(issue.id);
    }
  }
  return changed;
}

/**
 * For request paths that have already committed a status change: a failure
 * here must not fail the request, and the monitor repairs it on its next sweep.
 */
export async function trySyncSlaClock(tenantSlug: string, issueIds: string[]): Promise<void> {
  try {
    await syncSlaClock(tenantSlug, issueIds);
  } catch (error) {
    logger.error({ err: error, tenantSlug, issueIds }, 'Failed to update the SLA clock');
  }
}

/** Repair issues whose clock disagrees with their status or priority. */
export async function reconcileSlaClocks(tenantSlug: string): Promise<void> {
  const schema = tenantService.getSchemaName(tenantSlug);
  const result = await pool.query(
    `SELECT id FROM ${schema}.issues
     WHERE sla_snapshot IS NOT NULL
     AND ((sla_paused_at IS NOT NULL) <> ((sla_snapshot->'pauseStatuses') ? status)
       OR (sla_snapshot->>'calendar' IS NOT NULL
         AND sla_snapshot->>'priority' <> priority AND (sla_snapshot->'byPriority') ? priority))`
  );
  await syncSlaClock(tenantSlug, result.rows.map((r: { id: string }) => r.id));
}

async function warningRecipients(schema: string, issue: { assigned_to?: string; assigned_group?: string }): Promise<string[]> {
  const result = await pool.query(
    `SELECT $1::uuid AS id
     UNION
     SELECT manager_id FROM ${schema}.groups WHERE id = $2::uuid`,
    [issue.assigned_to ?? null, issue.assigned_group ?? null]
  );
  const ids = result.rows.map((r: { id: string | null }) => r.id).filter(Boolean) as string[];
  if (ids.length > 0) return ids;

  // Nobody owns the issue yet: tell the people who can assign it.
  const fallback = await pool.query(
    `SELECT DISTINCT ur.user_id AS id FROM ${schema}.user_roles ur
     JOIN ${schema}.roles r ON r.id = ur.role_id
     WHERE r.name IN ('admin', 'manager')`
  );
  return fallback.rows.map((r: { id: string }) => r.id);
}

/** Send each warning threshold crossed since the last sweep, once per issue and target. */
export async function sendSlaWarnings(tenantSlug: string, now = new Date()): Promise<number> {
  const schema = tenantService.getSchemaName(tenantSlug);
  const result = await pool.query(
    `SELECT id, issue_number, priority, assigned_to, assigned_group, created_at,
            response_due_at, resolution_due_at, first_response_at, resolved_at,
            sla_snapshot, sla_warnings_sent
     FROM ${schema}.issues
     WHERE status NOT IN ('closed', 'resolved')
     AND sla_policy_id IS NOT NULL
     AND sla_paused_at IS NULL
     AND NOT COALESCE((sla_snapshot->'pauseStatuses') ? status, false)
     AND ((response_due_at > $1 AND first_response_at IS NULL)
       OR (resolution_due_at > $1 AND resolved_at IS NULL))`,
    [now]
  );

  let sent = 0;
  for (const issue of result.rows) {
    const snapshot: SlaSnapshot | null = issue.sla_snapshot;

    for (const { metric, label, due, done } of METRICS) {
      if (!issue[due] || issue[done] || new Date(issue[due]) <= now) continue;

      const calendar = calendarFor(snapshot, metric);
      // Issues raised before snapshots existed ran 24x7 from creation to the due date.
      const targetMinutes = snapshot?.targets[metric]?.minutes;
      const targetMs = targetMinutes !== undefined
        ? targetMinutes * 60_000
        : new Date(issue[due]).getTime() - new Date(issue.created_at).getTime();
      const remainingMs = businessMsBetween(now, new Date(issue[due]), calendar);
      const elapsedPercent = ((targetMs - remainingMs) / targetMs) * 100;

      for (const threshold of snapshot?.warningPercentages ?? DEFAULT_WARNING_PERCENTAGES) {
        const key = `${label}:${threshold}`;
        if (elapsedPercent < threshold || issue.sla_warnings_sent.includes(key)) continue;

        // Claim first, so two overlapping sweeps cannot both send it.
        const claim = await pool.query(
          `UPDATE ${schema}.issues SET sla_warnings_sent = array_append(sla_warnings_sent, $2::text)
           WHERE id = $1 AND NOT ($2::text = ANY(sla_warnings_sent)) AND sla_paused_at IS NULL`,
          [issue.id, key]
        );
        if (!claim.rowCount) continue;

        try {
          const recipientIds = await warningRecipients(schema, issue);
          const { notificationQueue } = await import('../jobs/queues.js');
          await notificationQueue.add(
            'sla-warning',
            {
              tenantSlug,
              type: 'sla_warning',
              recipientIds,
              data: {
                issueId: issue.id,
                issueNumber: issue.issue_number,
                priority: issue.priority,
                warningType: label,
                threshold,
                timeRemaining: Math.round(remainingMs / 60_000),
              },
            },
            { jobId: `sla-warning-${issue.id}-${label}-${threshold}` }
          );
          sent++;
        } catch (error) {
          logger.error({ err: error, tenantSlug, issueId: issue.id, warning: key }, 'Failed to queue SLA warning');
          await pool.query(
            `UPDATE ${schema}.issues SET sla_warnings_sent = array_remove(sla_warnings_sent, $2::text) WHERE id = $1`,
            [issue.id, key]
          );
        }
      }
    }
  }
  return sent;
}

export interface IssueSlaSummary {
  /** Whether each target counts working hours only. */
  responseBusinessHours: boolean;
  resolutionBusinessHours: boolean;
  calendarName: string | null;
  timezone: string | null;
  paused: boolean;
  /** Working minutes left on each running target; negative once overdue. */
  responseRemainingMinutes: number | null;
  resolutionRemainingMinutes: number | null;
}

/** What the issue screen shows about the clock. The clock stands still while paused. */
export function describeIssueSla(
  issue: Record<string, any>,
  now = new Date()
): IssueSlaSummary | null {
  const snapshot: SlaSnapshot | null = issue.sla_snapshot ?? null;
  if (!snapshot) return null;

  const asOf = issue.sla_paused_at ? new Date(issue.sla_paused_at) : now;
  const [responseRemaining, resolutionRemaining] = METRICS.map(({ metric, due, done }) => {
    if (!issue[due] || issue[done] || issue.status === 'resolved' || issue.status === 'closed') return null;
    const dueAt = new Date(issue[due]);
    const minutes = Math.round(businessMsBetween(asOf, dueAt, calendarFor(snapshot, metric)) / 60_000);
    // Outside working hours no business time passes, but a passed due time is still overdue.
    return dueAt < asOf ? Math.min(minutes, -1) : minutes;
  });

  return {
    responseBusinessHours: calendarFor(snapshot, 'response_time') !== null,
    resolutionBusinessHours: calendarFor(snapshot, 'resolution_time') !== null,
    calendarName: snapshot.calendar?.name ?? null,
    timezone: snapshot.calendar?.timezone ?? null,
    paused: Boolean(issue.sla_paused_at),
    responseRemainingMinutes: responseRemaining,
    resolutionRemainingMinutes: resolutionRemaining,
  };
}
