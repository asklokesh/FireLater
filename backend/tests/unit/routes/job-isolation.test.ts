import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { randomUUID } from 'node:crypto';
import { config } from '../../../src/config/index.js';
import jobsRoutes from '../../../src/routes/jobs.js';
import { ActionCatalog } from '../../../src/services/assistant/actions.js';

const f = vi.hoisted(() => ({ getJob: vi.fn(), retry: vi.fn(), trigger: vi.fn(), stats: vi.fn() }));
vi.mock('../../../src/services/auth.js', () => ({ authService: { getCachedPermissions: async () => [] } }));
vi.mock('../../../src/jobs/index.js', () => ({ triggerTask: f.trigger, getAllQueuesStatus: f.stats, getSchedulerStatus: vi.fn() }));
vi.mock('../../../src/jobs/queues.js', () => {
  const queue = { getJob: f.getJob };
  return { scheduledReportsQueue: queue, healthScoreQueue: queue, slaBreachQueue: queue, notificationQueue: queue, cloudSyncQueue: queue, cleanupQueue: queue };
});
const app = Fastify();
const catalog = new ActionCatalog();
const operator = { userId: randomUUID(), tenantId: randomUUID(), tenantSlug: 'operations', roles: ['admin'] };
const tenant = { userId: randomUUID(), tenantId: randomUUID(), tenantSlug: 'other', roles: ['admin'] };
const headers = (actor: typeof operator) => ({ authorization: 'Bearer ' + app.jwt.sign(actor) });
const globalRoutes = [
  ['GET', '/queues'], ['GET','/scheduler'], ['GET','/queues/notifications'], ['POST','/scheduler/cleanup/trigger'],
  ['POST','/queues/notifications/pause'], ['POST','/queues/notifications/resume'], ['DELETE','/queues/notifications/failed'],
  ['POST','/queues/notifications/retry-failed'],
] as const;
beforeAll(async () => {
  await app.register(jwt, { secret: 'synthetic-local-operator-test-only' });
  catalog.observe(app);
  await app.register(jobsRoutes, { prefix: '/v1/jobs' });
  await app.ready();
});
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(config, 'deploymentOperators', 'get').mockReturnValue([operator.tenantId + ':' + operator.userId]);
});
afterAll(async () => { vi.restoreAllMocks(); await app.close(); });
describe('deployment and workspace queues', () => {
  it.each(globalRoutes)('requires a deployment-authorized identity for %s %s', async (method, path) => {
    for (const actor of [tenant, { ...tenant, userId: operator.userId }]) {
      const res = await app.inject({ method, url: '/v1/jobs' + path, headers: { ...headers(actor), 'x-deployment-operator': 'true' } });
      expect(res.statusCode).toBe(403);
    }
    expect(f.stats).not.toHaveBeenCalled();
    expect(f.trigger).not.toHaveBeenCalled();
  });
  it('authenticates operators and never offers global queues to the model', async () => {
    expect((await app.inject('/v1/jobs/queues')).statusCode).toBe(401);
    expect((await app.inject({ url: '/v1/jobs/queues', headers: headers(operator) })).statusCode).toBe(200);
    const admin = { roles: ['admin'], permissions: [] };
    expect(catalog.coverage(admin).routes.some(row => row.operation === 'GET /v1/jobs/queues')).toBe(false);
    expect(catalog.coverage({ ...admin, deploymentOperator: true }).routes).toEqual(expect.arrayContaining([
      expect.objectContaining({ operation: 'GET /v1/jobs/queues', mode: 'native-api' }),
    ]));
    expect(() => catalog.prepare({ operation: 'GET /v1/jobs/queues' }, { ...admin, deploymentOperator: true })).toThrow();
  });
  it('returns only same-tenant job metadata and retries only the matching failed job', async () => {
    f.getJob.mockResolvedValue({ id: 'example', name: 'tenant-job', data: { tenantSlug: tenant.tenantSlug, privateData: 'excluded' },
      timestamp: 1, attemptsMade: 1, getState: async () => 'failed', retry: f.retry });
    const url = '/v1/jobs/queues/notifications/jobs/example';
    expect((await app.inject({ url, headers: headers(operator) })).statusCode).toBe(404);
    expect((await app.inject({ url, headers: headers(tenant) })).json()).toEqual({ id: 'example', name: 'tenant-job', state: 'failed', timestamp: 1, attempts: 1 });
    expect((await app.inject({ method: 'POST', url: url + '/retry', headers: headers(operator) })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: url + '/retry', headers: headers(tenant) })).statusCode).toBe(202);
    expect(f.retry).toHaveBeenCalledExactlyOnceWith('failed');
  });
});
