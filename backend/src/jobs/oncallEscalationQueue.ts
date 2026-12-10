import { Queue } from 'bullmq';
import { redisConnection } from '../config/redis.js';
import { logger } from '../utils/logger.js';

// ============================================
// ON-CALL ESCALATION QUEUE
// ============================================
// One delayed job per alert. The worker (oncall-escalation.ts) moves the same
// job forward after each step, so there is never more than one per alert.

export const ONCALL_QUEUE_NAME = 'oncall-escalation';
export const ONCALL_ALERT_JOB = 'escalate';
export const ONCALL_RECONCILE_JOB = 'reconcile';

export interface OncallJobData {
  tenantSlug?: string;
  alertId?: string;
}

/** Upper bound on waiting for Redis from a request path. */
const QUEUE_OP_TIMEOUT_MS = 3000;

/** BullMQ rejects custom ids with a single ':', hence the dash. */
export function oncallJobId(alertId: string): string {
  return `oncall-alert-${alertId}`;
}

/**
 * The shared connection settings stop reconnecting after three attempts. Pending
 * pages must survive a Redis outage, so this queue keeps retrying.
 */
export function oncallRedisConnection() {
  return {
    ...redisConnection,
    maxRetriesPerRequest: null,
    retryStrategy: (times: number) => Math.min(times * 500, 5000),
  };
}

let queue: Queue<OncallJobData> | null = null;

export function getOncallQueue(): Queue<OncallJobData> {
  if (!queue) {
    queue = new Queue<OncallJobData>(ONCALL_QUEUE_NAME, {
      connection: oncallRedisConnection(),
      defaultJobOptions: {
        attempts: 20,
        backoff: { type: 'fixed', delay: 15000 },
        removeOnComplete: true,
        removeOnFail: { age: 7 * 24 * 3600, count: 1000 },
      },
    });
    queue.on('error', (err) => {
      logger.error({ err }, 'On-call escalation queue error');
    });
  }
  return queue;
}

async function withTimeout<T>(operation: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('On-call queue operation timed out')), QUEUE_OP_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ensure the alert has exactly one pending job. Safe to call repeatedly: a job
 * that is already waiting, delayed or running is left alone.
 */
export async function scheduleEscalation(tenantSlug: string, alertId: string, delayMs = 0): Promise<void> {
  await withTimeout((async () => {
    const q = getOncallQueue();
    const jobId = oncallJobId(alertId);
    const existing = await q.getJob(jobId);
    if (existing) {
      const state = await existing.getState();
      if (state !== 'failed' && state !== 'completed') return;
      await existing.remove();
    }
    await q.add(ONCALL_ALERT_JOB, { tenantSlug, alertId }, { jobId, delay: Math.max(0, delayMs) });
  })());
}

/**
 * Remove the pending job. A job that is running right now cannot be removed; it
 * re-reads the alert before sending anything and finishes on its own.
 */
export async function cancelEscalation(alertId: string): Promise<void> {
  await withTimeout(getOncallQueue().remove(oncallJobId(alertId)));
}

export async function closeOncallQueue(): Promise<void> {
  if (queue) {
    await queue.close();
    queue = null;
  }
}
