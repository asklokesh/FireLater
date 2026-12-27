import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import pg from 'pg';

/**
 * Trigger, escalate and acknowledge against a real PostgreSQL and Redis: real
 * migrations, tenant schemas, BullMQ worker and HTTP routes. CI sets both
 * variables. With neither set, the test starts its own throwaway servers if
 * initdb, pg_ctl and redis-server are on PATH, and is skipped otherwise. When
 * pointing it at servers, use throwaway ones; it creates (and drops) its own
 * database and writes to the Redis it is given.
 *
 *   ONCALL_IT_DATABASE_URL=postgres://postgres@127.0.0.1:<port>/postgres
 *   ONCALL_IT_REDIS_URL=redis://127.0.0.1:<port>
 */
const env = await vi.hoisted(async () => {
  let adminUrl = process.env.ONCALL_IT_DATABASE_URL;
  let redisUrl = process.env.ONCALL_IT_REDIS_URL;
  const servers = adminUrl || redisUrl
    ? null
    : await (await import('./throwaway-servers.js')).startThrowawayServers();
  if (servers) ({ adminUrl, redisUrl } = servers);
  const database = `oncall_it_${process.pid}_${Date.now()}`;
  if (adminUrl && redisUrl) {
    const url = new URL(adminUrl);
    url.pathname = `/${database}`;
    process.env.DATABASE_URL = url.toString();
    process.env.REDIS_URL = redisUrl;
    process.env.SENDGRID_API_KEY = 'SG.integration-test';
    process.env.EMAIL_FROM = 'pager@example.test';
    process.env.LOG_LEVEL = 'fatal';
  }
  return { adminUrl, redisUrl, database, enabled: Boolean(adminUrl && redisUrl), stop: servers?.stop };
});
// Runs after the suite has closed its connections.
afterAll(() => env.stop?.());

// tests/setup.ts replaces Redis with an in-memory fake; this suite needs the real one.
vi.unmock('../../src/config/redis.js');
const publicWebhook = vi.hoisted(() => vi.fn());
vi.mock('../../src/utils/public-webhook.js', () => ({ requestPublicWebhook: publicWebhook }));

const SECOND = 1000;

describe.skipIf(!env.enabled)('on-call alert paging (PostgreSQL + Redis)', () => {
  // Loaded after the environment is set; importing them opens connections.
  let m: Awaited<ReturnType<typeof load>>;
  const webhookPosts: Array<{ path: string; body: string }> = [];

  async function load() {
    const [db, redis, tenant, issues, bulk, oncall, alerts, job, queue, routes, migration, errors, sendgrid, fastify, jwt] =
      await Promise.all([
        import('../../src/config/database.js'),
        import('../../src/config/redis.js'),
        import('../../src/services/tenant.js'),
        import('../../src/services/issues.js'),
        import('../../src/services/bulk.js'),
        import('../../src/services/oncall.js'),
        import('../../src/services/oncall-alerts.js'),
        import('../../src/jobs/oncall-escalation.js'),
        import('../../src/jobs/oncallEscalationQueue.js'),
        import('../../src/routes/oncall.js'),
        import('../../src/migrations/040_oncall_alerts.js'),
        import('../../src/utils/errors.js'),
        import('@sendgrid/mail'),
        import('fastify'),
        import('@fastify/jwt'),
      ]);
    return {
      pool: db.pool, redis: redis.redis, tenantService: tenant.tenantService, issueService: issues.issueService,
      executeBulk: bulk.executeBulk, schedules: oncall.oncallScheduleService, policies: oncall.escalationPolicyService,
      alerts: alerts.oncallAlertService, job, queue, routes: routes.default, migrate: migration.migration040OncallAlerts,
      errors, sendgrid: vi.mocked(sendgrid.default), Fastify: fastify.default, jwt: jwt.default,
    };
  }

  let app: import('fastify').FastifyInstance;
  const S = 'tenant_acme';
  const users: Record<string, string> = {};
  let appId: string;
  let scheduleId: string;
  let policyId: string;

  async function admin<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
    const client = new pg.Client({ connectionString: env.adminUrl });
    await client.connect();
    try {
      return await fn(client);
    } finally {
      await client.end();
    }
  }

  async function waitFor<T>(check: () => Promise<T | false | null | undefined>, what: string, ms = 20 * SECOND): Promise<T> {
    const deadline = Date.now() + ms;
    for (;;) {
      const value = await check();
      if (value) return value;
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  const alertsFor = async (issueId: string) =>
    (await m.pool.query(`SELECT * FROM ${S}.oncall_alerts WHERE issue_id = $1 ORDER BY triggered_at`, [issueId])).rows;
  const alertRow = async (id: string) =>
    (await m.pool.query(`SELECT * FROM ${S}.oncall_alerts WHERE id = $1`, [id])).rows[0];
  const eventsFor = async (id: string) =>
    (await m.pool.query(`SELECT * FROM ${S}.oncall_alert_events WHERE alert_id = $1 ORDER BY created_at, id`, [id])).rows;
  const jobFor = (id: string) => m.queue.getOncallQueue().getJob(m.queue.oncallJobId(id));
  const emailsSent = () => m.sendgrid.send.mock.calls.map((c) => (c[0] as { to: string }).to);

  /** The step has been delivered and its job is waiting for the next one. */
  const settled = (alertId: string, step: number, cycle = 0) =>
    waitFor(async () => {
      const a = await alertRow(alertId);
      if (a.current_step !== step || a.cycle !== cycle) return false;
      const pending = (await eventsFor(alertId)).some((e) => e.delivery_status === 'pending');
      const job = await jobFor(alertId);
      return !pending && job && (await job.getState()) === 'delayed' && job;
    }, `step ${step} cycle ${cycle}`);

  /** Stand in for the passage of the step delay. */
  async function elapse(alertId: string) {
    await m.pool.query(`UPDATE ${S}.oncall_alerts SET next_escalation_at = NOW() WHERE id = $1`, [alertId]);
    await (await jobFor(alertId))!.promote();
  }

  async function createIssue(priority: 'critical' | 'high' | 'medium' | 'low', applicationId = appId) {
    return m.issueService.create('acme', { title: `Checkout ${priority} <!channel>`, priority, applicationId }, users.admin);
  }

  async function triggered(priority: 'critical' | 'high' = 'critical') {
    const issue = await createIssue(priority);
    const [alert] = await alertsFor(issue.id);
    await settled(alert.id, 1);
    return { issue, alert };
  }

  const call = (method: 'GET' | 'POST', url: string, user: string, roles: string[] = [], tenantSlug = 'acme') =>
    app.inject({
      method,
      url: `/v1/oncall${url}`,
      headers: {
        authorization: `Bearer ${app.jwt.sign({ userId: users[user], tenantId: 't', tenantSlug, email: `${user}@acme.test`, roles })}`,
      },
    });

  beforeAll(async () => {
    await admin((c) => c.query(`CREATE DATABASE ${env.database}`));
    // The repository's own migration runner, on an empty database.
    execFileSync('npx', ['tsx', 'src/migrations/run.ts'], {
      cwd: path.resolve(__dirname, '../..'),
      env: { ...process.env, JWT_SECRET: 'integration-test-secret-at-least-32-characters' },
      stdio: 'pipe',
    });
    m = await load();

    const hookUrl = 'https://channels.example.test';
    publicWebhook.mockImplementation(async (target: string, options: { body: string }) => {
      const url = new URL(target);
      if (url.origin !== hookUrl) throw new Error('Unknown test notification destination');
      webhookPosts.push({ path: url.pathname, body: options.body });
      return new Response('ok');
    });

    for (const slug of ['acme', 'globex']) {
      await m.tenantService.create({
        name: slug, slug, adminEmail: `admin@${slug}.test`, adminName: 'Admin', adminPassword: 'Passw0rd!Passw0rd',
      });
    }
    users.admin = (await m.pool.query(`SELECT id FROM ${S}.users WHERE email = 'admin@acme.test'`)).rows[0].id;
    for (const name of ['primary', 'override', 'second', 'member', 'owner', 'outsider']) {
      users[name] = (await m.pool.query(
        `INSERT INTO ${S}.users (email, name, status) VALUES ($1, $2, 'active') RETURNING id`,
        [`${name}@acme.test`, name]
      )).rows[0].id;
    }
    const group = (await m.pool.query(`INSERT INTO ${S}.groups (name) VALUES ('ops') RETURNING id`)).rows[0].id;
    await m.pool.query(`INSERT INTO ${S}.group_members (group_id, user_id) VALUES ($1, $2)`, [group, users.member]);
    appId = (await m.pool.query(
      `INSERT INTO ${S}.applications (app_id, name, tier, owner_user_id) VALUES ('APP-1', 'Shop', 'P1', $1) RETURNING id`,
      [users.owner]
    )).rows[0].id;
    for (const type of ['slack', 'teams']) {
      await m.pool.query(
        `INSERT INTO ${S}.notification_channels (name, type, config) VALUES ($1, $1, $2)`,
        [type, JSON.stringify({ webhookUrl: `${hookUrl}/${type}` })]
      );
    }

    scheduleId = (await m.schedules.create('acme', { name: 'Shop on-call' }, users.admin)).id;
    await m.schedules.linkToApplication('acme', scheduleId, appId);
    const hour = 3600 * SECOND;
    const window = { scheduleId, startTime: new Date(Date.now() - hour), endTime: new Date(Date.now() + hour) };
    await m.schedules.createShift('acme', { ...window, userId: users.primary }, users.admin);
    await m.schedules.createOverride('acme', { ...window, userId: users.override }, users.admin);

    policyId = (await m.policies.create('acme', { name: 'Default', isDefault: true, repeatCount: 1, repeatDelayMinutes: 7 }, users.admin)).id;
    await m.policies.addStep('acme', policyId, { notifyType: 'schedule', scheduleId, delayMinutes: 5 });
    await m.policies.addStep('acme', policyId, {
      notifyType: 'group', groupId: group, delayMinutes: 10, notificationChannels: ['email', 'slack', 'teams'],
    });

    app = m.Fastify();
    await app.register(m.jwt, { secret: 'integration-test-secret-at-least-32-characters' });
    await app.register((await import('../../src/routes/issues.js')).default, { prefix: '/v1/issues' });
    await app.register(m.routes, { prefix: '/v1/oncall' });
    await app.ready();

    m.job.startOncallEscalation();
  }, 180 * SECOND);

  afterAll(async () => {
    if (m) {
      await m.job.stopOncallEscalation();
      await m.queue.getOncallQueue().obliterate({ force: true });
      await m.queue.closeOncallQueue();
      await app?.close();
      await m.redis.quit();
      await m.pool.end();
    }
    await admin((c) => c.query(`DROP DATABASE IF EXISTS ${env.database} WITH (FORCE)`));
  }, 60 * SECOND);

  it('manually pages a medium issue once and records who escalated it, including when HTTP is retried', async () => {
    const issue = await createIssue('medium');
    expect(await alertsFor(issue.id)).toEqual([]);
    const token = app.jwt.sign({ userId: users.admin, tenantId: 't', tenantSlug: 'acme', roles: ['admin'] });
    const manual = (key: string) => app.inject({
      method: 'POST', url: `/v1/issues/${issue.id}/escalate`,
      headers: { authorization: 'Bearer ' + token, 'idempotency-key': key },
    });
    const history = async () => (await app.inject({
      method: 'GET', url: `/v1/issues/${issue.id}/history`, headers: { authorization: 'Bearer ' + token },
    })).json().data.filter((row: { reason: string | null }) => row.reason?.startsWith('Manually escalated'));
    m.sendgrid.send.mockClear();
    const attempts = await Promise.all([manual('first-press'), manual('first-press'), manual('first-press')]);
    for (const response of attempts) {
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({ escalation_level: 1, priority: 'medium', status: 'new' });
    }
    const [alert] = await alertsFor(issue.id);
    await settled(alert.id, 1);
    expect(emailsSent()).toEqual(['override@acme.test']);
    expect(await history()).toEqual([expect.objectContaining({
      changed_by: users.admin, changed_by_name: 'Admin', escalation_alert_id: alert.id,
      reason: 'Manually escalated to level 1. On-call paging queued.',
    })]);
    // A distinct action preserves the original API's increment while reusing the already active alert.
    expect((await manual('second-press')).json().escalation_level).toBe(2);
    expect(await alertsFor(issue.id)).toHaveLength(1);
    expect((await history())[1].reason).toContain('existing on-call alert');
    await m.issueService.resolve('acme', issue.id, 'fixed', 'Service restored', users.admin);
    expect((await manual('first-press')).statusCode).toBe(200);
    expect((await manual('closed-issue')).statusCode).toBe(400);
    expect(await history()).toHaveLength(2);
    expect(emailsSent()).toEqual(['override@acme.test']);
  });

  it('records an unrouted manual escalation and preserves the three-argument call', async () => {
    const issue = await m.issueService.create('acme', { title: 'Unlinked local issue', priority: 'low' }, users.admin);
    const saved = await m.issueService.escalate('acme', issue.id, users.admin);
    expect(saved.escalation_level).toBe(1);
    expect(await alertsFor(issue.id)).toEqual([]);
    const entries = await m.issueService.getStatusHistory('acme', issue.id);
    expect(entries).toContainEqual(expect.objectContaining({
      changed_by: users.admin, escalation_alert_id: null, reason: expect.stringContaining('No active on-call'),
    }));
  });

  it('triggers, escalates and acknowledges on a seeded policy', async () => {
    m.sendgrid.send.mockClear();
    const startedAt = Date.now();
    const issue = await createIssue('critical');

    const created = await alertsFor(issue.id);
    expect(created).toHaveLength(1);
    const { id } = created[0];
    const job = await settled(id, 1);

    // Step 1: the override, not the primary, by email only, within 30 seconds.
    expect(Date.now() - startedAt).toBeLessThan(30 * SECOND);
    expect(emailsSent()).toEqual(['override@acme.test']);
    expect(webhookPosts).toHaveLength(0);
    expect((await alertRow(id)).status).toBe('triggered');
    // The one delayed job is due when the step delay ends.
    const dueInMinutes = (job.processedOn! + job.delay - Date.now()) / 60000;
    const delayed = await m.queue.getOncallQueue().getDelayed();
    expect(delayed.filter((j) => j.data.alertId === id)).toHaveLength(1);
    expect(Number((await m.alerts.millisecondsUntilDue('acme', id))! / 60000)).toBeCloseTo(5, 0);
    expect(dueInMinutes).toBeLessThan(5.1);

    m.sendgrid.send.mockClear();
    await elapse(id);
    await settled(id, 2);

    expect(emailsSent()).toEqual(['member@acme.test']);
    expect(webhookPosts.map((p) => p.path).sort()).toEqual(['/slack', '/teams']);
    const slack = webhookPosts.find((p) => p.path === '/slack')!.body;
    expect(slack).toContain('member');
    expect(slack).not.toContain('<!channel>');
    expect((await eventsFor(id)).filter((e) => e.event_type === 'escalated')).toHaveLength(1);

    // Another tenant can neither see nor answer it.
    users.globexAdmin = (await m.pool.query(`SELECT id FROM tenant_globex.users`)).rows[0].id;
    for (const [method, url] of [['GET', `/alerts/${id}`], ['POST', `/alerts/${id}/acknowledge`]] as const) {
      expect((await call(method, url, 'globexAdmin', ['admin'], 'globex')).statusCode).toBeGreaterThanOrEqual(400);
    }
    const foreign = await m.alerts.list('globex', { page: 1, perPage: 10 });
    expect(foreign.total).toBe(0);
    await expect(m.alerts.acknowledge('globex', id, { userId: users.globexAdmin, canManage: true }))
      .rejects.toBeInstanceOf(m.errors.NotFoundError);

    // 403 for someone who was never paged.
    expect((await call('POST', `/alerts/${id}/acknowledge`, 'outsider')).statusCode).toBe(403);
    expect((await alertRow(id)).status).toBe('triggered');

    // The step 1 target answers after escalation. Two requests race; one wins.
    m.sendgrid.send.mockClear();
    const posts = webhookPosts.length;
    const responses = await Promise.all([
      call('POST', `/alerts/${id}/acknowledge`, 'override'),
      call('POST', `/alerts/${id}/acknowledge`, 'override'),
    ]);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const body = responses.find((r) => r.statusCode === 200)!.json();
    expect(body).toMatchObject({ status: 'acknowledged', acknowledged_by: users.override, acknowledged_step: 1, current_step: 2 });
    expect(body.acknowledged_at).toBeTruthy();
    expect(body.time_to_acknowledge_seconds).toBeGreaterThanOrEqual(0);
    expect(body.events.at(-1)).toMatchObject({ event_type: 'acknowledged', user_id: users.override });

    expect(await jobFor(id)).toBeUndefined();
    await m.alerts.processAlert('acme', id);
    await m.job.reconcileOncallAlerts();
    expect(await jobFor(id)).toBeUndefined();
    expect(emailsSent()).toEqual([]);
    expect(webhookPosts).toHaveLength(posts);
  }, 90 * SECOND);

  it('pages the next rotation member after the last booked shift has ended', async () => {
    const clock = Date.now();
    const handoffTime = new Date(clock + 6 * 3600 * SECOND).toISOString().slice(11, 16);
    const schedule = await m.schedules.create('acme', { name: 'Automatic coverage', rotationType: 'daily', timezone: 'UTC', handoffTime }, users.admin);
    await m.schedules.addToRotation('acme', schedule.id, users.primary);
    await m.schedules.addToRotation('acme', schedule.id, users.second);
    await m.schedules.createShift('acme', { scheduleId: schedule.id, userId: users.primary,
      startTime: new Date(clock - 2 * 3600 * SECOND), endTime: new Date(clock - 60 * SECOND) }, users.admin);
    await m.pool.query(`UPDATE ${S}.oncall_escalation_steps SET schedule_id=$1 WHERE policy_id=$2 AND step_number=1`, [schedule.id, policyId]);
    try {
      m.sendgrid.send.mockClear();
      const { alert } = await triggered();
      expect(emailsSent()).toEqual(['second@acme.test']);
      expect((await call('POST', `/alerts/${alert.id}/acknowledge`, 'second')).statusCode).toBe(200);
      await m.issueService.close('acme', alert.issue_id, users.admin);
    } finally {
      await m.pool.query(`UPDATE ${S}.oncall_escalation_steps SET schedule_id=$1 WHERE policy_id=$2 AND step_number=1`, [scheduleId, policyId]);
    }
  });

  it('reports whole seconds to acknowledge, and rejects a second acknowledge without changes', async () => {
    const { alert } = await triggered();

    const before = (await call('GET', `/alerts/${alert.id}`, 'admin', ['admin'])).json();
    expect(before.seconds_to_acknowledge).toBeNull();

    expect((await call('POST', `/alerts/${alert.id}/acknowledge`, 'override')).statusCode).toBe(200);
    // Put triggered_at 2.9 seconds before acknowledged_at: truncated, not rounded.
    await m.pool.query(
      `UPDATE ${S}.oncall_alerts SET triggered_at = acknowledged_at - interval '2.9 seconds' WHERE id = $1`,
      [alert.id]
    );
    const acked = await alertRow(alert.id);
    const history = await eventsFor(alert.id);
    const read = await call('GET', `/alerts/${alert.id}`, 'admin', ['admin']);
    expect(read.statusCode).toBe(200);
    expect(read.json().seconds_to_acknowledge).toBe(2);

    const again = await call('POST', `/alerts/${alert.id}/acknowledge`, 'admin', ['admin']);
    expect(again.statusCode).toBe(409);
    const after = await alertRow(alert.id);
    expect(after).toEqual(acked);
    expect(await eventsFor(alert.id)).toEqual(history);
    expect(history.filter((e) => e.event_type === 'acknowledged')).toHaveLength(1);
    // Leave no acknowledged alert behind for the history test.
    await m.issueService.close('acme', alert.issue_id, users.admin);
  }, 90 * SECOND);

  it('creates no alert for medium or low priority, or an unlinked application', async () => {
    const other = (await m.pool.query(
      `INSERT INTO ${S}.applications (app_id, name, tier) VALUES ('APP-2', 'Wiki', 'P3') RETURNING id`
    )).rows[0].id;
    for (const issue of [await createIssue('medium'), await createIssue('low'), await createIssue('critical', other)]) {
      expect(await alertsFor(issue.id)).toHaveLength(0);
    }
  });

  it('triggers when the priority is raised, once', async () => {
    const issue = await createIssue('low');

    await m.issueService.update('acme', issue.id, { priority: 'high' }, users.admin);
    await waitFor(async () => (await alertsFor(issue.id)).length === 1, 'alert');
    await m.issueService.update('acme', issue.id, { priority: 'critical' }, users.admin);
    await Promise.all([1, 2, 3].map(() => m.alerts.triggerForIssues('acme', [issue.id])));

    expect(await alertsFor(issue.id)).toHaveLength(1);
  });

  it('pages on a raise even when the cached issue still shows the old priority', async () => {
    const issue = await createIssue('critical');
    const actor = { tenantSlug: 'acme', userId: users.admin };
    const [first] = await alertsFor(issue.id);
    await m.issueService.resolve('acme', issue.id, 'fixed', 'Fixed', users.admin);
    await m.issueService.changeStatus('acme', issue.id, 'in_progress', users.admin);
    await m.issueService.findById('acme', issue.id); // cache it as critical
    await m.executeBulk(actor, 'issues', 'update', { ids: [issue.id], changes: { priority: 'low' } });

    await m.issueService.update('acme', issue.id, { priority: 'critical' }, users.admin);

    const all = await alertsFor(issue.id);
    expect(all.map((a: { status: string }) => a.status)).toEqual(['resolved', 'triggered']);
    expect(all[0].id).toBe(first.id);
    await m.issueService.close('acme', issue.id, users.admin);
  });

  it('repeats the policy, then exhausts and notifies the owner', async () => {
    const { alert } = await triggered('high');
    for (const [step, cycle] of [[2, 0], [1, 1], [2, 1]]) {
      await elapse(alert.id);
      await settled(alert.id, step, cycle);
    }
    m.sendgrid.send.mockClear();
    await elapse(alert.id);

    await waitFor(async () => emailsSent().length > 0 && !(await jobFor(alert.id)), 'exhaustion');

    expect((await alertRow(alert.id)).status).toBe('exhausted');
    expect(emailsSent()).toEqual(['owner@acme.test']);
    const timeline = await eventsFor(alert.id);
    expect(timeline.filter((e) => e.event_type === 'escalated')).toHaveLength(4);
    // The owner was told, but is not an escalation target.
    expect((await call('POST', `/alerts/${alert.id}/acknowledge`, 'owner')).statusCode).toBe(403);
  }, 90 * SECOND);

  it.each(['resolve', 'close'] as const)('resolves the alert when the issue is %sd', async (how) => {
    const { issue, alert } = await triggered();

    if (how === 'resolve') await m.issueService.resolve('acme', issue.id, 'fixed', 'Fixed', users.admin);
    else await m.issueService.close('acme', issue.id, users.admin);

    expect((await alertRow(alert.id)).status).toBe('resolved');
    expect(await jobFor(alert.id)).toBeUndefined();
    expect((await eventsFor(alert.id)).at(-1)).toMatchObject({ event_type: 'resolved', user_id: users.admin });
    expect((await call('POST', `/alerts/${alert.id}/acknowledge`, 'override')).statusCode).toBe(409);
  });

  it('follows bulk priority and status changes', async () => {
    const issue = await createIssue('low');
    const actor = { tenantSlug: 'acme', userId: users.admin };

    await m.executeBulk(actor, 'issues', 'update', { ids: [issue.id], changes: { priority: 'critical' } });
    const [alert] = await alertsFor(issue.id);
    await settled(alert.id, 1);
    await m.executeBulk(actor, 'issues', 'status', { ids: [issue.id], status: 'closed' });

    expect((await alertRow(alert.id)).status).toBe('resolved');
    expect(await jobFor(alert.id)).toBeUndefined();
  });

  it('resolves through the API and cancels the job', async () => {
    const { alert } = await triggered();

    expect((await call('POST', `/alerts/${alert.id}/resolve`, 'outsider')).statusCode).toBe(403);
    expect((await call('POST', `/alerts/${alert.id}/resolve`, 'override')).statusCode).toBe(200);
    expect((await call('POST', `/alerts/${alert.id}/resolve`, 'override')).statusCode).toBe(409);
    expect(await jobFor(alert.id)).toBeUndefined();
  });

  it('does not queue a resolved alert again for a notification left pending', async () => {
    const { issue, alert } = await triggered();
    await m.issueService.close('acme', issue.id, users.admin);
    expect((await alertRow(alert.id)).status).toBe('resolved');

    // What a step that committed while the alert was being resolved leaves behind.
    const stray = (await m.pool.query(
      `INSERT INTO ${S}.oncall_alert_events (alert_id, event_type, step_number, cycle, user_id, channel, delivery_status)
       VALUES ($1, 'notified', 2, 0, $2, 'email', 'pending') RETURNING id`,
      [alert.id, users.member]
    )).rows[0].id;
    m.sendgrid.send.mockClear();

    await m.job.reconcileOncallAlerts();

    const row = (await eventsFor(alert.id)).find((e) => e.id === stray);
    expect(row.delivery_status).toBe('cancelled');
    expect(await jobFor(alert.id)).toBeUndefined();
    expect(emailsSent()).toEqual([]);
  });

  it('keeps a pending escalation across a restart and fires it once', async () => {
    const { alert } = await triggered();
    const lost = (await triggered()).alert;

    await m.job.stopOncallEscalation();
    await (await jobFor(lost.id))!.remove(); // as if Redis had dropped it
    m.sendgrid.send.mockClear();
    // Both fall due while the backend is down.
    await m.pool.query(`UPDATE ${S}.oncall_alerts SET next_escalation_at = NOW() WHERE id = ANY($1)`, [[alert.id, lost.id]]);
    await (await jobFor(alert.id))!.promote();

    // Two replicas starting together share the queue.
    m.job.startOncallEscalation();
    const replica = new (await import('bullmq')).Worker(m.queue.ONCALL_QUEUE_NAME, m.job.processOncallJob, {
      connection: m.queue.oncallRedisConnection(),
    });
    await m.job.reconcileOncallAlerts();
    await settled(alert.id, 2);
    await settled(lost.id, 2);
    await m.job.reconcileOncallAlerts();
    await replica.close();

    expect(emailsSent()).toEqual(['member@acme.test', 'member@acme.test']);
    for (const id of [alert.id, lost.id]) {
      expect((await eventsFor(id)).filter((e) => e.event_type === 'escalated')).toHaveLength(1);
    }
    await m.issueService.close('acme', alert.issue_id, users.admin);
    await m.issueService.close('acme', lost.issue_id, users.admin);
  }, 90 * SECOND);

  it('lists history filtered by status, application, schedule and date', async () => {
    const list = async (query: string) => (await call('GET', `/alerts?${query}`, 'admin', ['admin'])).json();
    const all = await list('per_page=100');

    expect(all.pagination.total).toBeGreaterThan(4);
    expect((await list('status=acknowledged')).data.map((a: { status: string }) => a.status)).toEqual(['acknowledged']);
    expect((await list(`application_id=${appId}&schedule_id=${scheduleId}`)).pagination.total).toBe(all.pagination.total);
    expect((await list(`schedule_id=${appId}`)).pagination.total).toBe(0);
    const today = new Date().toISOString().slice(0, 10);
    expect((await list(`to=${today}`)).pagination.total).toBe(all.pagination.total);
    expect((await list(`from=${new Date(Date.now() + 86400 * SECOND).toISOString()}`)).pagination.total).toBe(0);
  });

  it('applies the migration to existing tenant schemas and can run again', async () => {
    for (const schema of ['tenant_acme', 'tenant_globex', 'tenant_template']) {
      await m.pool.query(`DROP TABLE ${schema}.oncall_alerts, ${schema}.oncall_alert_events`);
    }

    await m.migrate(m.pool);
    await m.migrate(m.pool);

    const tables = await m.pool.query(
      `SELECT schemaname FROM pg_tables WHERE tablename IN ('oncall_alerts', 'oncall_alert_events')`
    );
    expect(tables.rows).toHaveLength(6);
    expect((await triggered()).alert.status).toBe('triggered');
  });
});
