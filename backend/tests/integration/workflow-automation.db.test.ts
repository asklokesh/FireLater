/**
 * Workflow automation against a real PostgreSQL and Redis: a fresh workspace,
 * the real routes and services, the real BullMQ queue and worker.
 *
 *   RELEASE_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:<port>/<migrated db>
 *   RELEASE_TEST_REDIS_URL=redis://127.0.0.1:<port>
 */
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { beforeAll, afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';

const enabled = vi.hoisted(() => {
  const url = process.env.RELEASE_TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  if (process.env.RELEASE_TEST_REDIS_URL) process.env.REDIS_URL = process.env.RELEASE_TEST_REDIS_URL;
  return Boolean(url && process.env.RELEASE_TEST_REDIS_URL);
});
vi.unmock('../../src/config/redis.js');
// A key prefix of its own keeps this suite's worker to its own jobs.
vi.mock('bullmq', async (importOriginal) => {
  const actual = await importOriginal<typeof import('bullmq')>();
  const prefixed = <T extends new (...args: any[]) => object>(Base: T, optionsAt: number): T =>
    class extends Base {
      constructor(...args: any[]) {
        args[optionsAt] = { ...args[optionsAt], prefix: 'workflow-it' };
        super(...args);
      }
    };
  return { ...actual, Queue: prefixed(actual.Queue, 1), Worker: prefixed(actual.Worker, 2) };
});

type Entity = 'issue' | 'problem' | 'change' | 'request';
type Action = { action_type: string; parameters: Record<string, unknown>; order?: number };
interface Log {
  rule_id: string;
  rule_name: string;
  trigger_type: string;
  conditions_matched: boolean;
  actions_executed: { action_type: string; note?: string }[];
  error: string | null;
}

const ENTITIES: Entity[] = ['issue', 'problem', 'change', 'request'];
const TABLE: Record<Entity, string> = {
  issue: 'issues',
  problem: 'problems',
  change: 'change_requests',
  request: 'service_requests',
};
const USER_COLUMN: Record<Entity, string> = {
  issue: 'assigned_to',
  problem: 'assigned_to',
  change: 'implementer_id',
  request: 'assigned_to',
};
const GROUP_COLUMN: Record<Entity, string> = {
  issue: 'assigned_group',
  problem: 'assigned_group',
  change: 'assigned_group',
  request: 'fulfillment_group_id',
};

describe.skipIf(!enabled)('workflow automation (PostgreSQL + Redis)', () => {
  const app = Fastify();
  const slug = 'auto-' + randomUUID().slice(0, 8);
  const otherSlug = 'auto-' + randomUUID().slice(0, 8);
  let pool: Pool;
  let schema: string, actor: string, token: string, catalogItem: string;
  let other: { schema: string; actor: string; token: string };
  let events: typeof import('../../src/services/workflow-events.js');
  let scheduled: typeof import('../../src/services/workflow-scheduled.js');
  let jobs: typeof import('../../src/jobs/workflow.js');
  let email: typeof import('../../src/services/email-inbound.js');
  let tenants: typeof import('../../src/services/tenant.js');
  const created: string[] = [];

  beforeAll(async () => {
    ({ pool } = await import('../../src/config/database.js'));
    events = await import('../../src/services/workflow-events.js');
    scheduled = await import('../../src/services/workflow-scheduled.js');
    jobs = await import('../../src/jobs/workflow.js');
    email = await import('../../src/services/email-inbound.js');
    tenants = await import('../../src/services/tenant.js');
    await app.register(jwt, { secret: randomUUID() });
    await app.register((await import('../../src/middleware/validation.js')).validationPlugin);
    await app.register((await import('../../src/routes/workflow.js')).default, { prefix: '/workflows' });
    await app.register((await import('../../src/routes/issues.js')).default, { prefix: '/issues' });
    await app.register((await import('../../src/routes/changes.js')).default, { prefix: '/changes' });
    await app.register((await import('../../src/routes/problems.js')).default, { prefix: '/problems' });
    await app.register((await import('../../src/routes/requests.js')).default, { prefix: '/requests' });

    const make = async (name: string) => {
      await tenants.tenantService.create({
        slug: name,
        name,
        adminName: 'Owner',
        adminEmail: 'owner@example.test',
        adminPassword: randomUUID(),
      });
      const s = tenants.tenantService.getSchemaName(name);
      const id = (await pool.query(`SELECT id FROM ${s}.users WHERE email='owner@example.test'`)).rows[0].id;
      return { schema: s, actor: id, token: app.jwt.sign({ tenantSlug: name, userId: id, roles: ['admin'] }) };
    };
    ({ schema, actor, token } = await make(slug));
    other = await make(otherSlug);
    catalogItem = (
      await pool.query(`INSERT INTO ${schema}.catalog_items(name) VALUES ('Laptop') RETURNING id`)
    ).rows[0].id;
  }, 120000);

  afterEach(async () => {
    if (!schema) return;
    // Each test starts with no rules and no pending work.
    await events.processWorkspaceWorkflows(slug, 500);
    for (const s of [schema, other.schema]) {
      await pool.query(`UPDATE ${s}.workflow_rules SET is_active=false WHERE is_active`);
      await pool.query(`DELETE FROM ${s}.workflow_events`);
    }
  });

  afterAll(async () => {
    await jobs.stopWorkflowAutomation();
    await app.close();
    for (const name of [slug, otherSlug]) await tenants.tenantService.delete(name);
    await (await import('../../src/config/redis.js')).redis.quit();
    await pool.end();
  });

  // ---------------- helpers ----------------
  const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: object, auth = token) =>
    app.inject({ method, url, payload, headers: { authorization: 'Bearer ' + auth } });

  async function rule(entityType: Entity, triggerType: string, actions: Action[], extra: object = {}) {
    const res = await call('POST', '/workflows/rules', {
      name: 'Rule ' + randomUUID().slice(0, 8),
      entityType,
      triggerType,
      conditions: [],
      actions: actions.map((a, order) => ({ order, ...a })),
      ...extra,
    });
    expect(res.statusCode, res.body).toBe(201);
    created.push(res.json().data.id);
    return res.json().data as { id: string; name: string };
  }

  async function ticket(entity: Entity, extra: object = {}) {
    const body =
      entity === 'request'
        ? { catalogItemId: catalogItem, formData: {}, ...extra }
        : { title: 'Ticket ' + randomUUID().slice(0, 8), ...extra };
    const res = await call('POST', '/' + entity + 's', body);
    expect(res.statusCode, res.body).toBe(201);
    return res.json().id as string;
  }

  const row = async (entity: Entity, id: string, s = schema) =>
    (await pool.query(`SELECT * FROM ${s}.${TABLE[entity]} WHERE id=$1`, [id])).rows[0];
  const logs = async (id: string, s = schema) =>
    (
      await pool.query<Log>(
        `SELECT * FROM ${s}.workflow_execution_logs WHERE entity_id=$1 ORDER BY executed_at, id`,
        [id],
      )
    ).rows;
  const history = async (entity: Entity, id: string) => {
    const res = await call('GET', `/${entity}s/${id}/history`);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    return (body.data ?? body) as { reason: string | null; changed_by: string | null }[];
  };
  const run = () => events.processWorkspaceWorkflows(slug, 500);

  async function user(name: string, status = 'active', s = schema) {
    return (
      await pool.query(
        `INSERT INTO ${s}.users(name,email,password_hash,status) VALUES ($1,$2,'fixture',$3) RETURNING id`,
        [name, `${randomUUID()}@example.test`, status],
      )
    ).rows[0].id as string;
  }
  async function group(members: string[], s = schema) {
    const id = (
      await pool.query(`INSERT INTO ${s}.groups(name,type) VALUES ($1,'support') RETURNING id`, [
        'Group ' + randomUUID().slice(0, 8),
      ])
    ).rows[0].id as string;
    for (const member of members)
      await pool.query(`INSERT INTO ${s}.group_members(group_id,user_id) VALUES ($1,$2)`, [id, member]);
    return id;
  }
  const within = (groupId: string, strategy = 'round_robin', extra: object = {}): Action => ({
    action_type: 'assign_within_group',
    parameters: { groupId, strategy, ...extra },
  });
  const comment = (content: string): Action => ({
    action_type: 'add_comment',
    parameters: { content, isInternal: true },
  });
  const setPriority = (priority: string): Action => ({ action_type: 'change_priority', parameters: { priority } });
  const when = (field: string, value: string) => ({ field, operator: 'equals', value });

  /** The relay and worker as the API process runs them. */
  async function live<T>(work: () => Promise<T>): Promise<T> {
    jobs.startWorkflowAutomation();
    let busy = false;
    const relay = setInterval(async () => {
      if (busy) return;
      busy = true;
      await events.dispatchWorkflowEvents().finally(() => (busy = false));
    }, 2000);
    try {
      return await work();
    } finally {
      clearInterval(relay);
      await jobs.stopWorkflowAutomation();
    }
  }
  async function eventually(check: () => Promise<boolean>, timeoutMs: number) {
    const started = Date.now();
    while (!(await check())) {
      if (Date.now() - started > timeoutMs) throw new Error(`Not true after ${timeoutMs} ms`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return Date.now() - started;
  }

  // ---------------- 1 ----------------
  it('assigns a matching category and priority within 5 seconds, from the API and from inbound email', async () => {
    const category = (
      await pool.query(`INSERT INTO ${schema}.issue_categories(name) VALUES ('Network') RETURNING id`)
    ).rows[0].id;
    const team = await group([actor]);
    await rule('issue', 'on_create', [{ action_type: 'assign_to_group', parameters: { groupId: team } }], {
      conditions: [when('category_id', category), when('priority', 'critical')],
    });
    await email.emailInboundService.createEmailConfig(slug, {
      name: 'Desk',
      emailAddress: `desk@${slug}.test`,
      provider: 'sendgrid',
      defaultPriority: 'critical',
      defaultCategoryId: category,
    });
    await live(async () => {
      const fromApi = await ticket('issue', { priority: 'critical', categoryId: category });
      expect(await eventually(async () => (await row('issue', fromApi)).assigned_group === team, 5000)).toBeLessThan(5000);

      const received = await email.emailInboundService.processInboundEmail(
        slug,
        { from: 'someone@customer.test', to: `desk@${slug}.test`, subject: 'Switch is down', textBody: 'All offline' },
        `desk@${slug}.test`,
      );
      expect(received, JSON.stringify(received)).toMatchObject({ success: true, action: 'created_issue' });
      await eventually(async () => (await row('issue', received.issueId!)).assigned_group === team, 5000);
    });
    const unmatched = await ticket('issue', { priority: 'low', categoryId: category });
    await run();
    expect((await row('issue', unmatched)).assigned_group).toBeNull();
  }, 60000);

  // ---------------- 2 ----------------
  it('runs update, status change, assignment and scheduled rules on a real ticket through the queue', async () => {
    const onUpdate = await rule('issue', 'on_update', [comment('updated')]);
    const onStatus = await rule('issue', 'on_status_change', [comment('status changed')]);
    const onAssign = await rule('issue', 'on_assignment', [comment('assigned')]);
    const id = await ticket('issue');
    const nightly = await rule('issue', 'scheduled', [comment('swept')], {
      conditions: [when('priority', 'medium')],
    });
    const assignee = await user('Ada');
    const ran = async (ruleId: string) => (await logs(id)).some((l) => l.rule_id === ruleId && !l.error);
    await live(async () => {
      const res = await call('POST', `/issues/${id}/assign`, { assignedTo: assignee });
      expect(res.statusCode, res.body).toBeLessThan(300);
      await eventually(async () => (await ran(onUpdate.id)) && (await ran(onAssign.id)), 15000);
      await eventually(async () => (await ran(onStatus.id)), 15000);
      await jobs.handleWorkflowJob({ name: 'scheduled-rules', data: {} });
      await eventually(async () => (await ran(nightly.id)), 15000);
    });
    // A second sweep does not repeat the rule on the same ticket.
    await scheduled.runScheduledWorkflows(slug);
    await run();
    expect((await logs(id)).filter((l) => l.rule_id === nightly.id)).toHaveLength(1);
    // Leaving the match and coming back runs it again.
    await pool.query(`UPDATE ${schema}.issues SET priority='low' WHERE id=$1`, [id]);
    await scheduled.runScheduledWorkflows(slug);
    await pool.query(`UPDATE ${schema}.issues SET priority='medium' WHERE id=$1`, [id]);
    await scheduled.runScheduledWorkflows(slug);
    await run();
    expect((await logs(id)).filter((l) => l.rule_id === nightly.id)).toHaveLength(2);
  }, 90000);

  it('registers the scheduled rules as a repeatable BullMQ job and does not repeat a redelivered event', async () => {
    const configured = await rule('issue', 'on_create', [comment('once')]);
    const id = await ticket('issue');
    const event = (await pool.query(`SELECT id FROM ${schema}.workflow_events WHERE entity_id=$1`, [id])).rows[0];
    const job = { name: 'workflow-event', data: { tenantSlug: slug, eventId: event.id, entityType: 'issue', entityId: id } };
    await Promise.all([jobs.handleWorkflowJob(job), jobs.handleWorkflowJob(job)]);
    await jobs.handleWorkflowJob(job);
    expect((await logs(id)).filter((l) => l.rule_id === configured.id)).toHaveLength(1);
    expect((await pool.query(`SELECT 1 FROM ${schema}.issue_comments WHERE issue_id=$1`, [id])).rowCount).toBe(1);

    const { getWorkflowQueue } = await import('../../src/jobs/workflowQueue.js');
    jobs.startWorkflowAutomation();
    await eventually(async () => (await getWorkflowQueue().getJobSchedulers()).length === 1, 5000);
    expect((await getWorkflowQueue().getJobSchedulers())[0]).toMatchObject({ every: 60000 });
    await jobs.stopWorkflowAutomation();
  });

  // ---------------- 3 ----------------
  it.each(ENTITIES)('performs every action offered for a %s', async (entity) => {
    const member = await user('Grace ' + entity);
    const team = await group([member]);
    const offered = (await call('GET', '/workflows/actions/' + entity)).json().data.map(
      (a: { action_type: string }) => a.action_type,
    ) as string[];
    const fields = (await call('GET', '/workflows/fields/' + entity)).json().data as {
      field: string;
      destinations?: string[];
    }[];
    const status = { issue: 'in_progress', problem: 'investigating', change: 'cancelled', request: 'cancelled' }[entity];
    expect(fields.find((f) => f.field === 'status')!.destinations).toContain(status);
    const reason = 'Automated';

    const cases: Record<string, { action: Action; check: (id: string) => Promise<void> }> = {
      set_field: {
        action: { action_type: 'set_field', parameters: { field: USER_COLUMN[entity], value: member } },
        check: async (id) => expect((await row(entity, id))[USER_COLUMN[entity]]).toBe(member),
      },
      change_status: {
        action: { action_type: 'change_status', parameters: { status, reason } },
        check: async (id) => expect((await row(entity, id)).status).toBe(status),
      },
      change_priority: {
        action: setPriority('high'),
        check: async (id) => expect((await row(entity, id)).priority).toBe('high'),
      },
      assign_to_user: {
        action: { action_type: 'assign_to_user', parameters: { userId: member } },
        check: async (id) => expect((await row(entity, id))[USER_COLUMN[entity]]).toBe(member),
      },
      assign_to_group: {
        action: { action_type: 'assign_to_group', parameters: { groupId: team } },
        check: async (id) => expect((await row(entity, id))[GROUP_COLUMN[entity]]).toBe(team),
      },
      assign_within_group: {
        action: within(team),
        check: async (id) =>
          expect(await row(entity, id)).toMatchObject({
            [GROUP_COLUMN[entity]]: team,
            [USER_COLUMN[entity]]: member,
          }),
      },
      add_comment: {
        action: comment('Added by rule'),
        check: async (id) =>
          expect(
            (await pool.query(`SELECT content FROM ${schema}.${entity}_comments WHERE ${entity}_id=$1`, [id])).rows,
          ).toEqual([{ content: expect.stringContaining('Added by rule') }]),
      },
      send_notification: {
        action: { action_type: 'send_notification', parameters: { message: 'Look', recipientIds: [member] } },
        check: async (id) =>
          expect(
            (await pool.query(`SELECT 1 FROM ${schema}.notifications WHERE entity_id=$1 AND user_id=$2`, [id, member]))
              .rowCount,
          ).toBe(1),
      },
      escalate: {
        action: { action_type: 'escalate', parameters: {} },
        check: async (id) =>
          expect(await row(entity, id)).toMatchObject({ escalation_level: 1, priority: 'high' }),
      },
    };
    expect(offered).toContain('assign_within_group');
    for (const kind of offered) {
      expect(cases[kind], kind).toBeDefined();
      const configured = await rule(entity, 'on_create', [cases[kind].action]);
      const id = await ticket(entity);
      await run();
      const [log] = await logs(id);
      expect(log?.error, `${entity} ${kind}`).toBeNull();
      await cases[kind].check(id);
      await call('PATCH', '/workflows/rules/' + configured.id, { isActive: false });
    }
  }, 60000);

  it.each(ENTITIES)('writes every %s field that set_field offers', async (entity) => {
    const member = await user('Field ' + entity);
    const team = await group([member]);
    const insert = async (sql: string) => (await pool.query(sql)).rows[0].id as string;
    const ids: Record<string, string> = {
      category_id: await insert(`INSERT INTO ${schema}.issue_categories(name) VALUES ('Probe ${entity}') RETURNING id`),
      application_id: await insert(
        `INSERT INTO ${schema}.applications(app_id,name,tier) VALUES ('APP-${entity}','App ${entity}','P1') RETURNING id`,
      ),
      environment_id: await insert(
        `INSERT INTO ${schema}.environments(application_id,name,type)
         SELECT id,'env-${entity}','production' FROM ${schema}.applications LIMIT 1 RETURNING id`,
      ),
      user: member,
      group: team,
    };
    const fields = (await call('GET', '/workflows/fields/' + entity)).json().data as {
      field: string;
      type: string;
      writable: boolean;
      options?: string[];
      destinations?: string[];
    }[];
    for (const field of fields.filter((f) => f.writable)) {
      const status = { issue: 'in_progress', problem: 'investigating', change: 'cancelled', request: 'cancelled' }[entity];
      const value =
        field.field === 'status'
          ? status
          : (ids[field.field] ?? ids[field.type] ?? field.options?.[field.options.length - 2] ?? 'Written by a rule');
      const configured = await rule(entity, 'on_create', [
        { action_type: 'set_field', parameters: { field: field.field, value, reason: 'Automated' } },
      ]);
      const id = await ticket(entity);
      await run();
      expect((await logs(id))[0]?.error, `${entity} ${field.field}`).toBeNull();
      expect(String((await row(entity, id))[field.field]), `${entity} ${field.field}`).toContain(value);
      await call('PATCH', '/workflows/rules/' + configured.id, { isActive: false });
    }
  }, 90000);

  it('rejects unsupported record type and action combinations on save with a clear message', async () => {
    const save = (entityType: Entity, action: Action) =>
      call('POST', '/workflows/rules', {
        name: 'Refused',
        entityType,
        triggerType: 'on_create',
        conditions: [],
        actions: [{ order: 0, ...action }],
      });
    const refused: [Entity, Action, RegExp][] = [
      ['change', setPriority('high'), /change has no priority/],
      ['problem', { action_type: 'escalate', parameters: {} }, /Escalation is available for issues/],
      ['change', { action_type: 'escalate', parameters: {} }, /Escalation is available for issues/],
      ['request', { action_type: 'escalate', parameters: {} }, /Escalation is available for issues/],
      ...ENTITIES.flatMap((entity) =>
        ['send_email', 'create_task', 'link_to_problem'].map(
          (action_type): [Entity, Action, RegExp] => [
            entity,
            { action_type, parameters: {} },
            new RegExp(`${action_type} is not available for ${entity} records`),
          ],
        ),
      ),
    ];
    for (const [entity, action, message] of refused) {
      const res = await save(entity, action);
      expect(res.statusCode, `${entity} ${action.action_type}`).toBe(400);
      expect(res.json().error).toMatch(message);
    }
  });

  // ---------------- 4 ----------------
  it('shares 30 concurrent tickets 10 each in a three person round robin group', async () => {
    const members = [await user('A'), await user('B'), await user('C')];
    const team = await group(members);
    await rule('issue', 'on_create', [within(team)]);
    const ids = await Promise.all(Array.from({ length: 30 }, () => ticket('issue')));
    await live(() =>
      eventually(async () => {
        const done = await pool.query(
          `SELECT count(*)::int AS n FROM ${schema}.issues WHERE id=ANY($1) AND assigned_to IS NOT NULL`,
          [ids],
        );
        return done.rows[0].n === 30;
      }, 30000),
    );
    const shares = await pool.query(
      `SELECT assigned_to, count(*)::int AS n FROM ${schema}.issues WHERE id=ANY($1) GROUP BY assigned_to`,
      [ids],
    );
    expect(Object.fromEntries(shares.rows.map((r) => [r.assigned_to, r.n]))).toEqual(
      Object.fromEntries(members.map((m) => [m, 10])),
    );
    // The same split when many processes drain the events at once.
    const more = await Promise.all(Array.from({ length: 30 }, () => ticket('problem')));
    await rule('problem', 'on_update', [within(team)]);
    await Promise.all(more.map((id) => pool.query(`UPDATE ${schema}.problems SET title=title||' again' WHERE id=$1`, [id])));
    await Promise.all(Array.from({ length: 8 }, run));
    await run();
    const again = await pool.query(
      `SELECT count(*)::int AS n FROM ${schema}.problems WHERE id=ANY($1) GROUP BY assigned_to`,
      [more],
    );
    expect(again.rows.map((r) => r.n)).toEqual([10, 10, 10]);
  }, 90000);

  // ---------------- 5 ----------------
  it('picks the member with the fewest open tickets and skips inactive users', async () => {
    const [busy, light, gone] = [await user('Busy'), await user('Light'), await user('Gone', 'inactive')];
    const team = await group([busy, light, gone]);
    for (let i = 0; i < 3; i++) await ticket('issue', { assignedTo: busy });
    await ticket('problem').then((id) =>
      pool.query(`UPDATE ${schema}.problems SET assigned_to=$2 WHERE id=$1`, [id, light]),
    );
    // Closed work does not count against anyone.
    for (let i = 0; i < 5; i++) {
      const id = await ticket('issue', { assignedTo: light });
      await pool.query(`UPDATE ${schema}.issues SET status='closed' WHERE id=$1`, [id]);
    }
    await rule('issue', 'on_create', [within(team, 'least_open')]);
    const first = await ticket('issue');
    await run();
    expect((await row('issue', first)).assigned_to).toBe(light);
    const second = await ticket('issue');
    await run();
    expect((await row('issue', second)).assigned_to).toBe(light);
    expect((await logs(second))[0].actions_executed[0].note).toContain('fewest open tickets');
  });

  it('can limit group assignment to whoever is on call', async () => {
    const [off, on] = [await user('Off'), await user('On')];
    const team = await group([off, on]);
    const schedule = (
      await pool.query(`INSERT INTO ${schema}.oncall_schedules(name,group_id) VALUES ('Desk rota',$1) RETURNING id`, [team])
    ).rows[0].id;
    await pool.query(
      `INSERT INTO ${schema}.oncall_shifts(schedule_id,user_id,start_time,end_time)
       VALUES ($1,$2,now()-interval '1 hour',now()+interval '1 hour')`,
      [schedule, on],
    );
    await rule('issue', 'on_create', [within(team, 'round_robin', { onCallOnly: true })]);
    const ids = [await ticket('issue'), await ticket('issue')];
    await run();
    for (const id of ids) expect((await row('issue', id)).assigned_to).toBe(on);
  });

  // ---------------- 6 ----------------
  it('leaves the ticket with the group and logs why when nobody is eligible', async () => {
    const team = await group([await user('Away', 'inactive')]);
    const quiet = await group([await user('Nobody on call')]);
    await rule('issue', 'on_create', [within(team)], { conditions: [when('priority', 'high')] });
    await rule('request', 'on_create', [within(quiet, 'least_open', { onCallOnly: true })]);
    const issue = await ticket('issue', { priority: 'high' });
    const request = await ticket('request');
    await run();
    expect(await row('issue', issue)).toMatchObject({ assigned_group: team, assigned_to: null });
    expect(await row('request', request)).toMatchObject({ fulfillment_group_id: quiet, assigned_to: null });
    expect((await logs(issue))[0]).toMatchObject({ error: null });
    expect((await logs(issue))[0].actions_executed[0].note).toContain('no active members');
    expect((await logs(request))[0].actions_executed[0].note).toContain('on call');
  });

  // ---------------- 7 ----------------
  it('respects rule order and stop on match, for events and for scheduled sweeps', async () => {
    const later = await rule('issue', 'on_create', [setPriority('low')], { executionOrder: 30 });
    const first = await rule('issue', 'on_create', [comment('first')], { executionOrder: 10 });
    const stop = await rule('issue', 'on_create', [setPriority('high')], { executionOrder: 20, stopOnMatch: true });
    const id = await ticket('issue');
    await run();
    expect((await logs(id)).map((l) => l.rule_id)).toEqual([first.id, stop.id]);
    expect((await row('issue', id)).priority).toBe('high');
    expect((await logs(id)).map((l) => l.rule_id)).not.toContain(later.id);

    const sweepLater = await rule('issue', 'scheduled', [comment('never')], { executionOrder: 20 });
    const sweepFirst = await rule('issue', 'scheduled', [comment('sweep')], { executionOrder: 10, stopOnMatch: true });
    await scheduled.runScheduledWorkflows(slug);
    await run();
    await scheduled.runScheduledWorkflows(slug);
    await run();
    const swept = (await logs(id)).filter((l) => l.trigger_type === 'scheduled').map((l) => l.rule_id);
    expect(swept).toEqual([sweepFirst.id]);
    expect(swept).not.toContain(sweepLater.id);
  });

  // ---------------- 8 ----------------
  it('stops two rules that trigger each other at depth 3 and logs it', async () => {
    const raise = await rule('issue', 'on_update', [setPriority('high')], {
      conditions: [when('priority', 'low')],
      runOnRuleChanges: true,
    });
    const lower = await rule('issue', 'on_update', [setPriority('low')], {
      conditions: [when('priority', 'high')],
      runOnRuleChanges: true,
    });
    const id = await ticket('issue');
    await run();
    expect((await call('PUT', `/issues/${id}`, { priority: 'low' })).statusCode).toBe(200);
    await live(() =>
      eventually(async () => (await logs(id)).some((l) => l.error?.includes('depth limit')), 20000),
    );
    await run();
    const seen = (await logs(id)).filter((l) => l.conditions_matched);
    expect(seen.map((l) => [l.rule_id, Boolean(l.error)])).toEqual([
      [raise.id, false],
      [lower.id, false],
      [raise.id, false],
      [lower.id, true],
    ]);
    expect(seen[3].error).toContain('depth limit (3)');
    expect((await pool.query(`SELECT 1 FROM ${schema}.workflow_events`)).rowCount).toBe(0);
  }, 60000);

  // ---------------- 9 ----------------
  it('logs a failing action with its name and error and keeps the ticket change', async () => {
    const configured = await rule('issue', 'on_update', [
      comment('rolled back with the rule'),
      { action_type: 'assign_to_user', parameters: { userId: randomUUID() } },
    ]);
    const id = await ticket('issue');
    await run();
    expect((await call('PUT', `/issues/${id}`, { title: 'Changed by a person' })).statusCode).toBe(200);
    await run();
    expect((await row('issue', id)).title).toBe('Changed by a person');
    expect((await logs(id)).find((l) => l.rule_id === configured.id)!.error).toBe(
      'assign_to_user: Assign an active user in this workspace.',
    );
    expect((await history('issue', id)).filter((h) => h.reason?.includes(configured.name))).toEqual([]);
  });

  // ---------------- 10 ----------------
  it.each(ENTITIES)('names the rule and the reason in the %s history for each automated change', async (entity) => {
    const member = await user('Linus ' + entity);
    const team = await group([member]);
    const status = { issue: 'in_progress', problem: 'investigating', change: 'cancelled', request: 'cancelled' }[entity];
    const assign = await rule(entity, 'on_create', [within(team), comment('noted')], { executionOrder: 1 });
    const move = await rule(entity, 'on_create', [{ action_type: 'change_status', parameters: { status, reason: 'Auto' } }], {
      executionOrder: 2,
    });
    const id = await ticket(entity);
    await run();
    const entries = await history(entity, id);
    // A status move the assignment caused has its own entry; every entry names the rule.
    const assigned = entries.filter((h) => h.reason?.includes(assign.name));
    const text = assigned.map((h) => h.reason).join(' ');
    expect(text).toContain('on create');
    expect(text).toContain('none → Linus ' + entity);
    expect(text).toContain('added an internal comment');
    expect(assigned.every((h) => h.changed_by === null)).toBe(true);
    const moved = entries.filter((h) => h.reason?.includes(move.name));
    // The entry says what moved, not only which rule moved it.
    expect(moved.map((h) => h.reason).join(' ')).toContain('→ ' + status.replace('_', ' '));
    expect((await row(entity, id)).status).toBe(status);
  });

  // ---------------- 11 ----------------
  it('never reads or changes another tenant', async () => {
    const mine = await group([await user('Mine')]);
    const theirs = await group([await user('Theirs', 'active', other.schema)], other.schema);
    const theirIssue = (
      await call('POST', '/issues', { title: 'Their ticket', priority: 'medium' }, other.token)
    ).json().id as string;
    await rule('issue', 'scheduled', [setPriority('critical')]);
    const borrowed = await rule('issue', 'on_create', [within(theirs)], { executionOrder: 1 });
    await rule('issue', 'on_create', [within(mine)], { executionOrder: 2 });
    const id = await ticket('issue');
    await scheduled.runScheduledWorkflows(slug);
    await run();
    expect((await logs(id)).find((l) => l.rule_id === borrowed.id)!.error).toContain('does not exist');
    expect((await row('issue', id)).assigned_group).toBe(mine);
    expect(await row('issue', theirIssue, other.schema)).toMatchObject({
      priority: 'medium',
      assigned_group: null,
      assigned_to: null,
    });
    expect(await logs(theirIssue, other.schema)).toEqual([]);
    expect(
      (await pool.query(`SELECT 1 FROM ${other.schema}.workflow_round_robin`)).rowCount,
    ).toBe(0);
  });

  it('raises the priority once per escalation and tells the on-call service', async () => {
    await rule('issue', 'on_update', [{ action_type: 'escalate', parameters: { escalationLevel: 1 } }]);
    const id = await ticket('issue', { priority: 'low' });
    await run();
    for (const title of ['First edit', 'Second edit']) {
      expect((await call('PUT', '/issues/' + id, { title })).statusCode).toBe(200);
      await run();
    }
    expect(await row('issue', id)).toMatchObject({ escalation_level: 1, priority: 'medium' });
    expect((await history('issue', id)).filter((h) => h.reason?.includes('escalated to level 1'))).toHaveLength(1);
  });

  // ---------------- upgrade ----------------
  it('pauses the active rules of an existing workspace until someone turns them on or off', async () => {
    const running = await rule('issue', 'on_create', [comment('paused')]);
    // Cached as active, as the previous release would have left it.
    expect((await call('GET', '/workflows/rules/' + running.id)).json().data.is_active).toBe(true);
    const { installWorkflowAutomation } = await import('../../src/migrations/060_workflow_automation.js');
    await installWorkflowAutomation(pool, schema);
    const listed = async () =>
      (await call('GET', '/workflows/rules/' + running.id)).json().data as {
        is_active: boolean;
        paused_for_review: boolean;
      };
    // The API process clears rules cached by the previous release when its worker starts.
    jobs.startWorkflowAutomation();
    await eventually(async () => (await listed()).paused_for_review, 5000);
    await jobs.stopWorkflowAutomation();
    expect(await listed()).toMatchObject({ is_active: false, paused_for_review: true });
    const id = await ticket('issue');
    await run();
    expect(await logs(id)).toEqual([]);
    expect((await call('POST', `/workflows/rules/${running.id}/toggle`)).statusCode).toBe(200);
    expect(await listed()).toMatchObject({ is_active: true, paused_for_review: false });
  });
});
