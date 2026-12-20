import { Pool } from 'pg';
import { logger } from '../utils/logger.js';

/**
 * Migration 042: issues.source_ref
 *
 * Migration 002 creates issues.source, so the block in migration 017 that adds
 * source and source_ref together (only when source is missing) never ran and
 * source_ref was never created. Inbound email inserts into it. This adds the
 * column (same type as 017 declares) to tenant_template and every existing
 * tenant schema; ADD COLUMN IF NOT EXISTS makes a second run a no-op.
 */
export async function migration042IssuesSourceRef(pool: Pool): Promise<void> {
  const schemasResult = await pool.query(
    `SELECT nspname FROM pg_namespace WHERE nspname LIKE 'tenant\\_%'`
  );
  const schemas: string[] = schemasResult.rows.map((r: { nspname: string }) => r.nspname);
  if (!schemas.includes('tenant_template')) {
    schemas.push('tenant_template');
  }

  for (const schema of schemas) {
    if (!/^tenant_[A-Za-z0-9_]+$/.test(schema)) {
      throw new Error(`Unexpected tenant schema name: ${schema}`);
    }
    logger.info({ schema }, 'Adding issues.source_ref');
    await pool.query(
      `ALTER TABLE IF EXISTS "${schema}".issues ADD COLUMN IF NOT EXISTS source_ref VARCHAR(255)`
    );
  }
}
