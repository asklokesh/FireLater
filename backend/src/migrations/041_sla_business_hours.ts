import type { MigrationDatabase } from './database.js';
import { logger } from '../utils/logger.js';

/**
 * Migration 041: business-hours SLA calendars, pause conditions and warnings
 *
 * - sla_calendars / sla_calendar_holidays: working time per time zone.
 * - sla_policies: calendar, pause statuses and warning thresholds. is_active
 *   was already read and written by the SLA service but never created.
 * - issues: the SLA settings in force when the issue was raised
 *   (sla_snapshot), pause bookkeeping, warnings already sent, and the
 *   response_met / resolution_met flags the breach monitor writes.
 *
 * No foreign keys: tenant creation clones tenant_template with
 * LIKE ... INCLUDING ALL, which copies indexes and checks but not references.
 */
export async function migration041SlaBusinessHours(pool: MigrationDatabase): Promise<void> {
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

    logger.info({ schema }, 'Applying SLA business hours migration');

    await pool.query(`
      CREATE TABLE IF NOT EXISTS ${q}.sla_calendars (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name VARCHAR(255) NOT NULL,
        timezone VARCHAR(100) NOT NULL,
        working_windows JSONB NOT NULL,
        is_default BOOLEAN NOT NULL DEFAULT false,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS ${q}.sla_calendar_holidays (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        calendar_id UUID NOT NULL,
        date DATE NOT NULL,
        name VARCHAR(255) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (calendar_id, date)
      )
    `);

    await pool.query(`
      ALTER TABLE IF EXISTS ${q}.sla_policies
        ADD COLUMN IF NOT EXISTS calendar_id UUID,
        ADD COLUMN IF NOT EXISTS pause_statuses TEXT[] NOT NULL DEFAULT '{}',
        ADD COLUMN IF NOT EXISTS warning_percentages INTEGER[] NOT NULL DEFAULT '{75,90}',
        ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true
    `);

    await pool.query(`
      ALTER TABLE IF EXISTS ${q}.issues
        ADD COLUMN IF NOT EXISTS response_met BOOLEAN,
        ADD COLUMN IF NOT EXISTS resolution_met BOOLEAN,
        ADD COLUMN IF NOT EXISTS sla_snapshot JSONB,
        ADD COLUMN IF NOT EXISTS sla_paused_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS sla_paused_minutes INTEGER NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS sla_warnings_sent TEXT[] NOT NULL DEFAULT '{}'
    `);
  }

  logger.info('Migration 041: SLA business hours applied across all tenant schemas');
}
