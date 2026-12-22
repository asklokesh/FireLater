import format from 'pg-format';
import type { MigrationDatabase } from './database.js';

export async function migration050OncallRecurrence(db: MigrationDatabase) {
  const schemas = await db.query(
    "SELECT 'tenant_template' AS name UNION ALL SELECT 'tenant_' || replace(slug,'-','_') FROM public.tenants",
  );
  for (const { name } of schemas.rows) {
    const schema = format.ident(name);
    if (
      !(await db.query('SELECT to_regclass($1) AS table_name', [schema + '.oncall_schedules'])).rows[0]
        .table_name
    )
      continue;
    await db.query(`ALTER TABLE ${schema}.oncall_schedules
      ADD COLUMN rotation_enabled boolean NOT NULL DEFAULT false,
      ADD COLUMN rotation_start_at timestamptz,
      ADD COLUMN rotation_anchor_user_id uuid REFERENCES ${schema}.users(id) ON DELETE SET NULL`);
    // Existing rows remain manual. Newly created schedules start rotating after their first primary booking.
    await db.query(`ALTER TABLE ${schema}.oncall_schedules ALTER COLUMN rotation_enabled SET DEFAULT true`);
  }
}
