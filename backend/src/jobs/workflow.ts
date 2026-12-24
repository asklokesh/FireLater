import { Worker, type Job } from 'bullmq';
import { pool } from '../config/database.js';
import { queueConnection } from '../config/queue-connection.js';
import { processEntityWorkflows } from '../services/workflow-events.js';
import { runAllScheduledWorkflows } from '../services/workflow-scheduled.js';
import type { WorkflowEntityType } from '../services/workflow.js';
import { cacheService } from '../utils/cache.js';
import { logger } from '../utils/logger.js';
import {
  WORKFLOW_QUEUE_NAME,
  WORKFLOW_SCHEDULED_JOB,
  closeWorkflowQueue,
  getWorkflowQueue,
  type WorkflowEventJob,
} from './workflowQueue.js';

export const SCHEDULED_RULES_INTERVAL_MS = 60 * 1000;

let worker: Worker | null = null;

export async function handleWorkflowJob(job: Pick<Job, 'name' | 'data'>): Promise<void> {
  if (job.name === WORKFLOW_SCHEDULED_JOB) return runAllScheduledWorkflows();
  const { tenantSlug, entityType, entityId } = job.data as WorkflowEventJob;
  await processEntityWorkflows(tenantSlug, entityType as WorkflowEntityType, entityId);
}

/** An upgrade changes rules in SQL; rules cached by the previous release must not be served. */
async function dropCachedRules(): Promise<void> {
  const { rows } = await pool.query("SELECT slug FROM public.tenants WHERE status='active'");
  await Promise.all(rows.map(({ slug }) => cacheService.invalidateTenant(slug, 'workflows')));
}

export function startWorkflowAutomation(): Worker {
  if (worker) return worker;
  worker = new Worker(WORKFLOW_QUEUE_NAME, handleWorkflowJob, {
    connection: { ...queueConnection, maxRetriesPerRequest: null },
    concurrency: 4,
  });
  worker.on('error', (err) => logger.error({ err }, 'Workflow worker error'));
  worker.on('failed', (job, err) => logger.error({ err, jobId: job?.id }, 'Workflow job failed'));
  // Not awaited: startup must not wait for Redis.
  dropCachedRules().catch((err) => logger.warn({ err }, 'Failed to clear cached workflow rules'));
  getWorkflowQueue()
    .upsertJobScheduler(
      'workflow-scheduled-rules',
      { every: SCHEDULED_RULES_INTERVAL_MS },
      { name: WORKFLOW_SCHEDULED_JOB, data: {}, opts: { attempts: 1 } },
    )
    .catch((err) => logger.error({ err }, 'Failed to schedule workflow rules'));
  return worker;
}

export async function stopWorkflowAutomation(): Promise<void> {
  if (worker) {
    await worker.close();
    worker = null;
  }
  await closeWorkflowQueue();
}
