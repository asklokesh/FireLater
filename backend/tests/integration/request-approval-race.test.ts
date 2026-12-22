import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const database = vi.hoisted(() => {
  const url = process.env.RELEASE_TEST_DATABASE_URL || process.env.APPROVAL_IT_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return url;
});

// Uses a newly provisioned tenant in an already migrated PostgreSQL database.
describe.skipIf(!database)('request approval assignment and concurrency on PostgreSQL', () => {
  const tenant = 'approval-test-' + randomUUID().slice(0, 8);
  const schema = 'tenant_' + tenant.replaceAll('-', '_');
  let pool: typeof import('../../src/config/database.js').pool;
  let service: typeof import('../../src/services/requests.js').requestService;
  let admin: string, group: string, reviewer: string, outsider: string, tenantId: string;
  beforeAll(async () => {
    ({ pool } = await import('../../src/config/database.js'));
    ({ requestService: service } = await import('../../src/services/requests.js'));
    const { tenantService } = await import('../../src/services/tenant.js');
    const entry = await tenantService.create({
      slug: tenant,
      name: tenant,
      adminEmail: 'approver@example.test',
      adminName: 'Approver',
      adminPassword: randomUUID(),
    });
    tenantId = entry.id;
    admin = (await pool.query(`SELECT id FROM ${schema}.users WHERE email=$1`, ['approver@example.test']))
      .rows[0].id;
    [reviewer, outsider] = (
      await pool.query(`INSERT INTO ${schema}.users(name,email,password_hash)
      VALUES ('Reviewer','reviewer@example.test','test'),('Observer','observer@example.test','test') RETURNING id`)
    ).rows.map((u) => u.id);
    group = (await pool.query(`INSERT INTO ${schema}.groups(name) VALUES('Reviewers') RETURNING id`)).rows[0]
      .id;
    await pool.query(`INSERT INTO ${schema}.group_members(group_id,user_id) VALUES($1,$2)`, [
      group,
      reviewer,
    ]);
  });
  afterAll(async () => {
    if (tenantId) {
      await pool.query('DROP SCHEMA ' + schema + ' CASCADE');
      await pool.query('DELETE FROM public.tenants WHERE id=$1', [tenantId]);
    }
    await pool?.end();
  });
  async function pending(assignees: (string | null)[]) {
    const req = (
      await pool.query(
        `INSERT INTO ${schema}.service_requests(request_number,status,requester_id)
      VALUES(${schema}.next_id('request'),'pending_approval',$1) RETURNING id`,
        [admin],
      )
    ).rows[0].id;
    const approvals: string[] = [];
    for (const approver of assignees) {
      const a = await pool.query(
        `INSERT INTO ${schema}.request_approvals(request_id,approver_id,approver_group_id)
        VALUES($1,$2,$3) RETURNING id`,
        [req, approver, approver ? null : group],
      );
      approvals.push(a.rows[0].id);
    }
    return { req, approvals };
  }
  it('commits a single terminal history entry for simultaneous approvals', async () => {
    const { req, approvals } = await pending([admin, reviewer]);
    await Promise.all([
      service.approve(tenant, req, approvals[0], '', admin),
      service.approve(tenant, req, approvals[1], '', reviewer),
    ]);
    expect(
      (await pool.query(`SELECT to_status FROM ${schema}.request_status_history WHERE request_id=$1`, [req]))
        .rows,
    ).toEqual([{ to_status: 'approved' }]);
  });
  it('accepts only one competing decision on the same approval', async () => {
    const {
      req,
      approvals: [id],
    } = await pending([admin]);
    const results = await Promise.allSettled([
      service.approve(tenant, req, id, '', admin),
      service.reject(tenant, req, id, '', admin),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });
  it('removes all pending actions on rejection', async () => {
    const { req, approvals } = await pending([admin, reviewer]);
    await service.reject(tenant, req, approvals[0], 'Budget', admin);
    await expect(service.approve(tenant, req, approvals[1], '', reviewer)).rejects.toThrow('not pending');
    expect(await service.getPendingApprovals(tenant, reviewer)).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ request_id: req })]),
    );
  });
  it('restricts group decisions and atomically transfers a decision to an eligible delegate', async () => {
    const {
      req,
      approvals: [id],
    } = await pending([null]);
    await expect(service.approve(tenant, req, id, '', outsider)).rejects.toThrow('different approver');
    expect(await service.getPendingApprovals(tenant, reviewer)).toEqual(
      expect.arrayContaining([expect.objectContaining({ id })]),
    );
    expect(await service.listApprovalDelegates(tenant, reviewer, 'Approver')).toEqual([
      expect.objectContaining({ id: admin }),
    ]);
    await expect(service.delegateApproval(tenant, req, id, outsider, '', reviewer)).rejects.toThrow(
      'Eligible approver',
    );
    const races = await Promise.allSettled([
      service.delegateApproval(tenant, req, id, admin, 'Cover shift', reviewer),
      service.delegateApproval(tenant, req, id, admin, 'Retry', reviewer),
    ]);
    expect(races.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const inbox = (await service.getPendingApprovals(tenant, admin)) as { id: string; request_id: string }[];
    const next = inbox.filter((row) => row.request_id === req);
    expect(next).toHaveLength(1);
    expect((await service.approve(tenant, req, next[0].id, '', admin)).status).toBe('approved');
  });
});
