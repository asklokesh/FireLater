import type { MigrationDatabase } from './database.js';

/**
 * Migration 061: each user's interface language. NULL means no choice yet (follow the browser).
 * Applies to tenant_template (cloned for new tenants) and every existing tenant. Safe to repeat.
 */
export async function migration061UserLanguage(pool: MigrationDatabase): Promise<void> {
  const schemas = (await pool.query(`SELECT nspname FROM pg_namespace WHERE nspname LIKE 'tenant\\_%'`))
    .rows.map((r: { nspname: string }) => r.nspname);

  for (const schema of schemas) {
    // tenantService.getSchemaName() only emits letters, digits and underscores.
    if (!/^tenant_[A-Za-z0-9_]+$/.test(schema)) throw new Error(`Unexpected tenant schema name: ${schema}`);
    if (!(await pool.query('SELECT to_regclass($1) AS t', [`"${schema}".users`])).rows[0].t) continue;
    await pool.query(`ALTER TABLE "${schema}".users ADD COLUMN IF NOT EXISTS preferred_language VARCHAR(10)`);
  }
}
