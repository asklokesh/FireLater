import type { PoolClient } from 'pg';
import { pool } from '../config/database.js';
import { tenantService } from './tenant.js';
import { cacheService } from '../utils/cache.js';
import { sanitizeMarkdown } from '../utils/contentSanitization.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { evaluateConditions, type WorkflowEntityType, type WorkflowRule } from './workflow.js';
import {
  workflowEntities,
  planWorkflowAction,
  validateWorkflowDefinition,
  type ActionPlan,
} from './workflow-contract.js';
import { chooseGroupMember } from './workflow-balance.js';
import { describeMatch, recordRuleChanges, snapshotTicket } from './workflow-history.js';
import { emitTicketEvents } from './ticket-events.js';
import { publishEntityChange } from '../lib/websocket/realtime-bridge.js';
import { enqueueWorkflowEvents } from '../jobs/workflowQueue.js';
import {
  runBulkInTransaction,
  ENTITY_DEFS,
  type BulkEffects,
  type BulkOperation,
  type BulkPayload,
} from './bulk.js';
import { oncallAlertService, isClosedIssueStatus } from './oncall-alerts.js';
import { syncSlaInTransaction } from './sla-clock.js';

/** How many times in a row rules may react to changes made by rules. */
export const WORKFLOW_MAX_DEPTH = 3;
const PRIORITY_STEPS = ['low', 'medium', 'high', 'critical'];
/** Failures of the database itself: the whole event is retried. */
const transient = (error: unknown) => {
  const code = (error as { code?: string }).code ?? '';
  return ['40001', '40P01', '57P01'].includes(code) || code.startsWith('08');
};

interface Event {
  id: string;
  entity_id: string;
  entity_type: WorkflowEntityType;
  trigger_type: string;
  event_data: Record<string, unknown>;
  rules: { id: string; revision: string }[];
  depth?: number;
}
interface Rule extends WorkflowRule {
  actor: string;
  revision: string;
}
interface Effects extends BulkEffects {
  closed: boolean;
  alerts: string[];
}
interface ActionResult {
  action_type: string;
  order: number;
  note?: string;
}

async function applyRule(
  db: PoolClient,
  tenant: string,
  schema: string,
  event: Event,
  rule: Rule,
  effects: Effects,
): Promise<ActionResult[]> {
  const entity = workflowEntities[event.entity_type],
    table = ENTITY_DEFS[entity].table;
  const owner = (
    await db.query(
      `SELECT u.status, EXISTS (SELECT 1 FROM ${schema}.user_roles ur JOIN ${schema}.roles r ON r.id=ur.role_id
       WHERE ur.user_id=u.id AND r.name='admin') AS admin,
       ARRAY(SELECT p.resource||':'||p.action FROM ${schema}.user_roles ur
         JOIN ${schema}.role_permissions rp ON rp.role_id=ur.role_id JOIN ${schema}.permissions p ON p.id=rp.permission_id
         WHERE ur.user_id=u.id) AS rights
     FROM ${schema}.users u WHERE u.id=$1 FOR SHARE`,
      [rule.actor],
    )
  ).rows[0];
  if (!owner || owner.status !== 'active' || (!owner.admin && !owner.rights.includes('workflows:write'))) {
    throw new ForbiddenError('The rule editor no longer has workflow access.');
  }
  const actions = [...rule.actions].sort((a, b) => a.order - b.order);
  const plans = actions.map((action) => planWorkflowAction(event.entity_type, action, event.entity_id));
  if (!owner.admin && plans.some((plan) => plan.permissions.some((right) => !owner.rights.includes(right)))) {
    throw new ForbiddenError('The rule editor lacks a permission required by its actions.');
  }
  // Lock the current record while checking transitions and writing effects against this event.
  if (
    !(await db.query(`SELECT id FROM ${schema}.${table} WHERE id=$1 FOR UPDATE`, [event.entity_id])).rowCount
  ) {
    throw new NotFoundError(event.entity_type, event.entity_id);
  }
  const why = await describeMatch(db, schema, event.trigger_type, rule.conditions);
  const before = await snapshotTicket(db, schema, event.entity_type, table, event.entity_id);
  const results: ActionResult[] = [];
  const notes: string[] = [];
  for (const [index, plan] of plans.entries()) {
    const { action_type, order } = actions[index];
    try {
      const note = await applyAction(db, tenant, schema, event, rule, plan, effects);
      results.push({ action_type, order, ...(note ? { note } : {}) });
      if (note) notes.push(note);
    } catch (error) {
      if (transient(error)) throw error;
      throw new Error(`${action_type}: ${error instanceof Error ? error.message : 'failed'}`);
    }
  }
  await recordRuleChanges(db, schema, event.entity_type, table, event.entity_id, rule.name, why, before, notes);
  if (effects.slaIssueIds.length)
    await syncSlaInTransaction(db, schema, [...new Set(effects.slaIssueIds)], new Date());
  return results;
}

/** Perform one action. Returns what to record about it, when there is something to say. */
async function applyAction(
  db: PoolClient,
  tenant: string,
  schema: string,
  event: Event,
  rule: Rule,
  plan: ActionPlan,
  effects: Effects,
): Promise<string | undefined> {
  const entity = workflowEntities[event.entity_type],
    def = ENTITY_DEFS[entity];
  const bulk = (operation: BulkOperation, payload: BulkPayload) =>
    runBulkInTransaction(
      db,
      { tenantSlug: tenant, userId: rule.actor },
      entity,
      operation,
      { ...payload, ids: [event.entity_id] },
      undefined,
      'workflow:' + event.id + ':' + rule.id,
      effects,
    );
  const current = async () =>
    (await db.query(`SELECT * FROM ${schema}.${def.table} WHERE id=$1`, [event.entity_id])).rows[0];

  switch (plan.kind) {
    case 'bulk': {
      if (
        plan.payload.assignedTo &&
        !(
          await db.query(`SELECT 1 FROM ${schema}.users WHERE id=$1 AND status='active' FOR SHARE`, [
            plan.payload.assignedTo,
          ])
        ).rowCount
      ) {
        throw new BadRequestError('Assign an active user in this workspace.');
      }
      await bulk(plan.operation, plan.payload);
      if (entity === 'issues' && plan.operation === 'status' && isClosedIssueStatus(plan.payload.status))
        effects.closed = true;
      return;
    }
    case 'balance': {
      // The group first: the ticket stays with it even when no one can take it.
      await bulk('assign', { assignedGroup: plan.groupId });
      const assignee = (await current())[def.assignFields.user.column];
      const choice = await chooseGroupMember(db, schema, plan, assignee);
      if (choice.userId && choice.userId !== assignee) await bulk('assign', { assignedTo: choice.userId });
      if (!choice.userId)
        logger.info(
          { tenantSlug: tenant, ruleId: rule.id, entityId: event.entity_id, reason: choice.note },
          'Workflow left a ticket with its group',
        );
      return choice.note;
    }
    case 'comment': {
      const kind = event.entity_type;
      const comment = await db.query(
        `INSERT INTO ${schema}.${kind}_comments (${kind}_id,user_id,content,is_internal) VALUES ($1,$2,$3,$4) RETURNING id`,
        [event.entity_id, rule.actor, sanitizeMarkdown(plan.content), plan.internal],
      );
      if (kind === 'issue' || kind === 'request')
        effects.ticketChanges!.push({
          ticketType: kind,
          ticketId: event.entity_id,
          event: 'commented',
          commentId: comment.rows[0].id,
        });
      return plan.internal ? 'added an internal comment' : 'added a comment';
    }
    case 'notify': {
      const allowed = await db.query(
        `SELECT id FROM ${schema}.users WHERE id=ANY($1::uuid[]) AND status='active' FOR SHARE`,
        [plan.recipients],
      );
      if (allowed.rowCount !== plan.recipients.length)
        throw new BadRequestError('Select active notification recipients in this workspace.');
      await db.query(
        `INSERT INTO ${schema}.notifications(user_id,event_type,title,body,entity_type,entity_id,metadata,status,sent_at)
        SELECT id,'workflow.notification',$2,$3,$4,$5,jsonb_build_object('workflowRuleId',$6::uuid,'inApp',true),'sent',now()
        FROM unnest($1::uuid[]) AS recipients(id)`,
        [plan.recipients, rule.name, plan.message, event.entity_type, event.entity_id, rule.id],
      );
      return `sent a notification to ${plan.recipients.length} user(s)`;
    }
    case 'escalate': {
      // Raise the priority first, so the on-call policy is matched against it.
      const issue = await current();
      const step = PRIORITY_STEPS.indexOf(issue.priority);
      const due =
        !isClosedIssueStatus(issue.status) &&
        (plan.level === undefined || Number(issue.escalation_level ?? 0) < plan.level);
      if (due && step >= 0 && step < PRIORITY_STEPS.length - 1)
        await bulk('update', { changes: { priority: PRIORITY_STEPS[step + 1] } });
      const alerts = await oncallAlertService.escalateIssueInTransaction(
        db,
        schema,
        event.entity_id,
        rule.actor,
        undefined,
        plan.level,
        'workflow',
      );
      effects.alerts.push(...alerts);
      return;
    }
  }
}

interface Target {
  entityType: WorkflowEntityType;
  entityId: string;
}

async function processNext(tenant: string, target?: Target): Promise<boolean> {
  const schema = tenantService.getSchemaName(tenant),
    db = await pool.connect();
  const committed: Effects[] = [];
  let event: Event | undefined;
  try {
    await db.query('BEGIN');
    event = (
      await db.query<Event>(`SELECT q.* FROM ${schema}.workflow_events q WHERE NOT EXISTS (
      SELECT 1 FROM ${schema}.workflow_events prior WHERE prior.entity_id=q.entity_id AND prior.entity_type=q.entity_type AND prior.id<q.id)
      AND ($1::text IS NULL OR (q.entity_type=$1 AND q.entity_id=$2::uuid))
      ORDER BY q.id LIMIT 1 FOR UPDATE OF q SKIP LOCKED`,
      [target?.entityType ?? null, target?.entityId ?? null])
    ).rows[0];
    if (event) {
      const depth = event.depth ?? 0;
      // Changes made from here on are one step deeper in the chain.
      await db.query("SELECT set_config('firelater.workflow_depth',$1,true)", [String(depth + 1)]);
      const snapshot = { ...event.event_data };
      if (snapshot.category === undefined) snapshot.category = snapshot.category_id;
      for (const captured of event.rules) {
        const rule = (
          await db.query<Rule>(
            `SELECT *,xmin::text AS revision,COALESCE(updated_by,created_by) AS actor
          FROM ${schema}.workflow_rules WHERE id=$1 AND is_active FOR SHARE`,
            [captured.id],
          )
        ).rows[0];
        // Changing or disabling a rule revokes work that its old definition queued.
        if (!rule || rule.revision !== captured.revision) continue;
        const start = Date.now();
        let matched = false;
        let failure: string | null = null;
        let results: ActionResult[] = [];
        const effects: Effects = {
          raisedIssueIds: [],
          slaIssueIds: [],
          ticketChanges: [],
          alerts: [],
          closed: false,
        };
        await db.query('SAVEPOINT workflow_rule');
        try {
          validateWorkflowDefinition(event.entity_type, rule.conditions, rule.actions);
          matched = evaluateConditions(rule.conditions, snapshot);
          if (matched && depth >= WORKFLOW_MAX_DEPTH) {
            failure = `Stopped at the workflow depth limit (${WORKFLOW_MAX_DEPTH}): rules had already reacted to each other ${depth} times in a row.`;
            logger.warn({ tenantSlug: tenant, ruleId: rule.id, entityId: event.entity_id, depth }, failure);
          } else if (matched) {
            await db.query("SELECT set_config('firelater.workflow_rule',$1,true)", [rule.id]);
            results = await applyRule(db, tenant, schema, event, rule, effects);
          }
          await db.query('RELEASE SAVEPOINT workflow_rule');
          if (matched && !failure) committed.push(effects);
        } catch (error) {
          if (transient(error)) throw error;
          await db.query('ROLLBACK TO SAVEPOINT workflow_rule');
          failure = error instanceof Error ? error.message.slice(0, 1000) : 'Rule execution failed.';
        }
        await db.query(
          `INSERT INTO ${schema}.workflow_execution_logs
          (workflow_event_id,rule_id,rule_name,entity_type,entity_id,trigger_type,conditions_matched,actions_executed,execution_time_ms,error,executed_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,clock_timestamp())`,
          [
            event.id,
            rule.id,
            rule.name,
            event.entity_type,
            event.entity_id,
            event.trigger_type,
            matched,
            JSON.stringify(failure ? [] : results),
            Date.now() - start,
            failure,
          ],
        );
        if (matched && rule.stop_on_match) break;
      }
      await db.query(`DELETE FROM ${schema}.workflow_events WHERE id=$1`, [event.id]);
    }
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
  if (!event) return false;
  if (committed.length) {
    if (event.entity_type === 'issue') {
      await oncallAlertService.enqueueEscalations(
        tenant,
        committed.flatMap((effect) => effect.alerts),
      );
      const raised = committed.flatMap((effect) => effect.raisedIssueIds);
      if (raised.length) await oncallAlertService.handleIssuesRaised(tenant, [...new Set(raised)]);
      if (committed.some((effect) => effect.closed))
        await oncallAlertService.handleIssuesClosed(tenant, [event.entity_id]);
    }
    emitTicketEvents(
      tenant,
      null,
      committed.flatMap((effect) => effect.ticketChanges ?? []),
    );
    await Promise.all(
      [workflowEntities[event.entity_type], 'dashboard', 'notifications'].map((area) =>
        cacheService.invalidateTenant(tenant, area),
      ),
    );
    publishEntityChange(tenant, event.entity_type, event.entity_id, 'updated');
  }
  return true;
}

export async function processWorkspaceWorkflows(tenant: string, limit = 32) {
  let processed = 0;
  while (processed < limit && (await processNext(tenant))) processed++;
  return processed;
}

/** The queued job for a ticket: its pending events, oldest first. */
export async function processEntityWorkflows(
  tenant: string,
  entityType: WorkflowEntityType,
  entityId: string,
  limit = 32,
) {
  let processed = 0;
  while (processed < limit && (await processNext(tenant, { entityType, entityId }))) processed++;
  return processed;
}

/** Queue a job for every committed change still waiting for its rules. */
export async function dispatchWorkflowEvents() {
  const { rows } = await pool.query("SELECT slug FROM public.tenants WHERE status='active' ORDER BY slug");
  for (const { slug } of rows) {
    try {
      const schema = tenantService.getSchemaName(slug);
      const pending = await pool.query(`SELECT q.id, q.entity_type, q.entity_id FROM ${schema}.workflow_events q
        WHERE NOT EXISTS (SELECT 1 FROM ${schema}.workflow_events prior
          WHERE prior.entity_id=q.entity_id AND prior.entity_type=q.entity_type AND prior.id<q.id)
        ORDER BY q.id LIMIT 1000`);
      await enqueueWorkflowEvents(
        pending.rows.map((row) => ({
          tenantSlug: slug,
          eventId: String(row.id),
          entityType: row.entity_type,
          entityId: row.entity_id,
        })),
      );
    } catch (err) {
      logger.error({ err, tenantSlug: slug }, 'Workflow dispatch failed');
    }
  }
}
