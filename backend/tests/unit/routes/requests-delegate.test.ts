import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';

const REQUEST_ID = '123e4567-e89b-12d3-a456-426614174000';
const APPROVAL_ID = '223e4567-e89b-12d3-a456-426614174000';
const DELEGATE_ID = '323e4567-e89b-12d3-a456-426614174000';

const requestService = vi.hoisted(() => ({ delegateApproval: vi.fn() }));
vi.mock('../../../src/services/requests.js', () => ({ requestService }));
const asked = vi.hoisted(() => [] as string[]);
vi.mock('../../../src/middleware/auth.js', () => ({
  requirePermission: (...permissions: string[]) => async (request: { user?: unknown }) => {
    asked.push(...permissions);
    request.user = { userId: 'user-1', tenantSlug: 'acme', roles: [] };
  },
}));

import requestRoutes from '../../../src/routes/requests.js';

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify();
  await app.register(requestRoutes, { prefix: '/v1/requests' });
  await app.ready();
});
afterAll(async () => { await app.close(); });

beforeEach(() => {
  asked.length = 0;
  requestService.delegateApproval.mockReset().mockResolvedValue({ id: APPROVAL_ID, status: 'delegated' });
});

const delegate = (payload: Record<string, unknown>) =>
  app.inject({ method: 'POST', url: `/v1/requests/${REQUEST_ID}/approvals/${APPROVAL_ID}/delegate`, payload });

describe('POST /:id/approvals/:approvalId/delegate', () => {
  it('delegates the approval for an approver', async () => {
    const res = await delegate({ delegateTo: DELEGATE_ID, comments: 'on leave' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'delegated' });
    expect(asked).toEqual(['approvals:approve']);
    expect(requestService.delegateApproval).toHaveBeenCalledWith('acme', REQUEST_ID, APPROVAL_ID, DELEGATE_ID, 'on leave', 'user-1');
  });

  it('rejects a delegate that is not a user id', async () => {
    const res = await delegate({ delegateTo: 'bob' });

    expect(res.statusCode).toBe(400);
    expect(requestService.delegateApproval).not.toHaveBeenCalled();
  });
});
