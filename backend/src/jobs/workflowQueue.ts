import { Queue } from 'bullmq';
import { queueConnection } from '../config/queue-connection.js';
import { logger } from '../utils/logger.js';

export const WORKFLOW_QUEUE_NAME = 'workflow-automation';
export const WORKFLOW_EVENT_JOB = 'workflow-event';
export const WORKFLOW_SCHEDULED_JOB = 'scheduled-rules';

export interface WorkflowEventJob {
  tenantSlug: string;
  eventId: string;
  entityType: string;
  entityId: string;
}

const QUEUE_TIMEOUT_MS = 5000;
let queue: Queue | null = null;

export function getWorkflowQueue(): Queue {
  if (!queue) {
    queue = new Queue(WORKFLOW_QUEUE_NAME, {
      connection: queueConnection,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
        // The event row in PostgreSQL is the record of pending work. A finished
        // or failed job must not stop the same event from being queued again.
        removeOnComplete: true,
        removeOnFail: true,
      },
    });
    queue.on('error', (err) => logger.error({ err }, 'Workflow queue error'));
  }
  return queue;
}

/** One job per event: the event id is the version of the ticket change. */
export function workflowJobId(job: WorkflowEventJob): string {
  return `workflow-${job.tenantSlug}-${job.entityType}-${job.entityId}-${job.eventId}`;
}

export async function enqueueWorkflowEvents(jobs: WorkflowEventJob[]): Promise<void> {
  if (!jobs.length) return;
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      getWorkflowQueue().addBulk(
        jobs.map((data) => ({ name: WORKFLOW_EVENT_JOB, data, opts: { jobId: workflowJobId(data) } })),
      ),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Workflow queue timed out')), QUEUE_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function closeWorkflowQueue(): Promise<void> {
  if (queue) {
    await queue.close();
    queue = null;
  }
}
