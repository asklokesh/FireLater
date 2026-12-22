import format from 'pg-format';
import type { MigrationDatabase } from './database.js';

export async function migration052ManualEscalations(db: MigrationDatabase) {
  const schemas = await db.query(
    "SELECT 'tenant_template' AS name UNION ALL SELECT 'tenant_' || replace(slug,'-','_') FROM public.tenants",
  );
  for (const { name } of schemas.rows) {
    const schema = format.ident(name);
    if (!(await db.query('SELECT to_regclass($1) AS history', [schema + '.issue_status_history'])).rows[0].history) continue;
    await db.query(`ALTER TABLE ${schema}.issue_status_history
      ADD COLUMN escalation_alert_id uuid,
      ADD COLUMN escalation_request_key varchar(128)`);
    await db.query(`CREATE UNIQUE INDEX unique_issue_escalation_request ON ${schema}.issue_status_history
      (issue_id, changed_by, escalation_request_key) WHERE escalation_request_key IS NOT NULL`);
  }
}
