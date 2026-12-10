import { Queue, Worker } from 'bullmq';
import { config } from '../config/index.js';
import { pool } from '../config/database.js';
import { logger } from '../utils/logger.js';
import { captureJobFailure } from '../lib/jobErrors.js';
import { sweepTenantSla } from './processors/slaBreaches.js';

// ============================================
// SLA MONITOR JOB
// ============================================
// The schedule lives in Redis: however many replicas register it, BullMQ holds
// one job per interval and one worker takes it.

export const SLA_MONITOR_QUEUE = 'sla-monitor';
export const SLA_MONITOR_SCHEDULER_ID = 'sla-monitor-sweep';
const SWEEP_JOB = 'sweep';
const SWEEP_INTERVAL_MS = 60_000;

const connection = {
  host: new URL(config.redis.url).hostname || 'localhost',
  port: parseInt(new URL(config.redis.url).port || '6379', 10),
};

export async function runSlaSweep(): Promise<void> {
  const tenants = await pool.query(`SELECT slug FROM tenants WHERE status = 'active'`);
  for (const tenant of tenants.rows) {
    try {
      await sweepTenantSla(tenant.slug);
    } catch (error) {
      logger.error({ err: error, tenantSlug: tenant.slug }, 'SLA sweep failed for tenant');
    }
  }
}

let queue: Queue | null = null;
let worker: Worker | null = null;

export async function startSlaMonitorJob(intervalMs = SWEEP_INTERVAL_MS): Promise<void> {
  if (worker) return;

  queue = new Queue(SLA_MONITOR_QUEUE, { connection });
  queue.on('error', (err) => logger.error({ err }, 'SLA monitor queue error'));

  // One sweep at a time per replica; BullMQ hands each job to a single replica.
  worker = new Worker(SLA_MONITOR_QUEUE, runSlaSweep, { connection, concurrency: 1 });
  worker.on('failed', (job, err) => {
    captureJobFailure('job.slaMonitor', job, err);
    logger.error({ jobId: job?.id, err }, 'SLA monitor job failed');
  });
  worker.on('error', (err) => logger.error({ err }, 'SLA monitor worker error'));

  await queue.upsertJobScheduler(
    SLA_MONITOR_SCHEDULER_ID,
    { every: intervalMs },
    { name: SWEEP_JOB, data: {}, opts: { attempts: 1, removeOnComplete: 10, removeOnFail: 50 } }
  );
  logger.info({ intervalMs }, 'SLA monitor job scheduled');
}

export async function stopSlaMonitorJob(): Promise<void> {
  await worker?.close();
  await queue?.close();
  worker = null;
  queue = null;
}
