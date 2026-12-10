import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';

vi.mock('../../../src/services/oncall-alerts.js', () => ({
  ALERT_STATUSES: ['triggered', 'acknowledged', 'resolved', 'exhausted'],
  oncallAlertService: {
    list: vi.fn(),
    findById: vi.fn(),
    acknowledge: vi.fn(),
    resolve: vi.fn(),
  },
}));

vi.mock('../../../src/services/auth.js', () => ({
  authService: {
    getCachedPermissions: vi.fn(),
    getUserPermissions: vi.fn(),
    cacheUserPermissions: vi.fn(),
  },
}));

import oncallRoutes from '../../../src/routes/oncall.js';
import { setupSwagger } from '../../../src/docs/swagger.js';
import { oncallAlertService } from '../../../src/services/oncall-alerts.js';
import { authService } from '../../../src/services/auth.js';
import { ConflictError, ForbiddenError } from '../../../src/utils/errors.js';

const service = vi.mocked(oncallAlertService);
const ALERT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

let app: FastifyInstance;

const headers = (roles: string[] = []) => ({
  authorization: `Bearer ${app.jwt.sign({ userId: 'u1', tenantId: 't', tenantSlug: 'acme', email: 'u@a.test', roles })}`,
});
const permissions = (...list: string[]) => vi.mocked(authService.getCachedPermissions).mockResolvedValue(list);

beforeAll(async () => {
  app = Fastify();
  await setupSwagger(app);
  await app.register(jwt, { secret: 'test-secret-that-is-long-enough-for-hs256' });
  await app.register(oncallRoutes, { prefix: '/v1/oncall' });
  await app.ready();
});
afterAll(() => app.close());

beforeEach(() => {
  vi.clearAllMocks();
  permissions();
  service.list.mockResolvedValue({ alerts: [], total: 0 });
  service.findById.mockResolvedValue({ id: ALERT } as never);
  service.acknowledge.mockResolvedValue({ id: ALERT } as never);
  service.resolve.mockResolvedValue({ id: ALERT } as never);
});

describe('GET /v1/oncall/alerts', () => {
  it('requires oncall:read', async () => {
    const res = await app.inject({ url: '/v1/oncall/alerts', headers: headers() });

    expect(res.statusCode).toBe(403);
    expect(service.list).not.toHaveBeenCalled();
  });

  it('passes the filters and the caller tenant to the service', async () => {
    permissions('oncall:read');

    const res = await app.inject({
      url: `/v1/oncall/alerts?status=triggered&application_id=${ALERT}&schedule_id=${OTHER}&from=2026-01-01&to=2026-01-31&page=2&per_page=10`,
      headers: headers(),
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().pagination).toMatchObject({ page: 2, perPage: 10 });
    expect(service.list).toHaveBeenCalledWith(
      'acme',
      expect.objectContaining({ page: 2, perPage: 10 }),
      {
        status: 'triggered',
        applicationId: ALERT,
        scheduleId: OTHER,
        from: new Date('2026-01-01T00:00:00.000Z'),
        to: new Date('2026-01-31T23:59:59.999Z'),
      }
    );
  });

  it.each(['status=open', 'application_id=abc', 'schedule_id=abc', 'from=yesterday'])('rejects %s', async (query) => {
    permissions('oncall:read');

    const res = await app.inject({ url: `/v1/oncall/alerts?${query}`, headers: headers() });

    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(service.list).not.toHaveBeenCalled();
  });

  it('returns one alert', async () => {
    permissions('oncall:read');

    const res = await app.inject({ url: `/v1/oncall/alerts/${ALERT}`, headers: headers() });

    expect(res.statusCode).toBe(200);
    expect(service.findById).toHaveBeenCalledWith('acme', ALERT);
  });
});

describe.each(['acknowledge', 'resolve'] as const)('POST /v1/oncall/alerts/:id/%s', (action) => {
  const url = `/v1/oncall/alerts/${ALERT}/${action}`;

  it('requires authentication', async () => {
    const res = await app.inject({ method: 'POST', url });

    expect(res.statusCode).toBe(401);
    expect(service[action]).not.toHaveBeenCalled();
  });

  it('lets a user without oncall permissions through to the target check', async () => {
    const res = await app.inject({ method: 'POST', url, headers: headers() });

    expect(res.statusCode).toBe(200);
    expect(service[action]).toHaveBeenCalledWith('acme', ALERT, { userId: 'u1', canManage: false });
  });

  it.each([
    ['oncall:manage', [] as string[], ['oncall:manage']],
    ['the admin role', ['admin'], [] as string[]],
  ])('treats %s as a manager', async (_name, roles, granted) => {
    permissions(...granted);

    await app.inject({ method: 'POST', url, headers: headers(roles) });

    expect(service[action]).toHaveBeenCalledWith('acme', ALERT, { userId: 'u1', canManage: true });
  });

  it.each([
    [403, new ForbiddenError('no')],
    [409, new ConflictError('done')],
  ])('responds %i', async (status, error) => {
    service[action].mockRejectedValueOnce(error);

    const res = await app.inject({ method: 'POST', url, headers: headers() });

    expect(res.statusCode).toBe(status);
  });
});

describe('API docs', () => {
  it('lists the alert endpoints at /docs', async () => {
    const res = await app.inject({ url: '/docs/json' });

    const paths = res.json().paths;
    expect(paths['/v1/oncall/alerts'].get.tags).toEqual(['On-Call']);
    expect(paths['/v1/oncall/alerts/{id}'].get.summary).toBeTruthy();
    expect(paths['/v1/oncall/alerts/{id}/acknowledge'].post.summary).toBeTruthy();
    expect(paths['/v1/oncall/alerts/{id}/resolve'].post.summary).toBeTruthy();
  });

  it('offers teams as a step channel', async () => {
    permissions('oncall:manage');

    const res = await app.inject({
      method: 'POST',
      url: `/v1/oncall/escalation-policies/${ALERT}/steps`,
      headers: headers(),
      payload: { notifyType: 'user', userId: OTHER, notificationChannels: ['pager'] },
    });

    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.json())).toContain('teams');
  });
});
