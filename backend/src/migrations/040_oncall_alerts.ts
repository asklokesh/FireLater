import type { MigrationDatabase } from './database.js';
import { logger } from '../utils/logger.js';

/**
 * Migration 040: on-call alert paging and escalation
 *
 * - oncall_alerts: one record per page raised for an issue, with the position
 *   in the escalation policy (step, repeat cycle, next escalation time).
 * - oncall_alert_events: the alert timeline. `notified` rows double as the
 *   delivery outbox (delivery_status) so a restart can finish sending a page.
 *
 * No foreign keys: tenant creation clones tenant_template with
 * LIKE ... INCLUDING ALL, which copies indexes and checks but not references.
 */
export async function migration040OncallAlerts(pool: MigrationDatabase): Promise<void> {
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

    logger.info({ schema }, 'Applying on-call alerts migration');

    await pool.query(`
      CREATE TABLE IF NOT EXISTS ${q}.oncall_alerts (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        issue_id UUID NOT NULL,
        application_id UUID NOT NULL,
        policy_id UUID NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'triggered'
          CHECK (status IN ('triggered', 'acknowledged', 'resolved', 'exhausted')),
        current_step INTEGER NOT NULL DEFAULT 0,
        cycle INTEGER NOT NULL DEFAULT 0,
        triggered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        next_escalation_at TIMESTAMPTZ,
        acknowledged_at TIMESTAMPTZ,
        acknowledged_by UUID,
        resolved_at TIMESTAMPTZ
      )
    `);
    // At most one open alert per issue, even with concurrent updates.
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_oncall_alerts_open_issue ON ${q}.oncall_alerts (issue_id)
       WHERE status IN ('triggered', 'acknowledged')`
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS idx_oncall_alerts_issue ON ${q}.oncall_alerts (issue_id)`
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS idx_oncall_alerts_status ON ${q}.oncall_alerts (status, triggered_at DESC)`
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS idx_oncall_alerts_application ON ${q}.oncall_alerts (application_id, triggered_at DESC)`
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS idx_oncall_alerts_triggered_at ON ${q}.oncall_alerts (triggered_at DESC)`
    );

    await pool.query(`
      CREATE TABLE IF NOT EXISTS ${q}.oncall_alert_events (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        alert_id UUID NOT NULL,
        event_type VARCHAR(20) NOT NULL
          CHECK (event_type IN ('notified', 'escalated', 'acknowledged', 'resolved')),
        step_number INTEGER,
        cycle INTEGER NOT NULL DEFAULT 0,
        user_id UUID,
        channel VARCHAR(20),
        delivery_status VARCHAR(20)
          CHECK (delivery_status IN ('pending', 'sent', 'failed', 'skipped', 'cancelled')),
        details JSONB NOT NULL DEFAULT '{}',
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
      )
    `);
    await pool.query(
      `CREATE INDEX IF NOT EXISTS idx_oncall_alert_events_alert ON ${q}.oncall_alert_events (alert_id, created_at)`
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS idx_oncall_alert_events_pending ON ${q}.oncall_alert_events (alert_id)
       WHERE delivery_status = 'pending'`
    );
  }

  logger.info('Migration 040: on-call alert tables created across all tenant schemas');
}
