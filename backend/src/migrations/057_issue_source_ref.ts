import type { MigrationDatabase } from './database.js';
import { logger } from '../utils/logger.js';

/**
 * Migration 057: issues.source_ref
 *
 * Migration 017 added issues.source and issues.source_ref together, only when
 * source was missing. Migration 002 already creates source, so source_ref was
 * never added and inserting an issue from an inbound email failed. This adds
 * the column to every tenant schema and to tenant_template. Safe to repeat.
 */
export async function migration057IssueSourceRef(pool: MigrationDatabase): Promise<void> {
  const schemasResult = await pool.query(
    `SELECT nspname FROM pg_namespace WHERE nspname LIKE 'tenant\\_%'`
  );
  const schemas: string[] = schemasResult.rows.map((r: { nspname: string }) => r.nspname);
  if (!schemas.includes('tenant_template')) {
    schemas.push('tenant_template');
  }

  for (const schema of schemas) {
    // tenantService.getSchemaName() only emits letters, digits and underscores.
    if (!/^tenant_[A-Za-z0-9_]+$/.test(schema)) {
      throw new Error(`Unexpected tenant schema name: ${schema}`);
    }
    const q = `"${schema}"`;

    logger.info({ schema }, 'Adding issues.source_ref');

    await pool.query(`
      ALTER TABLE IF EXISTS ${q}.issues
        ADD COLUMN IF NOT EXISTS source VARCHAR(50),
        ADD COLUMN IF NOT EXISTS source_ref VARCHAR(255)
    `);
    await pool.query(`
      DO $$
      BEGIN
        IF to_regclass('${q}.issues') IS NOT NULL THEN
          CREATE INDEX IF NOT EXISTS idx_issues_source ON ${q}.issues(source);
        END IF;
      END $$
    `);
  }
}
