import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import pg from 'pg';

/**
 * Business-hours SLA clocks against a real PostgreSQL and Redis: real
 * migrations, tenant schemas, services, HTTP routes and BullMQ workers.
 * Uses the same variables as the on-call suite, which CI sets. Locally, point
 * them at throwaway servers; the test creates (and drops) its own database and
 * writes to the Redis it is given.
 *
 *   ONCALL_IT_DATABASE_URL=postgres://postgres@127.0.0.1:<port>/postgres
 *   ONCALL_IT_REDIS_URL=redis://127.0.0.1:<port>
 */
const env = vi.hoisted(() => {
  const adminUrl = process.env.ONCALL_IT_DATABASE_URL;
  const redisUrl = process.env.ONCALL_IT_REDIS_URL;
  const database = `sla_it_${process.pid}_${Date.now()}`;
  if (adminUrl && redisUrl) {
    const url = new URL(adminUrl);
    url.pathname = `/${database}`;
    process.env.DATABASE_URL = url.toString();
    process.env.REDIS_URL = redisUrl;
    process.env.SENDGRID_API_KEY = 'SG.integration-test';
    process.env.EMAIL_FROM = 'sla@example.test';
    process.env.LOG_LEVEL = 'fatal';
  }
  return { adminUrl, redisUrl, database, enabled: Boolean(adminUrl && redisUrl) };
});

// tests/setup.ts replaces Redis with an in-memory fake; this suite needs the real one.
vi.unmock('../../src/config/redis.js');
vi.mock('@sendgrid/mail', () => ({
  default: { setApiKey: vi.fn(), send: vi.fn().mockResolvedValue([{ statusCode: 202, headers: {} }, {}]) },
}));

const BACKEND = path.resolve(__dirname, '../..');
const NEW_YORK_WEEK = [1, 2, 3, 4, 5].map((day) => ({ day, start: '09:00', end: '17:00' }));

// December 2026 is EST (UTC-5). Friday the 11th, Monday the 14th.
const ny = (local: string, offset = '-05:00') => new Date(`${local}:00${offset}`);

describe.skipIf(!env.enabled)('business-hours SLA (PostgreSQL + Redis)', () => {
  let m: Awaited<ReturnType<typeof load>>;
  let app: import('fastify').FastifyInstance;
  let admin: string;
  let policyId: string;
  let calendarId: string;

  async function load() {
    const [db, redis, tenant, issues, bulk, clock, cache, monitor, processor, queues, notifications, routes, validation, errorHandler, sendgrid, fastify, jwt] =
      await Promise.all([
        import('../../src/config/database.js'),
        import('../../src/config/redis.js'),
        import('../../src/services/tenant.js'),
        import('../../src/services/issues.js'),
        import('../../src/services/bulk.js'),
        import('../../src/services/sla-clock.js'),
        import('../../src/utils/cache.js'),
        import('../../src/jobs/slaMonitor.js'),
        import('../../src/jobs/processors/slaBreaches.js'),
        import('../../src/jobs/queues.js'),
        import('../../src/jobs/processors/notifications.js'),
        import('../../src/routes/sla.js'),
        import('../../src/middleware/validation.js'),
        import('../../src/plugins/errorHandler.js'),
        import('@sendgrid/mail'),
        import('fastify'),
        import('@fastify/jwt'),
      ]);
    return {
      pool: db.pool, redis: redis.redis, tenantService: tenant.tenantService, issueService: issues.issueService,
      executeBulk: bulk.executeBulk, clock, cache: cache.cacheService, monitor, processor, queues, notifications,
      routes: routes.default, validationPlugin: validation.validationPlugin, errorHandler: errorHandler.default,
      sendgrid: vi.mocked(sendgrid.default), Fastify: fastify.default, jwt: jwt.default,
    };
  }

  async function adminDb(sql: string) {
    const client = new pg.Client({ connectionString: env.adminUrl });
    await client.connect();
    try {
      await client.query(sql);
    } finally {
      await client.end();
    }
  }

  const migrate = () => execFileSync('npx', ['tsx', 'src/migrations/run.ts'], {
    cwd: BACKEND,
    env: { ...process.env, JWT_SECRET: 'integration-test-secret-at-least-32-characters' },
    stdio: 'pipe',
  });

  /** Run with the application clock at `at`; timers stay real so I/O works. */
  async function at<T>(when: Date, fn: () => Promise<T>): Promise<T> {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(when);
    try {
      return await fn();
    } finally {
      vi.useRealTimers();
    }
  }

  async function waitFor(check: () => Promise<boolean>, what: string) {
    const deadline = Date.now() + 20_000;
    while (!(await check())) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  async function api(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object, auth = true) {
    const token = app.jwt.sign({ userId: admin, tenantId: 't', tenantSlug: 'slaco', email: 'admin@slaco.test', roles: ['admin'] });
    return app.inject({
      method,
      url: `/v1/sla${url}`,
      payload,
      headers: auth ? { authorization: `Bearer ${token}` } : {},
    });
  }

  const raise = (when: Date, priority: 'critical' | 'high' | 'medium' = 'high') =>
    at(when, () => m.issueService.create('slaco', { title: 'Printer on fire', priority }, admin));
  const row = async (id: string, schema = 'tenant_slaco') =>
    (await m.pool.query(`SELECT * FROM ${schema}.issues WHERE id = $1`, [id])).rows[0];
  const due = async (id: string) => {
    const issue = await row(id);
    return [issue.response_due_at.toISOString(), issue.resolution_due_at.toISOString()];
  };
  const move = (when: Date, id: string, status: 'assigned' | 'in_progress' | 'pending' | 'resolved') =>
    at(when, () => m.issueService.changeStatus('slaco', id, status, admin));
  const warnings = (when: Date) => m.clock.sendSlaWarnings('slaco', when);
  const useCalendar = async (id: string | null) => {
    const res = await api('PATCH', `/policies/${policyId}`, { calendarId: id });
    expect(res.statusCode).toBe(200);
  };

  beforeAll(async () => {
    await adminDb(`CREATE DATABASE ${env.database}`);
    // The repository's own migration runner, on an empty database.
    migrate();
    m = await load();

    app = m.Fastify();
    await app.register(m.errorHandler);
    await app.register(m.jwt, { secret: 'integration-test-secret-at-least-32-characters' });
    await app.register(m.validationPlugin);
    await app.register(m.routes, { prefix: '/v1/sla' });
    await app.ready();

    await m.tenantService.create({
      name: 'slaco', slug: 'slaco', adminEmail: 'admin@slaco.test', adminName: 'Admin', adminPassword: 'Passw0rd!Passw0rd',
    });
    admin = (await m.pool.query(`SELECT id FROM tenant_slaco.users WHERE email = 'admin@slaco.test'`)).rows[0].id;
    policyId = (await m.pool.query(`SELECT id FROM tenant_slaco.sla_policies WHERE entity_type = 'issue' AND is_default`)).rows[0].id;

    const created = await api('POST', '/calendars', {
      name: 'New York office', timezone: 'America/New_York', workingWindows: NEW_YORK_WEEK,
    });
    expect(created.statusCode).toBe(201);
    calendarId = created.json().data.id;
  }, 120_000);

  beforeEach(async () => {
    await m.pool.query('DELETE FROM tenant_slaco.issues');
    await m.pool.query('DELETE FROM tenant_slaco.sla_calendar_holidays');
    await m.pool.query(`UPDATE tenant_slaco.sla_calendars SET working_windows = $1`, [JSON.stringify(NEW_YORK_WEEK)]);
    await m.queues.notificationQueue.drain(true);
    // Only this suite's keys: other suites share the Redis server.
    await m.cache.invalidateTenant('slaco');
    await useCalendar(calendarId);
    const res = await api('PATCH', `/policies/${policyId}`, { pauseStatuses: ['pending'], warningPercentages: [75, 90] });
    expect(res.statusCode).toBe(200);
  });

  afterAll(async () => {
    if (!m) return;
    await app.close();
    await m.notifications.notificationWorker.close();
    await m.processor.slaBreachWorker.close();
    await m.queues.closeAllQueues();
    await m.redis.quit();
    await m.pool.end();
    await adminDb(`DROP DATABASE ${env.database} WITH (FORCE)`);
  }, 60_000);

  it('rolls an 8 hour target from Friday 16:00 to Monday 16:00', async () => {
    const issue = await raise(ny('2026-12-11T16:00'));
    expect((await due(issue.id))[1]).toBe(ny('2026-12-14T16:00').toISOString());
  });

  it('skips a holiday', async () => {
    const res = await api('POST', `/calendars/${calendarId}/holidays`, { date: '2026-12-14', name: 'Office closed' });
    expect(res.statusCode).toBe(201);
    const issue = await raise(ny('2026-12-11T16:00'));
    expect((await due(issue.id))[1]).toBe(ny('2026-12-15T16:00').toISOString());
  });

  it('starts a weekend issue on Monday morning', async () => {
    const issue = await raise(ny('2026-12-12T10:00'));
    expect((await due(issue.id))[0]).toBe(ny('2026-12-14T10:00').toISOString());
  });

  it('keeps local time across both US daylight saving changes', async () => {
    const spring = await raise(ny('2027-03-12T16:00'));
    expect((await due(spring.id))[1]).toBe(ny('2027-03-15T16:00', '-04:00').toISOString());
    const autumn = await raise(ny('2026-10-30T16:00', '-04:00'));
    expect((await due(autumn.id))[1]).toBe(ny('2026-11-02T16:00').toISOString());
  });

  it('runs 24x7 without a calendar, and per target when business hours are off', async () => {
    await useCalendar(null);
    const plain = await raise(ny('2026-12-11T16:00'));
    expect(await due(plain.id)).toEqual([ny('2026-12-11T17:00').toISOString(), ny('2026-12-12T00:00').toISOString()]);

    await useCalendar(calendarId);
    const target = (await m.pool.query(
      `SELECT id FROM tenant_slaco.sla_targets WHERE policy_id = $1 AND priority = 'critical' AND metric_type = 'resolution_time'`,
      [policyId]
    )).rows[0].id;
    expect((await api('PATCH', `/targets/${target}`, { targetMinutes: 240, businessHoursOnly: false })).statusCode).toBe(200);
    const critical = await raise(ny('2026-12-12T10:00'), 'critical');
    expect((await due(critical.id))[1]).toBe(ny('2026-12-12T14:00').toISOString());
  });

  it('pushes both due dates out by the business time spent paused', async () => {
    const issue = await raise(ny('2026-12-14T09:00'));
    await move(ny('2026-12-14T09:10'), issue.id, 'in_progress');
    const before = await due(issue.id);

    await move(ny('2026-12-14T09:30'), issue.id, 'pending');
    expect((await row(issue.id)).sla_paused_at).toEqual(ny('2026-12-14T09:30'));
    const paused = await at(ny('2026-12-14T11:00'), () => m.issueService.findById('slaco', issue.id));
    expect((paused as unknown as { sla: object }).sla).toMatchObject({
      paused: true, resolutionBusinessHours: true, timezone: 'America/New_York', resolutionRemainingMinutes: 450,
    });

    await move(ny('2026-12-14T12:30'), issue.id, 'in_progress');
    const after = await row(issue.id);
    expect(after.sla_paused_at).toBeNull();
    expect(after.sla_paused_minutes).toBe(180);
    // Three business hours later: the resolution target, due at closing time, lands the next day.
    expect(before).toEqual([ny('2026-12-14T10:00').toISOString(), ny('2026-12-14T17:00').toISOString()]);
    expect(after.response_due_at).toEqual(ny('2026-12-14T13:00'));
    expect(after.resolution_due_at).toEqual(ny('2026-12-15T12:00'));
  });

  it('counts only working hours of a pause that spans a weekend', async () => {
    const issue = await raise(ny('2026-12-11T14:00'));
    await move(ny('2026-12-11T14:00'), issue.id, 'in_progress');
    await move(ny('2026-12-11T16:00'), issue.id, 'pending');
    await move(ny('2026-12-14T10:00'), issue.id, 'resolved');
    const after = await row(issue.id);
    expect(after.sla_paused_minutes).toBe(120);
    expect(after.resolution_due_at).toEqual(ny('2026-12-14T16:00'));
  });

  it('pauses and resumes through bulk status changes', async () => {
    const issue = await raise(ny('2026-12-14T09:00'));
    const actor = { tenantSlug: 'slaco', userId: admin };
    const bulk = (when: Date, status: string) =>
      at(when, () => m.executeBulk(actor as never, 'issues', 'status', { ids: [issue.id], status } as never));
    await bulk(ny('2026-12-14T09:10'), 'in_progress');
    await bulk(ny('2026-12-14T10:00'), 'pending');
    expect((await row(issue.id)).sla_paused_at).toEqual(ny('2026-12-14T10:00'));
    await bulk(ny('2026-12-14T11:00'), 'in_progress');
    expect((await row(issue.id)).sla_paused_minutes).toBe(60);
  });

  it('moves unfinished targets when the priority changes', async () => {
    const issue = await raise(ny('2026-12-14T09:00'), 'medium');
    await at(ny('2026-12-14T09:30'), () => m.issueService.update('slaco', issue.id, { priority: 'high' }, admin));
    expect(await due(issue.id)).toEqual([ny('2026-12-14T10:00').toISOString(), ny('2026-12-14T17:00').toISOString()]);
  });

  it('moves the clock on a bulk priority change', async () => {
    const issue = await raise(ny('2026-12-14T09:00'), 'medium');
    await at(ny('2026-12-14T09:30'), () => m.executeBulk(
      { tenantSlug: 'slaco', userId: admin } as never, 'issues', 'update',
      { ids: [issue.id], changes: { priority: 'high' } } as never
    ));
    expect((await due(issue.id))[1]).toBe(ny('2026-12-14T17:00').toISOString());
  });

  it('keeps a weekend pause when a priority change moves the issue to a 24x7 target', async () => {
    await m.pool.query(
      `UPDATE tenant_slaco.sla_targets SET business_hours_only = false
       WHERE policy_id = $1 AND priority = 'critical' AND metric_type = 'resolution_time'`,
      [policyId]
    );
    const issue = await raise(ny('2026-12-11T16:00'));
    await m.pool.query(`UPDATE tenant_slaco.issues SET first_response_at = $2 WHERE id = $1`, [issue.id, ny('2026-12-11T16:05')]);
    await move(ny('2026-12-11T16:05'), issue.id, 'in_progress');
    await move(ny('2026-12-11T17:00'), issue.id, 'pending');
    await move(ny('2026-12-14T09:00'), issue.id, 'in_progress');
    await at(ny('2026-12-14T09:00'), () => m.issueService.update('slaco', issue.id, { priority: 'critical' }, admin));

    // One of the four hours was used on Friday; the other three run from Monday 09:00.
    expect((await due(issue.id))[1]).toBe(ny('2026-12-14T12:00').toISOString());
    await at(ny('2026-12-14T09:01'), () => m.monitor.flagTenantBreaches('slaco'));
    expect((await row(issue.id)).sla_breached).toBe(false);
  });

  it('does not move a response target that was already missed', async () => {
    const issue = await raise(ny('2026-12-14T09:00'));
    await m.pool.query(`UPDATE tenant_slaco.issues SET first_response_at = $2 WHERE id = $1`, [issue.id, ny('2026-12-14T10:30')]);
    await move(ny('2026-12-14T10:30'), issue.id, 'in_progress');
    await move(ny('2026-12-14T11:00'), issue.id, 'pending');
    await move(ny('2026-12-14T13:00'), issue.id, 'in_progress');
    expect(await due(issue.id)).toEqual([ny('2026-12-14T10:00').toISOString(), ny('2026-12-15T11:00').toISOString()]);
  });

  it('shows no running time on a closed issue', async () => {
    const issue = await raise(ny('2026-12-14T09:00'));
    await at(ny('2026-12-14T10:00'), () => m.issueService.close('slaco', issue.id, admin));
    await m.cache.invalidateTenant('slaco', 'issues');
    const closed = await m.issueService.findById('slaco', issue.id);
    expect((closed as unknown as { sla: object }).sla).toMatchObject({
      responseRemainingMinutes: null, resolutionRemainingMinutes: null,
    });
  });

  it('flags a breach once, and never while paused', async () => {
    const paused = await raise(ny('2026-12-07T09:00'));
    await move(ny('2026-12-07T09:05'), paused.id, 'in_progress');
    await move(ny('2026-12-07T09:10'), paused.id, 'pending');
    const late = await raise(ny('2026-12-07T09:00'));

    // The real clock is long past both due dates.
    await at(ny('2026-12-09T12:00'), () => m.monitor.flagTenantBreaches('slaco'));
    expect((await row(paused.id)).sla_breached).toBe(false);
    const flagged = await row(late.id);
    expect(flagged).toMatchObject({ sla_breached: true, response_met: false, resolution_met: false });

    await at(ny('2026-12-09T12:01'), () => m.monitor.flagTenantBreaches('slaco'));
    expect((await row(late.id)).updated_at).toEqual(flagged.updated_at);
  });

  it('keeps issues paused when a status was written outside the services', async () => {
    const issue = await raise(ny('2026-12-07T09:00'));
    await m.pool.query(`UPDATE tenant_slaco.issues SET status = 'pending' WHERE id = $1`, [issue.id]);
    await at(ny('2026-12-09T12:00'), () => m.processor.sweepTenantSla('slaco'));
    expect(await row(issue.id)).toMatchObject({ sla_breached: false, sla_paused_at: ny('2026-12-09T12:00') });
  });

  it('warns once at 75% and 90% of business time and delivers the notification', async () => {
    const issue = await raise(ny('2026-12-11T16:00'));
    await m.pool.query(`UPDATE tenant_slaco.issues SET first_response_at = NOW(), assigned_to = $2 WHERE id = $1`, [issue.id, admin]);
    const sent = async () => (await row(issue.id)).sla_warnings_sent;

    // A whole weekend passes: still only the Friday hour of working time.
    expect(await warnings(ny('2026-12-14T08:59'))).toBe(0);
    expect(await warnings(ny('2026-12-14T13:59'))).toBe(0);
    expect(await warnings(ny('2026-12-14T14:00'))).toBe(1);
    expect(await warnings(ny('2026-12-14T14:01'))).toBe(0);
    expect(await warnings(ny('2026-12-14T15:12'))).toBe(1);
    expect(await warnings(ny('2026-12-14T15:30'))).toBe(0);
    expect(await sent()).toEqual(['resolution:75', 'resolution:90']);

    const inApp = async () => (await m.pool.query(
      `SELECT event_type, title, entity_id FROM tenant_slaco.notifications WHERE event_type = 'sla_warning' AND entity_id = $1`,
      [issue.id]
    )).rows;
    await waitFor(async () => (await inApp()).length === 2, 'two in-app warnings');
    await waitFor(async () => m.sendgrid.send.mock.calls.length >= 2, 'two warning emails');
    const mail = m.sendgrid.send.mock.calls[0][0] as unknown as { to: string[]; subject: string };
    expect(mail.to).toContain('admin@slaco.test');
    expect(mail.subject).toContain(issue.issue_number);
  });

  it('leaves open issues alone when the calendar or policy changes', async () => {
    const issue = await raise(ny('2026-12-14T09:00'));
    const before = await due(issue.id);

    expect((await api('PATCH', `/calendars/${calendarId}`, {
      workingWindows: [{ day: 1, start: '00:00', end: '24:00' }],
    })).statusCode).toBe(200);
    await useCalendar(null);
    expect((await api('PATCH', `/policies/${policyId}`, { pauseStatuses: [] })).statusCode).toBe(200);
    expect(await due(issue.id)).toEqual(before);

    // The issue still pauses, and still counts its original working hours.
    await move(ny('2026-12-14T09:10'), issue.id, 'in_progress');
    await move(ny('2026-12-14T16:00'), issue.id, 'pending');
    await move(ny('2026-12-15T10:00'), issue.id, 'in_progress');
    expect((await row(issue.id)).sla_paused_minutes).toBe(120);
  });

  it('manages calendars, holidays and policy fields, validating input', async () => {
    const bad = async (body: object) => {
      const res = await api('POST', '/calendars', {
        name: 'x', timezone: 'Europe/London', workingWindows: NEW_YORK_WEEK, ...body,
      });
      return res.statusCode;
    };
    expect(await bad({ timezone: 'Mars/Olympus' })).toBe(400);
    expect(await bad({ timezone: '+05:00' })).toBe(400);
    expect(await bad({ timezone: 'pst' })).toBe(400);
    expect(await bad({ timezone: 'bst' })).toBe(400);
    expect(await bad({ workingWindows: [] })).toBe(400);
    expect(await bad({ workingWindows: [{ day: 1, start: '17:00', end: '09:00' }] })).toBe(400);
    expect(await bad({
      workingWindows: [{ day: 1, start: '09:00', end: '13:00' }, { day: 1, start: '12:00', end: '17:00' }],
    })).toBe(400);
    expect((await api('POST', '/calendars', {}, false)).statusCode).toBe(401);
    expect((await api('GET', '/calendars', undefined, false)).statusCode).toBe(401);

    const spare = (await api('POST', '/calendars', {
      name: 'Spare', timezone: 'Europe/London', workingWindows: NEW_YORK_WEEK, isDefault: true,
    })).json().data;
    const holidays = `/calendars/${spare.id}/holidays`;
    expect((await api('POST', holidays, { date: '2026-02-30', name: 'x' })).statusCode).toBe(400);
    const holiday = (await api('POST', holidays, { date: '2026-12-25', name: 'Christmas' })).json().data;
    expect(holiday.date).toBe('2026-12-25');
    expect((await api('POST', holidays, { date: '2026-12-25', name: 'Again' })).statusCode).toBe(409);
    expect((await api('PATCH', `${holidays}/${holiday.id}`, { name: 'Xmas' })).json().data.name).toBe('Xmas');
    expect((await api('GET', holidays)).json().data).toHaveLength(1);
    expect((await api('DELETE', `${holidays}/not-a-uuid`)).statusCode).toBe(400);
    expect((await api('DELETE', `${holidays}/${holiday.id}`)).statusCode).toBe(204);
    expect((await api('GET', `/calendars/${spare.id}`)).json().data.holidays).toEqual([]);
    expect((await api('DELETE', `/calendars/${calendarId}`)).statusCode).toBe(409);
    expect((await api('DELETE', `/calendars/${spare.id}`)).statusCode).toBe(204);
    expect((await api('GET', `/calendars/${spare.id}`)).statusCode).toBe(404);

    const policy = await api('POST', '/policies', {
      name: 'Gold', entityType: 'issue', calendarId, pauseStatuses: ['pending'], warningPercentages: [90, 50],
      targets: [{ metricType: 'response_time', priority: 'high', targetMinutes: 30 }],
    });
    expect(policy.statusCode).toBe(201);
    const listed = (await api('GET', '/policies')).json().data.find((p: { name: string }) => p.name === 'Gold');
    expect(listed).toMatchObject({
      calendar_id: calendarId, pause_statuses: ['pending'], warning_percentages: [50, 90],
      targets: [{ target_minutes: 30, business_hours_only: true, warning_threshold_percent: 80 }],
    });
    expect((await api('PATCH', `/policies/${policyId}`, { pauseStatuses: ['closed'] })).statusCode).toBe(400);
    expect((await api('PATCH', `/policies/${policyId}`, { warningPercentages: [100] })).statusCode).toBe(400);
    expect((await api('PATCH', `/policies/${policyId}`, { calendarId: admin })).statusCode).toBe(400);
  });

  it('rejects a malformed calendar id and requires sign-in on every calendar route', async () => {
    const routes: Array<['GET' | 'POST' | 'PATCH' | 'DELETE', string, object?]> = [
      ['GET', '/calendars/not-a-uuid'],
      ['PATCH', '/calendars/not-a-uuid', { name: 'x' }],
      ['DELETE', '/calendars/not-a-uuid'],
      ['GET', '/calendars/not-a-uuid/holidays'],
      ['POST', '/calendars/not-a-uuid/holidays', { date: '2026-12-25', name: 'Christmas' }],
      ['PATCH', `/calendars/not-a-uuid/holidays/${calendarId}`, { name: 'x' }],
      ['DELETE', `/calendars/not-a-uuid/holidays/${calendarId}`],
    ];
    for (const [method, url, payload] of routes) {
      expect((await api(method, url, payload)).statusCode, `${method} ${url}`).toBe(400);
      expect((await api(method, url, payload, false)).statusCode, `anonymous ${method} ${url}`).toBe(401);
    }
  });

  it('lets a requester read calendars but not administer calendars, holidays or policies', async () => {
    const [{ id: userId }] = (await m.pool.query(
      `INSERT INTO tenant_slaco.users (email, name, status) VALUES ('requester@slaco.test', 'Requester', 'active')
       ON CONFLICT (email) DO UPDATE SET status = 'active' RETURNING id`
    )).rows;
    await m.pool.query(
      `INSERT INTO tenant_slaco.user_roles (user_id, role_id)
       SELECT $1, id FROM tenant_slaco.roles WHERE name = 'requester' ON CONFLICT DO NOTHING`,
      [userId]
    );
    const token = app.jwt.sign({
      userId, tenantId: 't', tenantSlug: 'slaco', email: 'requester@slaco.test', roles: ['requester'],
    });
    const asRequester = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
      app.inject({ method, url: `/v1/sla${url}`, payload, headers: { authorization: `Bearer ${token}` } });
    const holiday = (await api('POST', `/calendars/${calendarId}/holidays`, { date: '2026-12-25', name: 'Christmas' }))
      .json().data;
    const [{ id: targetId }] = (await m.pool.query(
      'SELECT id FROM tenant_slaco.sla_targets WHERE policy_id = $1 LIMIT 1', [policyId]
    )).rows;
    const stored = async () => (await m.pool.query(
      `SELECT (SELECT json_agg(c ORDER BY c.id) FROM tenant_slaco.sla_calendars c) AS calendars,
              (SELECT json_agg(h ORDER BY h.id) FROM tenant_slaco.sla_calendar_holidays h) AS holidays,
              (SELECT json_agg(p ORDER BY p.id) FROM tenant_slaco.sla_policies p) AS policies,
              (SELECT json_agg(t ORDER BY t.id) FROM tenant_slaco.sla_targets t) AS targets`
    )).rows[0];
    const before = await stored();

    const writes: Array<['POST' | 'PATCH' | 'DELETE', string, object?]> = [
      ['POST', '/calendars', { name: 'x', timezone: 'UTC', workingWindows: NEW_YORK_WEEK }],
      ['PATCH', `/calendars/${calendarId}`, { name: 'x' }],
      ['DELETE', `/calendars/${calendarId}`],
      ['POST', `/calendars/${calendarId}/holidays`, { date: '2026-12-31', name: 'x' }],
      ['PATCH', `/calendars/${calendarId}/holidays/${holiday.id}`, { name: 'x' }],
      ['DELETE', `/calendars/${calendarId}/holidays/${holiday.id}`],
      ['POST', '/policies', { name: 'x', entityType: 'change' }],
      ['PATCH', `/policies/${policyId}`, { calendarId: null }],
      ['DELETE', `/policies/${policyId}`],
      ['POST', `/policies/${policyId}/targets`, { metricType: 'response_time', priority: 'low', targetMinutes: 1 }],
      ['PATCH', `/targets/${targetId}`, { targetMinutes: 1 }],
      ['DELETE', `/targets/${targetId}`],
    ];
    for (const [method, url, payload] of writes) {
      expect((await asRequester(method, url, payload)).statusCode, `${method} ${url}`).toBe(403);
    }
    expect(await stored()).toEqual(before);

    for (const url of ['/calendars', `/calendars/${calendarId}`, `/calendars/${calendarId}/holidays`, '/policies']) {
      expect((await asRequester('GET', url)).statusCode, url).toBe(200);
    }
  });

  it('keeps a response made during a pause late if it was already late', async () => {
    const issue = await raise(ny('2026-12-14T09:00'));
    const [responseDue] = await due(issue.id);
    expect(responseDue).toBe(ny('2026-12-14T10:00').toISOString());
    await move(ny('2026-12-14T09:05'), issue.id, 'in_progress');
    await move(ny('2026-12-14T10:10'), issue.id, 'pending');
    await m.pool.query(`UPDATE tenant_slaco.issues SET first_response_at = $2 WHERE id = $1`, [issue.id, ny('2026-12-14T11:00')]);
    await move(ny('2026-12-14T12:00'), issue.id, 'in_progress');
    // Only the 50 minutes paused before the response count for it; all 110 count for the resolution.
    expect(await due(issue.id)).toEqual([
      ny('2026-12-14T10:50').toISOString(),
      ny('2026-12-15T10:50').toISOString(),
    ]);
  });

  it('leaves due dates alone on a priority change under a policy without a calendar', async () => {
    await useCalendar(null);
    const issue = await raise(ny('2026-12-14T09:00'), 'medium');
    const before = await due(issue.id);
    await at(ny('2026-12-14T09:30'), () => m.issueService.update('slaco', issue.id, { priority: 'high' }, admin));
    await m.clock.reconcileSlaClocks('slaco');
    expect(await due(issue.id)).toEqual(before);
  });

  it('migrates an existing tenant schema without moving its due dates', async () => {
    await m.tenantService.create({
      name: 'old', slug: 'old', adminEmail: 'admin@old.test', adminName: 'Admin', adminPassword: 'Passw0rd!Passw0rd',
    });
    // Put the schemas back to how they were before this migration.
    for (const schema of ['tenant_old', 'tenant_template']) {
      await m.pool.query(`
        DROP TABLE ${schema}.sla_calendars, ${schema}.sla_calendar_holidays;
        ALTER TABLE ${schema}.sla_policies DROP COLUMN calendar_id, DROP COLUMN pause_statuses,
          DROP COLUMN warning_percentages, DROP COLUMN is_active;
        ALTER TABLE ${schema}.issues DROP COLUMN response_met, DROP COLUMN resolution_met, DROP COLUMN sla_snapshot,
          DROP COLUMN sla_paused_at, DROP COLUMN sla_paused_minutes, DROP COLUMN sla_warnings_sent`);
    }
    const open = (await m.pool.query(`
      INSERT INTO tenant_old.issues (issue_number, title, priority, sla_policy_id, response_due_at, resolution_due_at)
      SELECT 'ISS-OLD', 'Raised before the upgrade', 'high', id, NOW() + INTERVAL '1 hour', NOW() + INTERVAL '8 hours'
      FROM tenant_old.sla_policies WHERE is_default AND entity_type = 'issue'
      RETURNING id, resolution_due_at`)).rows[0];
    await m.pool.query(`DELETE FROM public.migrations WHERE name = '041_sla_business_hours'`);
    migrate();

    await m.processor.sweepTenantSla('old');
    expect(await row(open.id, 'tenant_old')).toMatchObject({
      resolution_due_at: open.resolution_due_at, sla_breached: false, sla_paused_minutes: 0, sla_warnings_sent: [],
    });

    await m.tenantService.create({
      name: 'newer', slug: 'newer', adminEmail: 'admin@newer.test', adminName: 'Admin', adminPassword: 'Passw0rd!Passw0rd',
    });
    const user = (await m.pool.query('SELECT id FROM tenant_newer.users LIMIT 1')).rows[0].id;
    const issue = await m.issueService.create('newer', { title: 'First issue', priority: 'high' }, user);
    expect((await row(issue.id, 'tenant_newer')).resolution_due_at).not.toBeNull();
  }, 60_000);

  it('keeps one legacy check per tenant however many replicas schedule it', async () => {
    await m.queues.slaBreachQueue.obliterate({ force: true });
    await at(ny('2026-12-14T09:01'), async () => {
      await m.processor.scheduleSlaBreachChecks();
      await m.processor.scheduleSlaBreachChecks();
    });
    const jobs = await m.queues.slaBreachQueue.getJobs(['waiting', 'active', 'delayed', 'completed', 'failed', 'prioritized']);
    expect(jobs.filter((j) => j.data.tenantSlug === 'slaco')).toHaveLength(1);
  });

  it('runs each monitor sweep on one replica', async () => {
    const sweeps: number[] = [];
    // Two module instances stand in for two backend processes sharing Redis.
    async function replica(id: number) {
      vi.resetModules();
      vi.doMock('../../src/jobs/processors/slaBreaches.js', () => ({
        sweepTenantSla: async (slug: string) => {
          if (slug === 'slaco') sweeps.push(id);
        },
      }));
      return {
        job: await import('../../src/jobs/slaMonitorJob.js'),
        pool: (await import('../../src/config/database.js')).pool,
      };
    }
    const replicas = [await replica(1), await replica(2)];
    const { Queue } = await import('bullmq');
    const { queueConnection } = await import('../../src/config/queue-connection.js');
    const queue = new Queue('sla-monitor', { connection: queueConnection });
    try {
      const interval = 500;
      const started = Date.now();
      for (const r of replicas) await r.job.startSlaMonitorJob(interval);
      await new Promise((r) => setTimeout(r, 2600));
      for (const r of replicas) await r.job.stopSlaMonitorJob();
      const slots = Math.ceil((Date.now() - started) / interval) + 1;

      expect(await queue.getJobSchedulers()).toHaveLength(1);
      expect(sweeps.length).toBeGreaterThanOrEqual(3);
      // Two independent timers would have swept about twice per interval.
      expect(sweeps.length).toBeLessThanOrEqual(slots);
    } finally {
      await queue.obliterate({ force: true });
      await queue.close();
      await Promise.all(replicas.map((r) => r.pool.end()));
      vi.doUnmock('../../src/jobs/processors/slaBreaches.js');
    }
  });
});
