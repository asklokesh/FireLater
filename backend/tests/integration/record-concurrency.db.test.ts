import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import type Redis from 'ioredis';

const enabled = vi.hoisted(() => {
  const db = process.env.RELEASE_TEST_DATABASE_URL,
    redis = process.env.RELEASE_TEST_REDIS_URL;
  if (db && redis) {
    process.env.DATABASE_URL = db;
    process.env.REDIS_URL = redis;
  }
  return Boolean(db && redis);
});
vi.unmock('../../src/config/redis.js');

describe.skipIf(!enabled)('concurrent incident and problem lifecycles on PostgreSQL and Redis', () => {
  const app = Fastify();
  const tenant = 'editing-' + randomUUID().slice(0, 8);
  let schema: string, actor: string, owner: string, limited: string, pool: Pool, redis: Redis;
  beforeAll(async () => {
    ({ pool } = await import('../../src/config/database.js'));
    ({ redis } = await import('../../src/config/redis.js'));
    await app.register(jwt, { secret: randomUUID() });
    await app.register((await import('../../src/middleware/validation.js')).validationPlugin);
    await app.register((await import('../../src/routes/issues.js')).default, { prefix: '/issues' });
    await app.register((await import('../../src/routes/problems.js')).default, { prefix: '/problems' });
    await app.register((await import('../../src/routes/bulk.js')).default, { prefix: '/bulk' });
    const { tenantService } = await import('../../src/services/tenant.js');
    const workspace = await tenantService.create({
      name: tenant,
      slug: tenant,
      adminName: 'Operator',
      adminEmail: 'owner@example.test',
      adminPassword: randomUUID(),
    });
    schema = tenantService.getSchemaName(tenant);
    actor = (await pool.query(`SELECT id FROM ${schema}.users WHERE email = 'owner@example.test'`)).rows[0]
      .id;
    const editor = (
      await pool.query(
        `INSERT INTO ${schema}.users(name,email,password_hash) VALUES('Editor','editor@example.test','test') RETURNING id`,
      )
    ).rows[0].id;
    const role = (
      await pool.query(
        `INSERT INTO ${schema}.roles(name,display_name) VALUES('limited_editor','Editor') RETURNING id`,
      )
    ).rows[0].id;
    await pool.query(
      `INSERT INTO ${schema}.role_permissions(role_id,permission_id) SELECT $1,id FROM ${schema}.permissions WHERE resource IN ('issues','changes','requests') AND action='update'`,
      [role],
    );
    await pool.query(`INSERT INTO ${schema}.user_roles(user_id,role_id) VALUES ($1,$2)`, [editor, role]);
    const signed = (userId: string, roles: string[]) =>
      app.jwt.sign({ tenantSlug: tenant, tenantId: workspace.id, userId, roles });
    owner = signed(actor, ['admin']);
    limited = signed(editor, ['limited_editor']);
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    await (await import('../../src/jobs/bulkQueue.js')).closeBulkQueue();
    if (schema) await (await import('../../src/services/tenant.js')).tenantService.delete(tenant);
    await redis?.quit();
    await pool?.end();
  });

  const call = (
    method: 'GET' | 'PUT' | 'POST',
    url: string,
    payload?: Record<string, unknown>,
    token = owner,
  ) => app.inject({ method, url, headers: { authorization: 'Bearer ' + token }, payload });
  async function create(kind: 'issues' | 'problems') {
    const result = await call('POST', '/' + kind, { title: kind + ' acceptance ' + randomUUID() });
    expect(result.statusCode, result.body).toBe(201);
    return result.json();
  }

  it('saves against the actual edit snapshot despite cache entries, background writes and submillisecond legacy timestamps', async () => {
    const record = await create('issues'),
      url = '/issues/' + record.id;
    expect(record.version).toMatch(/^i1:/);
    await redis.set(
      `cache:${tenant}:issues:issue:${record.id}`,
      JSON.stringify({ ...record, title: 'stale cached entry' }),
    );
    await pool.query(
      `UPDATE ${schema}.issues SET sla_breached=true, updated_at='2026-03-27T16:52:01.123456Z' WHERE id=$1`,
      [record.id],
    );
    const actual = (await call('GET', url)).json();
    expect(actual).toMatchObject({
      sla_breached: true,
      title: record.title,
      version: record.version,
      updated_at: '2026-03-27T16:52:01.123Z',
    });
    const legacy = await call('PUT', url, {
      title: 'Saved by previous client',
      expectedVersion: '2026-03-27T12:52:01.123456-04:00',
    });
    expect(legacy.statusCode, legacy.body).toBe(200);
    const next = legacy.json();
    await pool.query(
      `UPDATE ${schema}.issues SET updated_at=clock_timestamp(), sla_breached=false WHERE id=$1`,
      [record.id],
    );
    const current = await call('PUT', url, { priority: 'high', expectedVersion: next.version });
    expect(current.statusCode, current.body).toBe(200);
    const stale = current.json();
    await pool.query(`UPDATE ${schema}.issues SET title='Another editor' WHERE id=$1`, [record.id]);
    expect(
      (await call('PUT', url, { priority: 'critical', expectedVersion: stale.version })).statusCode,
    ).toBe(409);
    expect((await call('GET', url)).json()).toMatchObject({ title: 'Another editor', priority: 'high' });
  });

  it.each(['version', 'updated_at'])(
    'accepts exactly one competing write and audit entry using %s',
    async (field) => {
      const record = await create('issues'),
        url = '/issues/' + record.id;
      const results = await Promise.all(
        ['First competing change', 'Second competing change'].map((title) =>
          call('PUT', url, { title, expectedVersion: record[field] }),
        ),
      );
      expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
      const winner = results.find((r) => r.statusCode === 200)!.json();
      expect((await call('GET', url)).json()).toMatchObject({ title: winner.title, version: winner.version });
      const { rows } = await pool.query(
        `SELECT action FROM ${schema}.audit_logs WHERE entity_id=$1 AND action='update'`,
        [record.id],
      );
      expect(rows).toHaveLength(1);
    },
  );

  it('records assignment, resolution and reopening milestones and enforces the same permissions in all entry points', async () => {
    const record = await create('issues'),
      url = '/issues/' + record.id;
    expect((await call('POST', url + '/reopen')).statusCode).toBe(400);
    const assigned = (await call('POST', url + '/assign', { assignedTo: actor })).json();
    expect(assigned).toMatchObject({
      status: 'assigned',
      assigned_to: actor,
      first_response_at: expect.any(String),
    });
    expect((await call('POST', url + '/assign', { assignedTo: actor })).json().first_response_at).toBe(
      assigned.first_response_at,
    );
    expect((await call('POST', url + '/status', { status: 'resolved' }, limited)).statusCode).toBe(403);
    expect(
      (await call('POST', '/bulk/issues/status', { ids: [record.id], status: 'resolved' }, limited))
        .statusCode,
    ).toBe(403);
    expect(
      (await call('POST', '/bulk/changes/status', { ids: [record.id], status: 'approved' }, limited))
        .statusCode,
    ).toBe(403);
    expect(
      (await call('POST', '/bulk/changes/status', { ids: [record.id], status: 'implementing' }, limited))
        .statusCode,
    ).toBe(403);
    expect(
      (await call('POST', '/bulk/requests/status', { ids: [record.id], status: 'approved' })).statusCode,
    ).toBe(400);
    const resolved = await call('POST', url + '/resolve', {
      resolutionCode: 'fixed',
      resolutionNotes: 'Hotfix shipped',
    });
    expect(resolved.json()).toMatchObject({
      status: 'resolved',
      resolved_by: actor,
      resolution_notes: 'Hotfix shipped',
      resolved_at: expect.any(String),
    });
    expect((await call('POST', url + '/close')).json()).toMatchObject({ status: 'closed', closed_by: actor });
    expect((await call('POST', url + '/close')).statusCode).toBe(200);
    expect((await call('POST', url + '/reopen')).json()).toMatchObject({
      status: 'in_progress',
      resolved_at: null,
      resolved_by: null,
      closed_by: null,
      closed_at: null,
      resolution_code: null,
      resolution_notes: null,
      time_to_resolution: null,
    });
    const pairs = (await call('GET', url + '/history'))
      .json()
      .data.map((row: { from_status: string | null; to_status: string }) => [row.from_status, row.to_status]);
    expect(pairs).toHaveLength(5);
    expect(pairs).toEqual(
      expect.arrayContaining([
        [null, 'new'],
        ['new', 'assigned'],
        ['assigned', 'resolved'],
        ['resolved', 'closed'],
        ['closed', 'in_progress'],
      ]),
    );
  });

  it('rolls back the whole transition when history cannot be written or a bulk peer is ineligible', async () => {
    const left = await create('issues'),
      right = await create('issues');
    await call('POST', '/issues/' + left.id + '/status', { status: 'in_progress' });
    const invalid = await call('POST', '/bulk/issues/status', {
      ids: [left.id, right.id],
      status: 'pending',
    });
    expect(invalid.statusCode, invalid.body).toBe(400);
    expect((await call('GET', '/issues/' + left.id)).json().status).toBe('in_progress');
    await pool.query(
      `ALTER TABLE ${schema}.issue_status_history ADD CONSTRAINT test_history_failure CHECK (reason IS DISTINCT FROM 'fixture rejection')`,
    );
    try {
      expect(
        (
          await call('POST', '/issues/' + left.id + '/status', {
            status: 'pending',
            reason: 'fixture rejection',
          })
        ).statusCode,
      ).toBe(500);
      expect((await call('GET', '/issues/' + left.id)).json().status).toBe('in_progress');
    } finally {
      await pool.query(`ALTER TABLE ${schema}.issue_status_history DROP CONSTRAINT test_history_failure`);
    }
    const { executeWorkflowAction } = await import('../../src/services/workflow.js');
    expect(
      await executeWorkflowAction(
        tenant,
        { action_type: 'set_field', parameters: { field: 'status', value: 'pending' }, order: 0 },
        'issue',
        left.id,
        {},
      ),
    ).toEqual({ success: true });
    const outcome = await call('POST', '/bulk/issues/status', { ids: [left.id, right.id], status: 'closed' });
    expect(outcome.json()).toMatchObject({ affected: 2 });
    const history = (await call('GET', '/issues/' + left.id + '/history')).json().data;
    expect(history).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          from_status: 'in_progress',
          to_status: 'pending',
          changed_by: null,
          reason: 'Workflow rule',
        }),
        expect.objectContaining({ from_status: 'pending', to_status: 'closed', changed_by: actor }),
      ]),
    );
  });

  it('writes real workflow comments and escalations without a fictional user or duplicate target-level history', async () => {
    const record = await create('issues');
    const { executeWorkflowAction } = await import('../../src/services/workflow.js');
    const invoke = (action_type: 'add_comment' | 'escalate', parameters: Record<string, unknown>) =>
      executeWorkflowAction(tenant, { action_type, parameters, order: 0 }, 'issue', record.id, {});
    expect(await invoke('add_comment', { content: 'Automation recorded this', isInternal: true })).toEqual({
      success: true,
    });
    expect((await call('GET', '/issues/' + record.id + '/comments')).json().data).toContainEqual(
      expect.objectContaining({
        user_id: null,
        content: expect.stringContaining('Automation recorded this'),
        is_internal: true,
      }),
    );
    expect(await invoke('escalate', { escalationLevel: 2 })).toEqual({ success: true });
    expect(await invoke('escalate', { escalationLevel: 2 })).toEqual({ success: true });
    expect((await call('GET', '/issues/' + record.id)).json().escalation_level).toBe(2);
    const history = (await call('GET', '/issues/' + record.id + '/history')).json().data;
    const escalations = history.filter((row: { reason: string | null }) =>
      row.reason?.startsWith('Workflow escalated to level 2.'),
    );
    expect(escalations).toHaveLength(1);
    expect(escalations[0].changed_by).toBeNull();
  });

  it('runs bulk CAB votes and request fulfillment through their native approval and history rules', async () => {
    const changed =
      await pool.query(`INSERT INTO ${schema}.change_requests(change_number,title,status,cab_required)
      VALUES ('CHG-TEST-1','CAB coordination','submitted',true) RETURNING id`);
    const id = changed.rows[0].id;
    const bulkChange = (status: string, reason?: string) =>
      call('POST', '/bulk/changes/status', { ids: [id], status, reason });
    expect((await bulkChange('approved')).json()).toMatchObject({ affected: 1 });
    expect(
      (await pool.query(`SELECT status FROM ${schema}.change_requests WHERE id=$1`, [id])).rows[0].status,
    ).toBe('review');
    expect((await bulkChange('approved')).statusCode).toBe(400);
    expect((await bulkChange('scheduled')).statusCode).toBe(400);
    expect(
      (await pool.query(`SELECT status,approver_id FROM ${schema}.change_approvals WHERE change_id=$1`, [id]))
        .rows,
    ).toEqual([{ status: 'approved', approver_id: actor }]);
    expect((await bulkChange('rejected')).statusCode).toBe(400);
    const actorVote = (
      await pool.query(
        `SELECT new_values FROM ${schema}.audit_logs WHERE entity_id=$1 AND entity_type='changes'`,
        [id],
      )
    ).rows;
    expect(actorVote).toEqual([{ new_values: { status: 'review' } }]);

    const requests = (
      await pool.query(
        `INSERT INTO ${schema}.service_requests(request_number,requester_id,status)
      VALUES ('REQ-TEST-1',$1,'approved'), ('REQ-TEST-2',$1,'pending_approval') RETURNING id,request_number`,
        [actor],
      )
    ).rows;
    const [ready, pending] = requests.map((row) => row.id);
    const bulkRequest = (ids: string[], status: string, reason?: string) =>
      call('POST', '/bulk/requests/status', { ids, status, reason });
    expect((await bulkRequest([ready, pending], 'in_progress')).statusCode).toBe(400);
    expect(
      (await pool.query(`SELECT status FROM ${schema}.service_requests WHERE id=$1`, [ready])).rows[0].status,
    ).toBe('approved');
    expect((await bulkRequest([ready], 'in_progress')).statusCode).toBe(200);
    expect((await bulkRequest([ready], 'completed')).statusCode).toBe(200);
    expect((await bulkRequest([pending], 'cancelled')).statusCode).toBe(400);
    expect((await bulkRequest([pending], 'cancelled', 'No longer required')).statusCode).toBe(200);
    expect(
      (
        await pool.query(
          `SELECT cancellation_reason,cancelled_by FROM ${schema}.service_requests WHERE id=$1`,
          [pending],
        )
      ).rows[0],
    ).toEqual({ cancellation_reason: 'No longer required', cancelled_by: actor });
    expect(
      (
        await pool.query(
          `SELECT count(*)::int AS n FROM ${schema}.request_status_history WHERE request_id=$1`,
          [ready],
        )
      ).rows[0].n,
    ).toBe(2);
  });

  it('returns the assigned problem and protects root cause, history and concurrent terminal states', async () => {
    const record = await create('problems'),
      url = '/problems/' + record.id;
    await redis.set(
      `cache:${tenant}:problems:problem:${record.id}`,
      JSON.stringify({ ...record, status: 'closed' }),
    );
    expect((await call('POST', url + '/assign', { assigneeId: actor })).json()).toMatchObject({
      status: 'assigned',
      assigned_to: actor,
    });
    expect((await call('PUT', url + '/status', { status: 'investigating' })).statusCode).toBe(200);
    expect((await call('PUT', url + '/status', { status: 'root_cause_identified' })).statusCode).toBe(400);
    const documented = (await call('PUT', url, { rootCause: 'Confirmed failure' })).json();
    expect(documented.root_cause_identified_by).toBe(actor);
    expect((await call('PUT', url + '/status', { status: 'root_cause_identified' })).statusCode).toBe(200);
    const racers = await Promise.all([1, 2].map(() => call('PUT', url + '/status', { status: 'resolved' })));
    expect(racers.filter((r) => r.statusCode === 200)).toHaveLength(1);
    expect([400, 409]).toContain(racers.find((r) => r.statusCode !== 200)!.statusCode);
    expect((await call('PUT', url, { rootCause: '' })).statusCode).toBe(400);
    expect((await call('PUT', url + '/status', { status: 'closed' })).statusCode).toBe(200);
    expect((await call('PUT', url + '/status', { status: 'investigating' })).json()).toMatchObject({
      resolved_at: null,
      closed_at: null,
    });
    const history = (await call('GET', url + '/history')).json();
    expect(history.filter((h: { to_status: string }) => h.to_status === 'resolved')).toHaveLength(1);
    expect(history).toContainEqual(
      expect.objectContaining({ from_status: 'new', to_status: 'assigned', changed_by: actor }),
    );
  });
});
