/**
 * Service-layer workflows against a real PostgreSQL and Redis: the request goes
 * through the route, validation, permission check, service and database, and the
 * assertions read the stored rows back.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { servicesAvailable, startStack, type Stack } from '../helpers/stack.js';
import { createFactories, type Actor } from '../helpers/factories.js';

vi.unmock('../../src/config/redis.js');

describe.skipIf(!servicesAvailable)('service workflows (PostgreSQL + Redis)', () => {
  let stack: Stack;
  let make: ReturnType<typeof createFactories>;
  let admin: Actor, manager: Actor, agent: Actor, requester: Actor;
  let fulfilment: string, approvers: string;
  const schema = 'tenant_acme';

  beforeAll(async () => {
    stack = await startStack('workflows');
    make = createFactories(stack);
    ({ admin } = await make.tenant('acme'));
    manager = await make.user(admin, 'manager');
    agent = await make.user(admin, 'agent');
    requester = await make.user(admin, 'requester');
    fulfilment = await make.group(admin, [agent]);
    approvers = await make.group(admin, [manager]);
  }, 180_000);

  afterAll(async () => {
    await stack?.close();
  }, 60_000);

  describe('issue lifecycle', () => {
    it('moves from new to closed and keeps the history in the database', async () => {
      const issue = await make.issue(requester, { priority: 'high' });
      expect(issue.status).toBe('new');

      const assigned = await make.ok(admin, 'POST', `/issues/${issue.id}/assign`, { assignedTo: agent.id });
      expect(assigned.assigned_to).toBe(agent.id);

      await make.ok(agent, 'POST', `/issues/${issue.id}/comments`, { content: 'checking the toner' });
      await make.ok(agent, 'POST', `/issues/${issue.id}/resolve`, {
        resolutionCode: 'fixed',
        resolutionNotes: 'Replaced the fuser',
      });
      await make.ok(agent, 'POST', `/issues/${issue.id}/close`);

      const [stored] = await stack.sql<{ status: string; resolved_by: string; closed_at: Date | null }>(
        `SELECT status, resolved_by, closed_at FROM ${schema}.issues WHERE id = $1`,
        [issue.id]
      );
      expect(stored).toMatchObject({ status: 'closed', resolved_by: agent.id });
      expect(stored.closed_at).not.toBeNull();

      const comments = await stack.sql<{ content: string }>(
        `SELECT content FROM ${schema}.issue_comments WHERE issue_id = $1`,
        [issue.id]
      );
      expect(comments.map((row) => row.content.trim())).toContain('<p>checking the toner</p>');
    });

    it('filters the list by status and by search text', async () => {
      const wanted = await make.issue(requester, { title: 'Quarterly ledger export is empty' });
      const found = await make.ok(admin, 'GET', '/issues?status=new&search=ledger');
      expect(found.data.map((row: { id: string }) => row.id)).toEqual([wanted.id]);
      expect(found.pagination.total).toBe(1);
    });

    it('refuses to resolve an issue that does not exist', async () => {
      const response = await make.api(agent, 'POST', '/issues/00000000-0000-4000-8000-000000000000/resolve', {
        resolutionCode: 'fixed',
        resolutionNotes: 'n/a',
      });
      expect(response.statusCode).toBe(404);
    });
  });

  describe('service request approval', () => {
    let itemId: string;

    beforeAll(async () => {
      itemId = (
        await make.catalogItem(admin, {
          approvalRequired: true,
          approvalGroupId: approvers,
          fulfillmentGroupId: fulfilment,
        })
      ).id;
    });

    async function pendingApproval() {
      const request = await make.request(requester, itemId, { formData: {} });
      expect(request.status).toBe('pending_approval');
      const approvals = await stack.sql<{ id: string; status: string }>(
        `SELECT id, status FROM ${schema}.request_approvals WHERE request_id = $1`,
        [request.id]
      );
      expect(approvals.map((row) => row.status)).toEqual(['pending']);
      return { request, approvalId: approvals[0].id };
    }

    const statusOf = async (requestId: string) =>
      (await stack.sql<{ status: string }>(`SELECT status FROM ${schema}.service_requests WHERE id = $1`, [requestId]))[0]
        .status;

    it('approves a request and records who decided', async () => {
      const { request, approvalId } = await pendingApproval();
      await make.ok(manager, 'POST', `/requests/${request.id}/approvals/${approvalId}/approve`, { comments: 'ok' });

      expect(await statusOf(request.id)).toBe('approved');
      const [approval] = await stack.sql<{ status: string; approver_id: string }>(
        `SELECT status, approver_id FROM ${schema}.request_approvals WHERE id = $1`,
        [approvalId]
      );
      expect(approval).toEqual({ status: 'approved', approver_id: manager.id });
    });

    it('rejects a request', async () => {
      const { request, approvalId } = await pendingApproval();
      await make.ok(manager, 'POST', `/requests/${request.id}/approvals/${approvalId}/reject`, { comments: 'no budget' });
      expect(await statusOf(request.id)).toBe('rejected');
    });

    it('does not let the requester decide their own request', async () => {
      const { request, approvalId } = await pendingApproval();
      const response = await make.api(requester, 'POST', `/requests/${request.id}/approvals/${approvalId}/approve`, {});
      expect(response.statusCode).toBe(403);
      expect(await statusOf(request.id)).toBe('pending_approval');
    });
  });

  describe('change lifecycle', () => {
    it('walks a change from draft to completed', async () => {
      const change = await make.ok(agent, 'POST', '/changes', { title: 'Patch the print server', type: 'normal' });
      const status = async () =>
        (await stack.sql<{ status: string }>(`SELECT status FROM ${schema}.change_requests WHERE id = $1`, [change.id]))[0]
          .status;

      expect(await status()).toBe('draft');
      await make.ok(admin, 'POST', `/changes/${change.id}/submit`);
      await make.ok(admin, 'POST', `/changes/${change.id}/approve`, {});
      expect(await status()).toBe('approved');
      await make.ok(admin, 'POST', `/changes/${change.id}/schedule`, {
        plannedStart: '2030-01-01T10:00:00.000Z',
        plannedEnd: '2030-01-01T11:00:00.000Z',
      });
      await make.ok(admin, 'POST', `/changes/${change.id}/start`);
      await make.ok(admin, 'POST', `/changes/${change.id}/complete`, {});
      expect(await status()).toBe('completed');
    });

    it('refuses to start a change nobody approved', async () => {
      const change = await make.ok(agent, 'POST', '/changes', { title: 'Unreviewed firewall edit' });
      const response = await make.api(admin, 'POST', `/changes/${change.id}/start`);
      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(response.statusCode).toBeLessThan(500);
    });
  });

  describe('two workspaces', () => {
    it('keeps their records apart, even with the same ids in the URL', async () => {
      const other = await make.tenant('globex');
      const mine = await make.issue(admin, { title: 'Only acme may see this' });

      expect((await make.api(other.admin, 'GET', `/issues/${mine.id}`)).statusCode).toBe(404);
      expect((await make.ok(other.admin, 'GET', '/issues')).data).toEqual([]);
      expect(
        (await make.api(other.admin, 'PUT', `/issues/${mine.id}`, { title: 'Taken over by globex' })).statusCode
      ).toBe(404);
      expect((await make.ok(admin, 'GET', `/issues/${mine.id}`)).title).toBe('Only acme may see this');
    });
  });
});
