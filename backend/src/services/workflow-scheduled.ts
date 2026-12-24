import { pool } from '../config/database.js';
import { logger } from '../utils/logger.js';
import { tenantService } from './tenant.js';
import { ENTITY_DEFS } from './bulk.js';
import { workflowEntities, workflowFields } from './workflow-contract.js';
import { evaluateConditions, type WorkflowCondition, type WorkflowEntityType } from './workflow.js';

/**
 * Find the tickets each scheduled rule now matches and queue one event for them.
 * A rule runs once on a ticket. It runs again after the ticket has stopped
 * matching and matches anew, or after the rule itself is edited.
 */

const PAGE = 500;
/** Finished tickets are left alone unless a rule asks about status. */
const FINISHED = ['closed', 'completed', 'cancelled', 'rejected'];

interface ScheduledRule {
  id: string;
  entity_type: WorkflowEntityType;
  conditions: WorkflowCondition[];
  stop_on_match: boolean;
  revision: string;
}

const asksAboutStatus = (rule: ScheduledRule) => rule.conditions.some((c) => c.field === 'status');

async function sweep(schema: string, type: WorkflowEntityType, rules: ScheduledRule[]): Promise<number> {
  const table = ENTITY_DEFS[workflowEntities[type]].table;
  const fields = ['id', 'category', ...workflowFields(type).map((f) => f.field)];
  const openOnly = !rules.some(asksAboutStatus);
  let queued = 0;
  let after: string | null = null;
  if (openOnly) {
    await pool.query(
      `DELETE FROM ${schema}.workflow_scheduled_runs r USING ${schema}.${table} t
       WHERE r.entity_id=t.id AND r.rule_id=ANY($1::uuid[]) AND t.status=ANY($2::text[])`,
      [rules.map((r) => r.id), FINISHED],
    );
  }
  for (;;) {
    const page: { id: string; row: Record<string, unknown> }[] = (
      await pool.query(
        `SELECT t.id, to_jsonb(t) AS row FROM ${schema}.${table} t
         WHERE ($1::uuid IS NULL OR t.id > $1) AND NOT (COALESCE(t.status,'') = ANY($2::text[]))
         ORDER BY t.id LIMIT ${PAGE}`,
        [after, openOnly ? FINISHED : []],
      )
    ).rows;
    if (!page.length) return queued;
    after = page[page.length - 1].id;

    const data = new Map<string, Record<string, unknown>>();
    const matched: { rule: ScheduledRule; entity: string }[] = [];
    const unmatched: { rule: ScheduledRule; entity: string }[] = [];
    for (const { id, row } of page) {
      const snapshot = Object.fromEntries(Object.entries(row).filter(([key]) => fields.includes(key)));
      data.set(id, snapshot);
      const values = { ...snapshot, category: snapshot.category ?? snapshot.category_id };
      let stopped = false;
      for (const rule of rules) {
        const matches =
          (asksAboutStatus(rule) || !FINISHED.includes(String(row.status))) &&
          evaluateConditions(rule.conditions, values);
        if (matches && !stopped) matched.push({ rule, entity: id });
        else if (!matches) unmatched.push({ rule, entity: id });
        if (matches && rule.stop_on_match) stopped = true;
      }
    }

    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      await db.query(
        `DELETE FROM ${schema}.workflow_scheduled_runs r
         USING unnest($1::uuid[], $2::uuid[]) AS gone(rule_id, entity_id)
         WHERE r.rule_id=gone.rule_id AND r.entity_id=gone.entity_id`,
        [unmatched.map((m) => m.rule.id), unmatched.map((m) => m.entity)],
      );
      const claimed = new Set<string>(
        (
          await db.query(
            `INSERT INTO ${schema}.workflow_scheduled_runs AS r (rule_id, entity_id, rule_revision)
             SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::text[])
             ON CONFLICT (rule_id, entity_id) DO UPDATE SET rule_revision=EXCLUDED.rule_revision, ran_at=now()
               WHERE r.rule_revision <> EXCLUDED.rule_revision
             RETURNING rule_id, entity_id`,
            [matched.map((m) => m.rule.id), matched.map((m) => m.entity), matched.map((m) => m.rule.revision)],
          )
        ).rows.map((row) => `${row.rule_id}:${row.entity_id}`),
      );
      const events = new Map<string, { id: string; revision: string }[]>();
      for (const { rule, entity } of matched) {
        if (!claimed.has(`${rule.id}:${entity}`)) continue;
        events.set(entity, [...(events.get(entity) ?? []), { id: rule.id, revision: rule.revision }]);
      }
      for (const [entity, captured] of events) {
        await db.query(
          `INSERT INTO ${schema}.workflow_events(entity_type,entity_id,trigger_type,event_data,rules)
           VALUES ($1,$2,'scheduled',$3,$4)`,
          [type, entity, JSON.stringify(data.get(entity)), JSON.stringify(captured)],
        );
      }
      await db.query('COMMIT');
      queued += events.size;
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally {
      db.release();
    }
  }
}

export async function runScheduledWorkflows(tenant: string): Promise<number> {
  const schema = tenantService.getSchemaName(tenant);
  const rules = (
    await pool.query<ScheduledRule>(
      `SELECT id, entity_type, conditions, stop_on_match, xmin::text AS revision FROM ${schema}.workflow_rules
       WHERE is_active AND trigger_type='scheduled' ORDER BY execution_order, created_at DESC, id`,
    )
  ).rows;
  let queued = 0;
  for (const type of Object.keys(workflowEntities) as WorkflowEntityType[]) {
    const own = rules.filter((r) => r.entity_type === type);
    if (own.length) queued += await sweep(schema, type, own);
  }
  return queued;
}

export async function runAllScheduledWorkflows(): Promise<void> {
  const { rows } = await pool.query("SELECT slug FROM public.tenants WHERE status='active' ORDER BY slug");
  for (const { slug } of rows) {
    try {
      await runScheduledWorkflows(slug);
    } catch (err) {
      logger.error({ err, tenantSlug: slug }, 'Scheduled workflow rules failed');
    }
  }
}
