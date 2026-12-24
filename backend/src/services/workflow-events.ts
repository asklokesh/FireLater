import type { PoolClient } from 'pg';
import { pool } from '../config/database.js';
import { tenantService } from './tenant.js';
import { cacheService } from '../utils/cache.js';
import { sanitizeMarkdown } from '../utils/contentSanitization.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { evaluateConditions, type WorkflowEntityType, type WorkflowRule } from './workflow.js';
import { workflowEntities, planWorkflowAction, validateWorkflowDefinition } from './workflow-contract.js';
import { runBulkInTransaction, ENTITY_DEFS, type BulkEffects } from './bulk.js';
import { oncallAlertService, isClosedIssueStatus } from './oncall-alerts.js';
import { syncSlaInTransaction } from './sla-clock.js';
import { emitCacheEvent } from './cache-events.js';

interface Event {
  id: string;
  entity_id: string;
  entity_type: WorkflowEntityType;
  trigger_type: string;
  event_data: Record<string, unknown>;
  rules: { id: string; revision: string }[];
}
interface Rule extends WorkflowRule {
  actor: string;
  revision: string;
}
interface Effects extends BulkEffects {
  closed: boolean;
  alerts: string[];
}

async function applyRule(
  db: PoolClient,
  tenant: string,
  schema: string,
  event: Event,
  rule: Rule,
  effects: Effects,
) {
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
  const plans = [...rule.actions]
    .sort((a, b) => a.order - b.order)
    .map((action) => planWorkflowAction(event.entity_type, action, event.entity_id));
  if (!owner.admin && plans.some((plan) => plan.permissions.some((right) => !owner.rights.includes(right)))) {
    throw new ForbiddenError('The rule editor lacks a permission required by its actions.');
  }
  // Lock the current record while checking transitions and writing effects against this event.
  if (
    !(await db.query(`SELECT id FROM ${schema}.${table} WHERE id=$1 FOR UPDATE`, [event.entity_id])).rowCount
  ) {
    throw new NotFoundError(event.entity_type, event.entity_id);
  }
  for (const plan of plans) {
    if (plan.kind === 'bulk') {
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
      await runBulkInTransaction(
        db,
        { tenantSlug: tenant, userId: rule.actor },
        entity,
        plan.operation,
        plan.payload,
        undefined,
        'workflow:' + event.id + ':' + rule.id,
        effects,
      );
      if (entity === 'issues' && plan.operation === 'status' && isClosedIssueStatus(plan.payload.status))
        effects.closed = true;
    } else if (plan.kind === 'comment') {
      const kind = event.entity_type;
      await db.query(
        `INSERT INTO ${schema}.${kind}_comments (${kind}_id,user_id,content,is_internal) VALUES ($1,$2,$3,$4)`,
        [event.entity_id, rule.actor, sanitizeMarkdown(plan.content), plan.internal],
      );
    } else if (plan.kind === 'notify') {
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
    } else {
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
    }
  }
  if (effects.slaIssueIds.length)
    await syncSlaInTransaction(db, schema, [...new Set(effects.slaIssueIds)], new Date());
}

async function processNext(tenant: string): Promise<boolean> {
  const schema = tenantService.getSchemaName(tenant),
    db = await pool.connect();
  const committed: Effects[] = [];
  let event: Event | undefined;
  try {
    await db.query('BEGIN');
    // A rule's own mutations cannot create a new event on this connection.
    await db.query("SET LOCAL firelater.suppress_workflow = 'on'");
    event = (
      await db.query<Event>(`SELECT q.* FROM ${schema}.workflow_events q WHERE NOT EXISTS (
      SELECT 1 FROM ${schema}.workflow_events prior WHERE prior.entity_id=q.entity_id AND prior.entity_type=q.entity_type AND prior.id<q.id)
      ORDER BY q.id LIMIT 1 FOR UPDATE OF q SKIP LOCKED`)
    ).rows[0];
    if (event) {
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
        const effects: Effects = { raisedIssueIds: [], slaIssueIds: [], alerts: [], closed: false };
        await db.query('SAVEPOINT workflow_rule');
        try {
          validateWorkflowDefinition(event.entity_type, rule.conditions, rule.actions);
          matched = evaluateConditions(rule.conditions, snapshot);
          if (matched) await applyRule(db, tenant, schema, event, rule, effects);
          await db.query('RELEASE SAVEPOINT workflow_rule');
          if (matched) committed.push(effects);
        } catch (error) {
          const code = (error as { code?: string }).code ?? '';
          if (['40001', '40P01', '57P01'].includes(code) || code.startsWith('08')) throw error;
          await db.query('ROLLBACK TO SAVEPOINT workflow_rule');
          failure = error instanceof Error ? error.message.slice(0, 1000) : 'Rule execution failed.';
        }
        const executed =
          matched && !failure ? rule.actions.map(({ action_type, order }) => ({ action_type, order })) : [];
        await db.query(
          `INSERT INTO ${schema}.workflow_execution_logs
          (workflow_event_id,rule_id,rule_name,entity_type,entity_id,trigger_type,conditions_matched,actions_executed,execution_time_ms,error)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            event.id,
            rule.id,
            rule.name,
            event.entity_type,
            event.entity_id,
            event.trigger_type,
            matched,
            JSON.stringify(executed),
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
    await Promise.all([
      emitCacheEvent({ tenant, entity: event.entity_type, action: 'update', ids: [event.entity_id] }),
      cacheService.invalidateTenant(tenant, 'notifications'),
    ]);
  }
  return true;
}

export async function processWorkspaceWorkflows(tenant: string, limit = 32) {
  let processed = 0;
  while (processed < limit && (await processNext(tenant))) processed++;
  return processed;
}

export async function dispatchWorkflowEvents() {
  const { rows } = await pool.query("SELECT slug FROM public.tenants WHERE status='active' ORDER BY slug");
  for (const { slug } of rows) {
    try {
      await processWorkspaceWorkflows(slug);
    } catch (err) {
      logger.error({ err, tenantSlug: slug }, 'Workflow dispatch failed');
    }
  }
}
