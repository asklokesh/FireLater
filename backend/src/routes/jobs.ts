import { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { validate } from '../middleware/validation.js';
import { ConflictError, NotFoundError } from '../utils/errors.js';
import { requireDeploymentOperator, requirePermission } from '../middleware/auth.js';
import {
  getAllQueuesStatus,
  getSchedulerStatus,
  triggerTask,
} from '../jobs/index.js';
import {
  scheduledReportsQueue,
  healthScoreQueue,
  slaBreachQueue,
  notificationQueue,
  cloudSyncQueue,
  cleanupQueue,
} from '../jobs/queues.js';

const queues = {
  'scheduled-reports': scheduledReportsQueue,
  'health-scores': healthScoreQueue,
  'sla-breaches': slaBreachQueue,
  notifications: notificationQueue,
  'cloud-sync': cloudSyncQueue,
  cleanup: cleanupQueue,
};

const getQueue = (name: string) => Object.hasOwn(queues, name) ? queues[name as keyof typeof queues] : undefined;
const scopedJobParams = z.object({ queueName: z.string().min(1).max(80), jobId: z.string().regex(/^[A-Za-z0-9_-]{1,180}$/) });
type ScopedJobParams = z.infer<typeof scopedJobParams>;

async function tenantJob(params: ScopedJobParams, tenantSlug: string) {
  const job = await getQueue(params.queueName)?.getJob(params.jobId);
  if (!job || job.data?.tenantSlug !== tenantSlug) throw new NotFoundError('Job', params.jobId);
  return job;
}

// ============================================
// JOBS ROUTES (Admin only)
// ============================================

const jobsRoutes: FastifyPluginAsync = async (app) => {
  app.get<{ Params: ScopedJobParams }>('/queues/:queueName/jobs/:jobId', {
    preHandler: [requirePermission('admin:read'), validate({ params: scopedJobParams })],
  }, async request => {
    const job = await tenantJob(request.params, request.user.tenantSlug);
    return { id: job.id, name: job.name, state: await job.getState(), timestamp: job.timestamp, attempts: job.attemptsMade };
  });
  app.post<{ Params: ScopedJobParams }>('/queues/:queueName/jobs/:jobId/retry', {
    preHandler: [requirePermission('admin:write'), validate({ params: scopedJobParams })],
  }, async (request, reply) => {
    const job = await tenantJob(request.params, request.user.tenantSlug);
    if (await job.getState() !== 'failed') throw new ConflictError('Only a failed job can be retried.');
    await job.retry('failed');
    return reply.code(202).send({ id: job.id, accepted: true });
  });

  // Get all queue statuses
  app.get(
    '/queues',
    {
      preHandler: [requireDeploymentOperator, requirePermission('admin:read')],
    },
    async (_request, _reply) => {
      const statuses = await getAllQueuesStatus();
      return { queues: statuses };
    }
  );

  // Get scheduler status
  app.get(
    '/scheduler',
    {
      preHandler: [requireDeploymentOperator, requirePermission('admin:read')],
    },
    async (_request, _reply) => {
      const status = getSchedulerStatus();
      return { tasks: status };
    }
  );

  // Get specific queue details
  app.get<{ Params: { queueName: string } }>(
    '/queues/:queueName',
    {
      preHandler: [requireDeploymentOperator, requirePermission('admin:read')],
    },
    async (request, reply) => {
      const { queueName } = request.params;

      const queue = getQueue(queueName);
      if (!queue) {
        return reply.status(404).send({ error: 'Queue not found' });
      }

      const [waiting, active, completed, failed, delayed, paused] = await Promise.all([
        queue.getWaiting(0, 10),
        queue.getActive(0, 10),
        queue.getCompleted(0, 10),
        queue.getFailed(0, 10),
        queue.getDelayed(0, 10),
        queue.isPaused(),
      ]);

      return {
        name: queueName,
        paused,
        jobs: {
          waiting: waiting.map((j) => ({ id: j.id, name: j.name, timestamp: j.timestamp })),
          active: active.map((j) => ({ id: j.id, name: j.name, timestamp: j.timestamp })),
          completed: completed.map((j) => ({ id: j.id, name: j.name, timestamp: j.timestamp })),
          failed: failed.map((j) => ({
            id: j.id,
            name: j.name,
            timestamp: j.timestamp,
          })),
          delayed: delayed.map((j) => ({ id: j.id, name: j.name, delay: j.delay, timestamp: j.timestamp })),
        },
      };
    }
  );

  // Trigger a scheduled task manually
  app.post<{ Params: { taskName: string } }>(
    '/scheduler/:taskName/trigger',
    {
      preHandler: [requireDeploymentOperator, requirePermission('admin:write')],
    },
    async (request, reply) => {
      const { taskName } = request.params;

      try {
        const result = await triggerTask(taskName);
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error';
        return reply.status(400).send({ error: message });
      }
    }
  );

  // Pause a queue
  app.post<{ Params: { queueName: string } }>(
    '/queues/:queueName/pause',
    {
      preHandler: [requireDeploymentOperator, requirePermission('admin:write')],
    },
    async (request, reply) => {
      const { queueName } = request.params;

      const queue = getQueue(queueName);
      if (!queue) {
        return reply.status(404).send({ error: 'Queue not found' });
      }

      await queue.pause();
      return { success: true, queue: queueName, paused: true };
    }
  );

  // Resume a queue
  app.post<{ Params: { queueName: string } }>(
    '/queues/:queueName/resume',
    {
      preHandler: [requireDeploymentOperator, requirePermission('admin:write')],
    },
    async (request, reply) => {
      const { queueName } = request.params;

      const queue = getQueue(queueName);
      if (!queue) {
        return reply.status(404).send({ error: 'Queue not found' });
      }

      await queue.resume();
      return { success: true, queue: queueName, paused: false };
    }
  );

  // Clean failed jobs from a queue
  app.delete<{ Params: { queueName: string } }>(
    '/queues/:queueName/failed',
    {
      preHandler: [requireDeploymentOperator, requirePermission('admin:write')],
    },
    async (request, reply) => {
      const { queueName } = request.params;

      const queue = getQueue(queueName);
      if (!queue) {
        return reply.status(404).send({ error: 'Queue not found' });
      }

      const failed = await queue.getFailed();
      await Promise.all(failed.map((job) => job.remove()));

      return { success: true, queue: queueName, removedCount: failed.length };
    }
  );

  // Retry all failed jobs in a queue
  app.post<{ Params: { queueName: string } }>(
    '/queues/:queueName/retry-failed',
    {
      preHandler: [requireDeploymentOperator, requirePermission('admin:write')],
    },
    async (request, reply) => {
      const { queueName } = request.params;

      const queue = getQueue(queueName);
      if (!queue) {
        return reply.status(404).send({ error: 'Queue not found' });
      }

      const failed = await queue.getFailed();
      await Promise.all(failed.map((job) => job.retry()));

      return { success: true, queue: queueName, retriedCount: failed.length };
    }
  );
};

export default jobsRoutes;
