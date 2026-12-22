import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';

const enabled = vi.hoisted(() => {
  const url = process.env.RELEASE_TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  if (process.env.RELEASE_TEST_REDIS_URL) process.env.REDIS_URL = process.env.RELEASE_TEST_REDIS_URL;
  return Boolean(url && process.env.RELEASE_TEST_REDIS_URL);
});
vi.unmock('../../src/config/redis.js');

describe.skipIf(!enabled)('workspace workflow triggers on PostgreSQL', () => {
  const app = Fastify(),
    slug = 'rules-' + randomUUID().slice(0, 8);
  let token: string, actor: string, schema: string, pool: Pool, item: string;
  let processWork: typeof import('../../src/services/workflow-events.js').processWorkspaceWorkflows;
  beforeAll(async () => {
    ({ pool } = await import('../../src/config/database.js'));
    ({ processWorkspaceWorkflows: processWork } = await import('../../src/services/workflow-events.js'));
    const { tenantService } = await import('../../src/services/tenant.js');
    await app.register(jwt, { secret: randomUUID() });
    await app.register((await import('../../src/middleware/validation.js')).validationPlugin);
    await app.register((await import('../../src/routes/workflow.js')).default, { prefix: '/workflows' });
    await app.register((await import('../../src/routes/issues.js')).default, { prefix: '/issues' });
    await app.register((await import('../../src/routes/changes.js')).default, { prefix: '/changes' });
    await app.register((await import('../../src/routes/problems.js')).default, { prefix: '/problems' });
    await app.register((await import('../../src/routes/requests.js')).default, { prefix: '/requests' });
    await app.register((await import('../../src/routes/bulk.js')).default, { prefix: '/bulk' });
    const ws = await tenantService.create({
      slug,
      name: slug,
      adminName: 'Owner',
      adminEmail: 'owner@example.test',
      adminPassword: randomUUID(),
    });
    schema = tenantService.getSchemaName(slug);
    actor = (await pool.query(`SELECT id FROM ${schema}.users WHERE email='owner@example.test'`)).rows[0].id;
    item = (
      await pool.query(`INSERT INTO ${schema}.catalog_items(name) VALUES ('Workflow fixture') RETURNING id`)
    ).rows[0].id;
    token = app.jwt.sign({ tenantSlug: slug, tenantId: ws.id, userId: actor, roles: ['admin'] });
  });
  afterAll(async () => {
    await app.close();
    await (await import('../../src/jobs/bulkQueue.js')).closeBulkQueue();
    if (schema) await (await import('../../src/services/tenant.js')).tenantService.delete(slug);
    await (await import('../../src/config/redis.js')).redis.quit();
    await pool?.end();
  });
  const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: Record<string, unknown>) =>
    app.inject({ method, url, headers: { authorization: 'Bearer ' + token }, payload });
  type Action = { action_type: string; parameters: Record<string, unknown>; order: number };
  const comment = (content: string): Action => ({
    action_type: 'add_comment',
    parameters: { content, isInternal: true },
    order: 0,
  });
  async function rule(
    entityType: string,
    triggerType: string,
    actions: Action[],
    options: Record<string, unknown> = {},
  ) {
    const res = await call('POST', '/workflows/rules', {
      name: randomUUID(),
      entityType,
      triggerType,
      actions,
      conditions: [],
      ...options,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().data;
  }
  async function logs(id: string) {
    const res = await call('GET', '/workflows/logs?entityId=' + id);
    expect(res.statusCode, res.body).toBe(200);
    return res.json().data as {
      rule_id: string;
      error: string | null;
      conditions_matched: boolean;
      actions_executed: unknown[];
    }[];
  }
  async function disable(id: string) {
    expect((await call('PATCH', '/workflows/rules/' + id, { isActive: false })).statusCode).toBe(200);
  }

  it.each(['issue', 'problem', 'change', 'request'])(
    'starts an authorized %s create rule from its native API and logs once across concurrent workers',
    async (entity) => {
      const marker = 'workflow ' + randomUUID();
      const configured = await rule(entity, 'on_create', [comment(marker)]);
      const res = await call(
        'POST',
        '/' + entity + 's',
        entity === 'request' ? { catalogItemId: item, formData: {} } : { title: 'Created through HTTP' },
      );
      expect(res.statusCode, res.body).toBe(201);
      const id = res.json().id;
      await Promise.all([processWork(slug), processWork(slug)]);
      expect(await processWork(slug)).toBe(0);
      const found = await pool.query(
        `SELECT content,user_id,is_internal FROM ${schema}.${entity}_comments WHERE ${entity}_id=$1`,
        [id],
      );
      expect(found.rows).toEqual([
        { content: expect.stringContaining(marker), user_id: actor, is_internal: true },
      ]);
      expect(await logs(id)).toContainEqual(
        expect.objectContaining({ rule_id: configured.id, error: null, conditions_matched: true }),
      );
      expect((await logs(id)).filter((r) => r.rule_id === configured.id)).toHaveLength(1);
      await disable(configured.id);
    },
  );

  it('preserves conditions, source changes, bulk triggers, rule order and suppresses recursive writes', async () => {
    const first = await rule(
      'issue',
      'on_create',
      [
        { action_type: 'change_priority', parameters: { priority: 'high' }, order: 0 },
        { action_type: 'assign_to_user', parameters: { userId: actor }, order: 1 },
        {
          action_type: 'send_notification',
          parameters: { recipientIds: [actor], message: 'In-app workflow' },
          order: 2,
        },
      ],
      {
        conditions: [{ field: 'title', operator: 'contains', value: 'Matching' }],
        executionOrder: 10,
        stopOnMatch: true,
      },
    );
    const later = await rule('issue', 'on_create', [comment('Second rule should stop')], {
      executionOrder: 20,
    });
    const update = await rule('issue', 'on_update', [
      { action_type: 'set_field', parameters: { field: 'description', value: 'Record changed' }, order: 1 },
    ]);
    const status = await rule('issue', 'on_status_change', [comment('Status changed')]);
    const assign = await rule('issue', 'on_assignment', [comment('Assignment changed')]);
    const record = (await call('POST', '/issues', { title: 'Matching issue' })).json();
    await processWork(slug);
    expect((await call('GET', '/issues/' + record.id)).json()).toMatchObject({
      priority: 'high',
      status: 'assigned',
      assigned_to: actor,
    });
    expect((await logs(record.id)).map((r) => r.rule_id)).toEqual([first.id]);
    expect(
      (
        await pool.query(
          `SELECT user_id,status FROM ${schema}.notifications WHERE event_type='workflow.notification' AND entity_id=$1`,
          [record.id],
        )
      ).rows,
    ).toEqual([{ user_id: actor, status: 'sent' }]);
    expect(
      (await call('POST', '/bulk/issues/status', { ids: [record.id], status: 'in_progress' })).statusCode,
    ).toBe(200);
    expect(
      (await call('POST', '/bulk/issues/assign', { ids: [record.id], assignedTo: null })).statusCode,
    ).toBe(200);
    expect(await processWork(slug)).toBe(4);
    const rows = await logs(record.id);
    expect(rows.map((r) => r.rule_id).sort()).toEqual(
      [first.id, update.id, status.id, update.id, assign.id].sort(),
    );
    expect((await call('GET', '/issues/' + record.id)).json().description).toContain('Record changed');
    const miss = (await call('POST', '/issues', { title: 'Another issue' })).json();
    await processWork(slug);
    expect(await logs(miss.id)).toContainEqual(
      expect.objectContaining({ rule_id: first.id, conditions_matched: false }),
    );
    for (const r of [first, later, update, status, assign]) await disable(r.id);
  });

  it('revokes stale definitions and records a failed multi-action rule with no partial effects', async () => {
    const def = await rule('issue', 'on_create', [
      comment('Do not keep this'),
      { action_type: 'assign_to_user', parameters: { userId: randomUUID() }, order: 1 },
    ]);
    const rec = (await call('POST', '/issues', { title: 'Atomic effects' })).json();
    await processWork(slug);
    expect((await logs(rec.id))[0]).toMatchObject({
      rule_id: def.id,
      error: expect.any(String),
      actions_executed: [],
    });
    expect(
      (await pool.query(`SELECT 1 FROM ${schema}.issue_comments WHERE issue_id=$1`, [rec.id])).rowCount,
    ).toBe(0);
    const changed = (await call('POST', '/issues', { title: 'Stale configuration' })).json();
    await disable(def.id);
    await processWork(slug);
    expect(await logs(changed.id)).toEqual([]);
    const denied = await rule('issue', 'on_create', [comment('Unauthorized')]);
    const held = (await call('POST', '/issues', { title: 'Revoked editor' })).json();
    await pool.query(`UPDATE ${schema}.users SET status='inactive' WHERE id=$1`, [actor]);
    try {
      await processWork(slug);
      expect((await logs(held.id))[0]).toMatchObject({
        rule_id: denied.id,
        error: expect.stringContaining('workflow access'),
      });
    } finally {
      await pool.query(`UPDATE ${schema}.users SET status='active' WHERE id=$1`, [actor]);
    }
    await disable(denied.id);
  });
  it('limits editing, discovery and execution to the current rights of a delegated workflow editor', async () => {
    const user = (
      await pool.query(
        `INSERT INTO ${schema}.users(name,email,password_hash) VALUES ('Rule editor','rule-editor@example.test','fixture') RETURNING id`,
      )
    ).rows[0].id;
    const role = (
      await pool.query(
        `INSERT INTO ${schema}.roles(name,display_name) VALUES ('automation_editor','Automation editor') RETURNING id`,
      )
    ).rows[0].id;
    await pool.query(
      `INSERT INTO ${schema}.role_permissions(role_id,permission_id) SELECT $1,id FROM ${schema}.permissions
      WHERE (resource='workflows' AND action IN ('read','write')) OR (resource='issues' AND action IN ('read','assign'))`,
      [role],
    );
    await pool.query(`INSERT INTO ${schema}.user_roles(user_id,role_id) VALUES ($1,$2)`, [user, role]);
    const editor = app.jwt.sign({ tenantSlug: slug, userId: user, roles: ['automation_editor'] });
    const delegated = (method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) =>
      app.inject({ method, url, payload, headers: { authorization: 'Bearer ' + editor } });
    const kinds = (await delegated('GET', '/workflows/actions/issue'))
      .json()
      .data.map((a: { action_type: string }) => a.action_type);
    expect(kinds).toContain('assign_to_user');
    expect(kinds).not.toContain('change_priority');
    const create = (action: Action) =>
      delegated('POST', '/workflows/rules', {
        name: 'Delegated rule',
        entityType: 'issue',
        triggerType: 'on_create',
        conditions: [],
        actions: [action],
      });
    expect((await create(comment('Unauthorized edit'))).statusCode).toBe(403);
    const saved = await create({ action_type: 'assign_to_user', parameters: { userId: user }, order: 0 });
    expect(saved.statusCode, saved.body).toBe(201);
    const record = (await call('POST', '/issues', { title: 'Permission changed after capture' })).json();
    await pool.query(
      `DELETE FROM ${schema}.role_permissions WHERE role_id=$1 AND permission_id IN
      (SELECT id FROM ${schema}.permissions WHERE resource='issues' AND action='assign')`,
      [role],
    );
    await processWork(slug);
    expect((await logs(record.id))[0].error).toContain('lacks a permission');
    expect((await call('GET', '/issues/' + record.id)).json().assigned_to).toBeNull();
    await disable(saved.json().data.id);
  });

  it('upgrades a populated pre-event workspace without replaying historical records', async () => {
    // Downgrade only the new objects in this suite's private workspace to their version 055 state.
    for (const table of ['issues', 'problems', 'change_requests', 'service_requests']) {
      await pool.query(`DROP TRIGGER capture_workflow ON ${schema}.${table}`);
    }
    await pool.query(`DROP TABLE ${schema}.workflow_events`);
    await pool.query(`ALTER TABLE ${schema}.workflow_execution_logs DROP COLUMN workflow_event_id`);
    const old = (await call('POST', '/issues', { title: 'Existing incident' })).json();
    const configured = await rule('issue', 'on_update', [comment('After upgrade')]);
    await (await import('../../src/migrations/056_workflow_events.js')).installWorkflowEvents(pool, schema);
    expect(await processWork(slug)).toBe(0);
    expect(
      (
        await call('PUT', '/issues/' + old.id, {
          title: 'Edited after upgrade',
          expectedVersion: old.version,
        })
      ).statusCode,
    ).toBe(200);
    expect(await processWork(slug)).toBe(1);
    expect(await logs(old.id)).toContainEqual(
      expect.objectContaining({ rule_id: configured.id, error: null }),
    );
    await disable(configured.id);
  });
});
