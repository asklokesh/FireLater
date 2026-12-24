import { pool } from '../config/database.js';
import { logger } from '../utils/logger.js';
import { invalidateOperationalData } from '../services/operations-cache.js';

export async function monitorSLABreaches(): Promise<void> {
  try {
    const now = new Date();

    // Get all tenants
    const tenantsResult = await pool.query('SELECT slug FROM tenants WHERE status = $1', ['active']);

    for (const tenant of tenantsResult.rows) {
      try {
        await flagTenantBreaches(tenant.slug, now);
      } catch (error) {
        logger.error(
          { tenant: tenant.slug, error },
          'Error monitoring SLA breaches for tenant'
        );
      }
    }
  } catch (error) {
    logger.error({ error }, 'Error in SLA breach monitoring job');
  }
}

/**
 * Flag one tenant's newly breached issues and notify about them. An issue that
 * is paused, or already marked breached, is left alone.
 */
export async function flagTenantBreaches(tenantSlug: string, now = new Date()): Promise<void> {
  const schemaName = `tenant_${tenantSlug.replace(/[^a-z0-9-]/gi, '').replace(/-/g, '_')}`;

  const result = await pool.query(`
    UPDATE ${schemaName}.issues
    SET sla_breached = true,
        response_met = CASE
          WHEN response_due_at < $1 AND first_response_at IS NULL THEN false
          ELSE response_met
        END,
        resolution_met = CASE
          WHEN resolution_due_at < $1 AND resolved_at IS NULL THEN false
          ELSE resolution_met
        END,
        updated_at = NOW()
    WHERE (
      (response_due_at < $1 AND first_response_at IS NULL AND (response_met IS NULL OR response_met = true))
      OR (resolution_due_at < $1 AND resolved_at IS NULL AND (resolution_met IS NULL OR resolution_met = true))
    )
    AND status NOT IN ('closed', 'resolved')
    AND sla_breached = false
    AND sla_paused_at IS NULL
    AND NOT COALESCE((sla_snapshot->'pauseStatuses') ? status, false)
    RETURNING id, issue_number, priority,
      (response_due_at < $1 AND first_response_at IS NULL) AS response_breached,
      (resolution_due_at < $1 AND resolved_at IS NULL) AS resolution_breached
  `, [now]);

  if (!result.rowCount) return;

  logger.warn(
    { tenant: tenantSlug, count: result.rowCount },
    'Updated issues with SLA breaches'
  );

  if (!result.rows?.length) return;

  const breaches = result.rows.flatMap((row) =>
    (['response', 'resolution'] as const)
      .filter((breachType) => row[`${breachType}_breached`])
      .map((breachType) => ({
        issueId: row.id,
        issueNumber: row.issue_number,
        priority: row.priority,
        breachType,
        breachedAt: now,
      }))
  );
  const { queueBreachNotifications } = await import('./processors/slaBreaches.js');
  await queueBreachNotifications(tenantSlug, schemaName, breaches);
  await invalidateOperationalData(tenantSlug, 'issues', breaches.map((breach) => breach.issueId));
}

// In-process timer. The application does not use it: it schedules the sweep
// through BullMQ (slaMonitorJob.ts) so that one replica runs each one.
let intervalId: NodeJS.Timeout | null = null;

export function startSLAMonitor(): void {
  if (intervalId) {
    logger.warn('SLA monitor already running');
    return;
  }

  logger.info('Starting SLA breach monitor');

  // Run immediately on start
  monitorSLABreaches().catch((error) => {
    logger.error({ error }, 'Initial SLA monitor run failed');
  });

  // Then run every minute
  intervalId = setInterval(() => {
    monitorSLABreaches().catch((error) => {
      logger.error({ error }, 'SLA monitor interval run failed');
    });
  }, 60000);
}

export function stopSLAMonitor(): void {
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
    logger.info('SLA breach monitor stopped');
  }
}
