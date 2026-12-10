import { DelayedError, Job, Worker } from 'bullmq';
import { pool } from '../config/database.js';
import { logger } from '../utils/logger.js';
import { oncallAlertService } from '../services/oncall-alerts.js';
import {
  ONCALL_QUEUE_NAME,
  ONCALL_RECONCILE_JOB,
  closeOncallQueue,
  getOncallQueue,
  oncallRedisConnection,
  type OncallJobData,
} from './oncallEscalationQueue.js';

// ============================================
// ON-CALL ESCALATION JOB
// ============================================
// Delayed jobs live in Redis, so pending escalations survive a restart and are
// taken by exactly one replica. A slower repeating sweep repairs lost jobs.

const RECONCILE_INTERVAL_MS = 30000;
const RECONCILE_SCHEDULER_ID = 'oncall-escalation-reconcile';
/** Avoids waking a few milliseconds before the database considers a step due. */
const WAKE_MARGIN_MS = 50;

export async function reconcileOncallAlerts(): Promise<void> {
  const tenants = await pool.query(`SELECT slug FROM tenants WHERE status = 'active'`);
  for (const tenant of tenants.rows) {
    try {
      await oncallAlertService.reconcile(tenant.slug);
    } catch (error) {
      logger.error({ err: error, tenantSlug: tenant.slug }, 'Failed to reconcile on-call alerts for tenant');
    }
  }
}

export async function processOncallJob(job: Job<OncallJobData>, token?: string): Promise<void> {
  if (job.name === ONCALL_RECONCILE_JOB) {
    await reconcileOncallAlerts();
    return;
  }

  const { tenantSlug, alertId } = job.data;
  if (!tenantSlug || !alertId) {
    logger.error({ jobId: job.id }, 'On-call escalation job is missing its tenant or alert');
    return;
  }

  const delayMs = await oncallAlertService.processAlert(tenantSlug, alertId);
  if (delayMs === null) return;

  await job.moveToDelayed(Date.now() + delayMs + WAKE_MARGIN_MS, token);
  // An acknowledge that arrived while this job was running could not remove it.
  if ((await oncallAlertService.millisecondsUntilDue(tenantSlug, alertId)) === null) {
    await job.remove();
  }
  // Tells BullMQ the job was moved, not completed.
  throw new DelayedError();
}

let worker: Worker<OncallJobData> | null = null;

/** Start the worker and the reconcile sweep once; safe to call repeatedly. */
export function startOncallEscalation(): Worker<OncallJobData> {
  if (worker) return worker;

  worker = new Worker<OncallJobData>(ONCALL_QUEUE_NAME, processOncallJob, {
    connection: oncallRedisConnection(),
    concurrency: 10,
    maxStalledCount: 5,
  });
  worker.on('failed', (job, err) => {
    logger.error({ jobId: job?.id, err }, 'On-call escalation job failed');
  });
  worker.on('error', (err) => {
    logger.error({ err }, 'On-call escalation worker error');
  });

  // Not awaited: startup must not wait for Redis or the first sweep.
  getOncallQueue()
    .upsertJobScheduler(
      RECONCILE_SCHEDULER_ID,
      { every: RECONCILE_INTERVAL_MS },
      { name: ONCALL_RECONCILE_JOB, data: {}, opts: { attempts: 1, removeOnFail: 10 } }
    )
    .catch((err) => logger.error({ err }, 'Failed to schedule on-call alert reconcile'));
  reconcileOncallAlerts().catch((err) => logger.error({ err }, 'Initial on-call alert reconcile failed'));

  return worker;
}

export async function stopOncallEscalation(): Promise<void> {
  if (worker) {
    await worker.close();
    worker = null;
  }
  await closeOncallQueue();
}
