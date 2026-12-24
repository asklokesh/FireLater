import type { PoolClient } from 'pg';
import { workflowFields } from './workflow-contract.js';
import type { WorkflowCondition, WorkflowEntityType } from './workflow.js';

/**
 * Writes what a rule changed into the ticket's own history, naming the rule.
 * Runs inside the rule's savepoint, so a failed rule leaves no entry behind.
 */

/** Columns that hold another record's id, and the table that names it. */
const REFERENCES: Record<string, string> = {
  assigned_to: 'users',
  implementer_id: 'users',
  reporter_id: 'users',
  requester_id: 'users',
  requested_for_id: 'users',
  assigned_group: 'groups',
  fulfillment_group_id: 'groups',
  category_id: 'issue_categories',
  application_id: 'applications',
  environment_id: 'environments',
};
const LONG_TEXT = ['description', 'root_cause', 'workaround', 'resolution', 'notes', 'tags', 'rca_data', 'cost_breakdown'];

export interface TicketSnapshot {
  row: Record<string, unknown>;
  historyIds: string[];
}

/** History reasons are shown as rich text; names and values must stay plain text. */
const plain = (value: string) => value.replace(/[<>]/g, '');

export async function snapshotTicket(
  db: PoolClient,
  schema: string,
  entity: WorkflowEntityType,
  table: string,
  id: string,
): Promise<TicketSnapshot> {
  const row = (await db.query(`SELECT to_jsonb(t) AS row FROM ${schema}.${table} t WHERE id=$1`, [id])).rows[0].row;
  const history = await db.query(`SELECT id FROM ${schema}.${entity}_status_history WHERE ${entity}_id=$1`, [id]);
  return { row, historyIds: history.rows.map((h) => h.id) };
}

async function named(db: PoolClient, schema: string, column: string, value: unknown): Promise<string> {
  if (value === null || value === undefined || value === '') return 'none';
  const table = REFERENCES[column];
  if (table && typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value)) {
    const found = (await db.query(`SELECT name FROM ${schema}.${table} WHERE id=$1`, [value])).rows[0];
    if (found) return found.name;
  }
  return String(value);
}

const LABELS: Record<string, string> = {
  assigned_to: 'assignee',
  assigned_group: 'assignment group',
};
const words = (value: string) => LABELS[value] ?? value.replace(/_id$/, '').replaceAll('_', ' ');

/** Why the rule ran: its event and the conditions it matched. */
export async function describeMatch(
  db: PoolClient,
  schema: string,
  trigger: string,
  conditions: WorkflowCondition[],
): Promise<string> {
  const parts: string[] = [];
  for (const [index, condition] of conditions.entries()) {
    const column = condition.field === 'category' ? 'category_id' : condition.field;
    let value = '';
    if (!['is_empty', 'is_not_empty'].includes(condition.operator)) {
      const values = Array.isArray(condition.value) ? condition.value : [condition.value];
      const names: string[] = [];
      for (const item of values) names.push(await named(db, schema, column, item));
      value = ' ' + names.join(', ');
    }
    const joiner = index ? ` ${(condition.logical_operator ?? 'AND').toLowerCase()} ` : '';
    parts.push(`${joiner}${words(condition.field)} ${words(condition.operator)}${value}`);
  }
  return words(trigger) + (parts.length ? ` when ${parts.join('')}` : '');
}

export async function recordRuleChanges(
  db: PoolClient,
  schema: string,
  entity: WorkflowEntityType,
  table: string,
  id: string,
  ruleName: string,
  why: string,
  before: TicketSnapshot,
  notes: string[],
): Promise<void> {
  const history = `${schema}.${entity}_status_history`;
  const rule = `Workflow rule “${ruleName}” (${why})`;
  // Entries the actions wrote themselves (status moves, escalation) name the rule too.
  const written = await db.query(
    `UPDATE ${history} SET changed_by=NULL, reason=$3
       || CASE WHEN from_status <> to_status
            THEN ': status ' || replace(from_status,'_',' ') || ' → ' || replace(to_status,'_',' ') ELSE '' END
       || COALESCE(': ' || reason, '')
     WHERE ${entity}_id=$1 AND NOT (id = ANY($2::uuid[])) RETURNING from_status, to_status`,
    [id, before.historyIds, plain(rule)],
  );
  const after = (await db.query(`SELECT to_jsonb(t) AS row FROM ${schema}.${table} t WHERE id=$1`, [id])).rows[0].row;

  const changes: string[] = [];
  const columns = [...workflowFields(entity).map((field) => field.field), 'escalation_level'];
  for (const column of columns) {
    const from = before.row[column],
      to = after[column];
    if (JSON.stringify(from ?? null) === JSON.stringify(to ?? null)) continue;
    // A status move already has its own entry.
    if (column === 'status' && written.rows.some((h) => h.from_status !== h.to_status)) continue;
    changes.push(
      LONG_TEXT.includes(column)
        ? `updated ${words(column)}`
        : `${words(column)} ${await named(db, schema, column, from)} → ${await named(db, schema, column, to)}`,
    );
  }
  const details = [...changes, ...notes.map((note) => note.replace(/\.$/, ''))];
  if (!details.length) return;
  await db.query(
    `INSERT INTO ${history} (${entity}_id, from_status, to_status, changed_by, reason, created_at)
     VALUES ($1, $2, $2, NULL, $3, clock_timestamp())`,
    [id, after.status, plain(`${rule}: ${details.join('; ')}`)],
  );
}
