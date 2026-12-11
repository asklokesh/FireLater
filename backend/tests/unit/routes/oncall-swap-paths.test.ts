import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';

const ID = '123e4567-e89b-12d3-a456-426614174000';

const shiftSwapService = vi.hoisted(() => ({
  list: vi.fn(),
  getMyRequests: vi.fn(),
  getAvailableToAccept: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock('../../../src/services/shiftSwaps.js', () => ({ shiftSwapService }));
vi.mock('../../../src/services/oncall.js', () => ({ oncallScheduleService: {}, escalationPolicyService: {}, icalExportService: {} }));
vi.mock('../../../src/middleware/auth.js', () => {
  const pass = async (request: { user?: unknown }) => {
    request.user = { userId: 'user-1', tenantSlug: 'acme', roles: [] };
  };
  return { authenticate: pass, optionalAuth: pass, requirePermission: () => pass, userHasPermission: vi.fn() };
});

import oncallRoutes, { swapAliasUrl } from '../../../src/routes/oncall.js';

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify({ rewriteUrl: (req) => swapAliasUrl(req.url ?? '/') });
  await app.register(oncallRoutes, { prefix: '/v1/oncall' });
  await app.ready();
});
afterAll(async () => { await app.close(); });

beforeEach(() => {
  shiftSwapService.list.mockReset().mockResolvedValue({ swaps: [], total: 0 });
  shiftSwapService.getMyRequests.mockReset().mockResolvedValue([]);
  shiftSwapService.getAvailableToAccept.mockReset().mockResolvedValue([]);
  shiftSwapService.cancel.mockReset().mockResolvedValue({ id: ID, status: 'cancelled' });
});

describe('Shift swap paths the web client uses', () => {
  it('DELETE /shift-swaps/:id cancels the swap', async () => {
    const res = await app.inject({ method: 'DELETE', url: `/v1/oncall/shift-swaps/${ID}` });

    expect(res.statusCode).toBe(204);
    expect(shiftSwapService.cancel).toHaveBeenCalledWith('acme', ID, 'user-1');
  });

  it.each(['/v1/oncall/swaps?status=pending', '/v1/oncall/swaps/my-requests', '/v1/oncall/swaps/available'])(
    'answers GET %s',
    async (url) => {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(200);
    }
  );

  it('answers DELETE /v1/oncall/swaps/:id', async () => {
    const res = await app.inject({ method: 'DELETE', url: `/v1/oncall/swaps/${ID}` });

    expect(res.statusCode).toBe(204);
    expect(shiftSwapService.cancel).toHaveBeenCalledWith('acme', ID, 'user-1');
  });

  it('rewrites only that path', () => {
    expect(swapAliasUrl('/v1/oncall/swaps')).toBe('/v1/oncall/shift-swaps');
    for (const url of ['/v1/oncall/swapsX', '/v1/oncall/schedules', '/v1/issues?next=/v1/oncall/swaps']) {
      expect(swapAliasUrl(url)).toBe(url);
    }
  });
});
