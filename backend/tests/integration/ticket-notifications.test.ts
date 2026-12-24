import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import path from 'node:path';
import pg from 'pg';

/**
 * Ticket notifications against a real PostgreSQL and Redis: real migrations,
 * a freshly created tenant, the real services, routes and notification worker.
 * Only SendGrid and the Slack API are replaced. CI sets both variables (shared
 * with the on-call suite). Locally, point them at throwaway servers:
 *
 *   ONCALL_IT_DATABASE_URL=postgres://postgres@127.0.0.1:<port>/postgres
 *   ONCALL_IT_REDIS_URL=redis://127.0.0.1:<port>
 */
const env = vi.hoisted(() => {
  const adminUrl = process.env.ONCALL_IT_DATABASE_URL;
  const redisUrl = process.env.ONCALL_IT_REDIS_URL;
  const database = `notify_it_${process.pid}_${Date.now()}`;
  if (adminUrl && redisUrl) {
    const url = new URL(adminUrl);
    url.pathname = `/${database}`;
    process.env.DATABASE_URL = url.toString();
    // A Redis database of its own: cache keys are per tenant slug, and other suites also use "acme".
    const cache = new URL(redisUrl);
    cache.pathname = '/13';
    process.env.REDIS_URL = cache.toString();
    process.env.SENDGRID_API_KEY = 'SG.integration-test';
    process.env.EMAIL_FROM = 'noreply@example.test';
    process.env.LOG_LEVEL = 'fatal';
    // Inbound mail is authenticated; these are the credentials the test's "providers" present.
    process.env.INBOUND_WEBHOOK_SECRET_ACME = 'inbound-fixture-secret';
    process.env.SENDGRID_WEBHOOK_SECRET_ACME = 'sendgrid-fixture-secret';
    process.env.MAILGUN_SIGNING_KEY_ACME = 'mailgun-fixture-key';
  }
  return { adminUrl, redisUrl, database, enabled: Boolean(adminUrl && redisUrl) };
});

const slackPosts = vi.hoisted(() => [] as Array<{ channel: string; text: string }>);
vi.mock('@slack/web-api', () => ({
  WebClient: class {
    users = { lookupByEmail: async ({ email }: { email: string }) => ({ user: { id: `U:${email.split('@')[0]}` } }) };
    chat = { postMessage: async (m: { channel: string; text: string }) => { slackPosts.push(m); return { ok: true }; } };
  },
}));

vi.unmock('../../src/config/redis.js');

// Production refuses loopback webhook targets. Only this file's local Slack receiver is let through.
vi.mock('../../src/utils/public-webhook.js', () => ({
  requestPublicWebhook: (target: string, options: RequestInit) => {
    if (new URL(target).hostname !== '127.0.0.1') throw new Error('Unexpected fixture recipient');
    return fetch(target, options);
  },
}));

// Other suites use the same Redis and their ticket changes queue events too. A
// key prefix of its own keeps this suite's worker to its own jobs.
vi.mock('bullmq', async (importOriginal) => {
  const actual = await importOriginal<typeof import('bullmq')>();
  const prefixed = <T extends new (...args: any[]) => object>(Base: T, optionsAt: number): T =>
    class extends Base {
      constructor(...args: any[]) {
        args[optionsAt] = { ...args[optionsAt], prefix: 'ticket-it' };
        super(...args);
      }
    };
  return {
    ...actual,
    Queue: prefixed(actual.Queue, 1),
    QueueEvents: prefixed(actual.QueueEvents, 1),
    Worker: prefixed(actual.Worker, 2),
  };
});

const SECOND = 1000;

interface Mail { to: string; subject: string; html: string; text: string; replyTo?: string }

describe.skipIf(!env.enabled)('ticket notifications (PostgreSQL + Redis)', () => {
  async function load() {
    const [db, redis, tenant, issues, requests, bulk, workflow, processor, queues, issueRoutes, requestRoutes,
      notificationRoutes, emailRoutes, sendgrid, fastify, jwt] = await Promise.all([
      import('../../src/config/database.js'),
      import('../../src/config/redis.js'),
      import('../../src/services/tenant.js'),
      import('../../src/services/issues.js'),
      import('../../src/services/requests.js'),
      import('../../src/services/bulk.js'),
      import('../../src/services/workflow.js'),
      import('../../src/jobs/processors/ticketNotifications.js'),
      import('../../src/jobs/ticketNotificationQueue.js'),
      import('../../src/routes/issues.js'),
      import('../../src/routes/requests.js'),
      import('../../src/routes/notifications.js'),
      import('../../src/routes/email.js'),
      import('@sendgrid/mail'),
      import('fastify'),
      import('@fastify/jwt'),
    ]);
    return {
      pool: db.pool, redis: redis.redis, tenantService: tenant.tenantService, issues: issues.issueService,
      requests: requests.requestService, executeBulk: bulk.executeBulk, workflow,
      processor, queues, queue: queues.getTicketNotificationQueue(),
      routes: {
        issues: issueRoutes.default, requests: requestRoutes.default,
        notifications: notificationRoutes.default, email: emailRoutes.default,
      },
      sendgrid: vi.mocked(sendgrid.default), Fastify: fastify.default, jwt: jwt.default,
    };
  }

  let m: Awaited<ReturnType<typeof load>>;
  let app: import('fastify').FastifyInstance;
  const S = 'tenant_acme';
  const users: Record<string, string> = {};
  const groups: Record<string, string> = {};
  let catalogItem: string;
  let approvalItem: string;

  async function admin<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
    const client = new pg.Client({ connectionString: env.adminUrl });
    await client.connect();
    try {
      return await fn(client);
    } finally {
      await client.end();
    }
  }

  const sql = async (text: string, values: unknown[] = []) => (await m.pool.query(text, values)).rows;

  /** Wait until every queued notification has been processed. */
  async function settle() {
    const deadline = Date.now() + 30 * SECOND;
    let quiet = 0;
    while (quiet < 3) {
      await new Promise((r) => setTimeout(r, 120));
      const counts = await m.queue.getJobCounts('waiting', 'active', 'delayed', 'prioritized', 'paused');
      quiet = Object.values(counts).every((n) => n === 0) ? quiet + 1 : 0;
      if (Date.now() > deadline) throw new Error(`Queue did not drain: ${JSON.stringify(counts)}`);
    }
  }

  const mails = (): Mail[] => m.sendgrid.send.mock.calls.map((c) => c[0] as unknown as Mail);
  const nameOf = (address: string) => address.split('@')[0];

  async function reset() {
    await settle();
    m.sendgrid.send.mockClear();
    slackPosts.length = 0;
    await sql(`DELETE FROM ${S}.notification_deliveries`);
    await sql(`DELETE FROM ${S}.notifications`);
  }

  /** "who:event" for every in-app notification, and who was emailed. */
  async function outcome() {
    await settle();
    const rows = await sql(
      `SELECT u.name, n.event_type FROM ${S}.notifications n JOIN ${S}.users u ON u.id = n.user_id`
    );
    return {
      inApp: rows.map((r) => `${r.name}:${r.event_type}`).sort(),
      emailed: mails().map((x) => nameOf(x.to)).sort(),
    };
  }

  /** Both channels reach exactly these people, once each. */
  async function expectTold(expected: string[]) {
    const got = await outcome();
    expect(got.inApp).toEqual([...expected].sort());
    expect(got.emailed).toEqual(expected.map((e) => e.split(':')[0]).sort());
  }

  async function addUser(name: string, role: string) {
    users[name] = (await sql(
      `INSERT INTO ${S}.users (email, name, status) VALUES ($1, $2, 'active') RETURNING id`,
      [`${name}@acme.test`, name]
    ))[0].id;
    await sql(`INSERT INTO ${S}.user_roles (user_id, role_id) SELECT $1, id FROM ${S}.roles WHERE name = $2`,
      [users[name], role]);
  }

  async function addGroup(name: string, members: string[]) {
    groups[name] = (await sql(`INSERT INTO ${S}.groups (name) VALUES ($1) RETURNING id`, [name]))[0].id;
    for (const member of members) {
      await sql(`INSERT INTO ${S}.group_members (group_id, user_id) VALUES ($1, $2)`, [groups[name], users[member]]);
    }
  }

  const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, user: string, payload?: object) =>
    app.inject({
      method,
      url: `/v1${url}`,
      payload,
      headers: {
        authorization: `Bearer ${app.jwt.sign({
          userId: users[user], tenantId: 't', tenantSlug: 'acme', email: `${user}@acme.test`, roles: [],
        })}`,
      },
    });

  const inbound = (from: string, subject: string, textBody: string) =>
    app.inject({
      method: 'POST',
      url: '/v1/email/webhook/inbound/acme',
      headers: { 'x-inbound-webhook-secret': 'inbound-fixture-secret' },
      payload: { from: `${from}@acme.test`, to: 'help@acme.test', subject, textBody },
    });

  const newIssue = (extra: Record<string, unknown> = {}, reporter = 'requester') =>
    m.issues.create('acme', { title: 'Printer on fire', ...extra }, users[reporter]);

  /** An issue raised by `requester`, assigned to agent1, with its creation mail already drained. */
  async function assignedIssue() {
    const issue = await newIssue({ assignedTo: users.agent1 });
    await reset();
    return issue;
  }

  beforeAll(async () => {
    await admin((c) => c.query(`CREATE DATABASE ${env.database}`));
    execFileSync('npx', ['tsx', 'src/migrations/run.ts'], {
      cwd: path.resolve(__dirname, '../..'),
      env: { ...process.env, JWT_SECRET: 'integration-test-secret-at-least-32-characters' },
      stdio: 'pipe',
    });
    m = await load();
    await m.redis.flushdb();
    await m.queue.obliterate({ force: true });
    m.processor.startTicketNotificationWorker();

    // The product's own path for a first tenant and account.
    await m.tenantService.create({
      name: 'Acme', slug: 'acme', adminEmail: 'admin@acme.test', adminName: 'admin',
      adminPassword: 'Passw0rd!Passw0rd',
    });
    users.admin = (await sql(`SELECT id FROM ${S}.users WHERE email = 'admin@acme.test'`))[0].id;
    for (const name of ['requester', 'onlooker']) await addUser(name, 'requester');
    for (const name of ['agent1', 'agent2', 'agent3', 'watcher']) await addUser(name, 'agent');
    await addUser('manager', 'manager');
    await addGroup('ops', ['agent1', 'agent2']);
    await addGroup('approvers', ['manager']);

    catalogItem = (await sql(
      `INSERT INTO ${S}.catalog_items (name, fulfillment_group_id, approval_required)
       VALUES ('Laptop', $1, false) RETURNING id`, [groups.ops]
    ))[0].id;
    approvalItem = (await sql(
      `INSERT INTO ${S}.catalog_items (name, fulfillment_group_id, approval_required, approval_group_id)
       VALUES ('Server', $1, true, $2) RETURNING id`, [groups.ops, groups.approvers]
    ))[0].id;
    await sql(`INSERT INTO ${S}.email_configs (name, email_address, provider, is_active, spam_filter_enabled)
               VALUES ('Help', 'help@acme.test', 'smtp', true, false)`);

    app = m.Fastify();
    await app.register(m.jwt, { secret: 'integration-test-secret-at-least-32-characters' });
    await app.register(m.routes.issues, { prefix: '/v1/issues' });
    await app.register(m.routes.requests, { prefix: '/v1/requests' });
    await app.register(m.routes.notifications, { prefix: '/v1/notifications' });
    await app.register(m.routes.email, { prefix: '/v1/email' });
    await app.ready();
    await reset();
  }, 180 * SECOND);

  afterAll(async () => {
    if (m) {
      await m.processor.stopTicketNotificationWorker();
      await m.queue.obliterate({ force: true });
      await m.queues.closeTicketNotificationQueue();
      await app?.close();
      await m.redis.quit();
      await m.pool.end();
    }
    await admin((c) => c.query(`DROP DATABASE IF EXISTS ${env.database} WITH (FORCE)`));
  }, 60 * SECOND);

  beforeEach(async () => {
    await reset();
  });

  describe('created', () => {
    it('confirms to the requester and tells the assigned group', async () => {
      const issue = await newIssue({ assignedGroup: groups.ops });
      await expectTold(['requester:issue.created', 'agent1:issue.assigned', 'agent2:issue.assigned']);
      const mail = mails().find((x) => x.to === 'requester@acme.test')!;
      expect(mail.subject).toBe(`[${issue.issue_number}] New Issue: ${issue.issue_number}`);
      expect(mail.replyTo).toBe('help@acme.test');
    });

    it('tells an individual assignee instead of the group, and a requester in that group once', async () => {
      await newIssue({ assignedTo: users.agent3, assignedGroup: groups.ops });
      await expectTold(['requester:issue.created', 'agent3:issue.assigned']);
      await reset();
      await newIssue({ assignedGroup: groups.ops }, 'agent1');
      await expectTold(['agent1:issue.created', 'agent2:issue.assigned']);
    });

    it('covers requests, including the approvers', async () => {
      await m.requests.create('acme', { catalogItemId: approvalItem, formData: {} }, users.requester);
      await expectTold([
        'requester:request.submitted', 'agent1:request.assigned', 'agent2:request.assigned',
        'manager:approval.pending',
      ]);
    });
  });

  describe('assigned or reassigned', () => {
    it('tells the new assignee, or the group when there is none, never the person assigning', async () => {
      const issue = await newIssue({}, 'admin');
      await reset();

      await m.issues.assign('acme', issue.id, users.agent1, null, users.admin);
      await expectTold(['agent1:issue.assigned']);
      await reset();

      await m.issues.assign('acme', issue.id, users.agent1, null, users.admin);
      await expectTold([]);

      await m.issues.update('acme', issue.id, { assignedTo: users.agent2 }, users.admin);
      await expectTold(['agent2:issue.assigned']);
      await reset();

      await m.issues.assign('acme', issue.id, null, groups.ops, users.agent1);
      await expectTold(['agent2:issue.assigned']);
      await reset();

      await m.issues.assign('acme', issue.id, users.agent3, null, users.agent3);
      await expectTold([]);
    });

    it('covers requests and workflow assignment', async () => {
      const request = await m.requests.create('acme', { catalogItemId: catalogItem, formData: {} }, users.requester);
      await reset();
      await m.requests.assign('acme', request.id, users.agent3, users.admin);
      await expectTold(['agent3:request.assigned']);
      await reset();

      const issue = await newIssue();
      await reset();
      const result = await m.workflow.workflowService.executeWorkflowAction(
        'acme', { action_type: 'assign_to_user', parameters: { userId: users.agent1 }, order: 1 },
        'issue', issue.id, issue as unknown as Record<string, unknown>
      );
      expect(result.success).toBe(true);
      await expectTold(['agent1:issue.assigned']);
    });
  });

  describe('comments', () => {
    it('sends a public comment to requester, assignee and watchers, once each, without the author', async () => {
      const issue = await assignedIssue();
      for (const who of ['watcher', 'agent1', 'requester', 'onlooker']) {
        expect((await call('POST', `/issues/${issue.id}/watch`, who)).statusCode).toBe(200);
      }
      await m.issues.addComment('acme', issue.id, 'Have you tried water?', users.agent1);
      // onlooker has only the requester role and the issue is not theirs, so the watch tells them nothing.
      await expectTold(['requester:issue.commented', 'watcher:issue.commented']);
      for (const mail of mails()) expect(mail.text).toContain('Have you tried water?');
    });

    it('keeps internal comment text away from requesters on every channel', async () => {
      await sql(
        `INSERT INTO ${S}.notification_channels (name, type, config, is_default) VALUES ('Slack', 'slack', $1, true)`,
        [JSON.stringify({ botToken: 'xoxb-test', defaultChannel: '#everyone' })]
      );
      try {
        const issue = await assignedIssue();
        for (const who of ['watcher', 'onlooker', 'requester']) await call('POST', `/issues/${issue.id}/watch`, who);
        await m.issues.addComment('acme', issue.id, 'SECRET: user is difficult', users.agent2, true);

        await expectTold(['agent1:issue.internal_comment', 'watcher:issue.internal_comment']);
        // Slack goes to the same two people directly, never to a shared channel.
        expect(slackPosts.map((p) => p.channel).sort()).toEqual(['U:agent1', 'U:watcher']);
        const toRequesters = [
          ...mails().filter((x) => ['requester@acme.test', 'onlooker@acme.test'].includes(x.to)),
          ...slackPosts.filter((p) => /requester|onlooker/.test(p.channel)),
          ...await sql(`SELECT * FROM ${S}.notifications WHERE user_id = ANY($1::uuid[])`,
            [[users.requester, users.onlooker]]),
        ];
        expect(toRequesters).toEqual([]);
      } finally {
        await sql(`DELETE FROM ${S}.notification_channels WHERE type = 'slack'`);
      }
    });

    it('posts to a Slack webhook without any comment text', async () => {
      const posts: string[] = [];
      const hook = createServer((req, res) => {
        let data = '';
        req.on('data', (chunk) => (data += chunk));
        req.on('end', () => {
          posts.push(JSON.parse(data).text);
          res.end('ok');
        });
      });
      await new Promise<void>((resolve) => hook.listen(0, '127.0.0.1', resolve));
      const webhookUrl = `http://127.0.0.1:${(hook.address() as { port: number }).port}/hook`;
      await sql(
        `INSERT INTO ${S}.notification_channels (name, type, config, is_default) VALUES ('Slack', 'slack', $1, true)`,
        [JSON.stringify({ webhookUrl })]
      );
      try {
        const issue = await assignedIssue();
        posts.length = 0;
        await call('POST', `/issues/${issue.id}/watch`, 'watcher');
        await m.issues.addComment('acme', issue.id, 'SECRET internal detail', users.agent2, true);
        await settle();
        await m.issues.addComment('acme', issue.id, 'public reply text', users.agent1);
        await settle();

        const tag = `[${issue.issue_number}] Printer on fire`;
        expect(posts).toEqual([
          `${tag} has a new internal note (for agent1, watcher)`,
          `${tag} has a new comment (for requester, watcher)`,
        ]);
      } finally {
        await sql(`DELETE FROM ${S}.notification_channels WHERE type = 'slack'`);
        hook.close();
      }
    });

    it('covers comments added by a workflow', async () => {
      const issue = await assignedIssue();
      const result = await m.workflow.workflowService.executeWorkflowAction(
        'acme', { action_type: 'add_comment', parameters: { content: 'Auto reply' }, order: 1 },
        'issue', issue.id, issue as unknown as Record<string, unknown>
      );
      expect(result).toEqual({ success: true });
      await expectTold(['requester:issue.commented', 'agent1:issue.commented']);
    });

    it('covers request comments', async () => {
      const request = await m.requests.create('acme', { catalogItemId: catalogItem, formData: {} }, users.requester);
      await m.requests.assign('acme', request.id, users.agent3, users.admin);
      for (const who of ['watcher', 'onlooker']) await call('POST', `/requests/${request.id}/watch`, who);
      await reset();
      await m.requests.addComment('acme', request.id, 'Ordered', users.agent3);
      // Watching someone else's request does not reach a requester-only account.
      await expectTold(['requester:request.commented', 'watcher:request.commented']);
      await reset();
      await m.requests.addComment('acme', request.id, 'Budget is tight', users.admin, true);
      await expectTold(['agent3:request.internal_comment', 'watcher:request.internal_comment']);
    });
  });

  describe('resolved, completed, cancelled or reopened', () => {
    it('tells requester and watchers about issue resolution and reopening', async () => {
      const issue = await assignedIssue();
      await call('POST', `/issues/${issue.id}/watch`, 'watcher');

      await m.issues.resolve('acme', issue.id, 'fixed', 'Extinguished', users.agent1);
      await expectTold(['requester:issue.resolved', 'watcher:issue.resolved']);
      await reset();

      await m.issues.changeStatus('acme', issue.id, 'in_progress', users.watcher, 'Reopened');
      await expectTold(['requester:issue.reopened']);
      await reset();

      await m.issues.close('acme', issue.id, users.agent1);
      await expectTold(['requester:issue.closed', 'watcher:issue.closed']);
    });

    it('tells them about completed and cancelled requests', async () => {
      const make = async () => {
        const r = await m.requests.create('acme', { catalogItemId: catalogItem, formData: {} }, users.requester);
        await call('POST', `/requests/${r.id}/watch`, 'watcher');
        return r;
      };
      const done = await make();
      await m.requests.startWork('acme', done.id, users.agent1);
      await reset();
      await m.requests.complete('acme', done.id, users.agent1);
      await expectTold(['requester:request.completed', 'watcher:request.completed']);

      const dropped = await make();
      await reset();
      await m.requests.cancel('acme', dropped.id, 'No longer needed', users.requester);
      await expectTold(['watcher:request.cancelled']);
    });
  });

  describe('approved or rejected', () => {
    it.each(['approve', 'reject'] as const)('tells the requester after %s', async (decision) => {
      const request = await m.requests.create('acme', { catalogItemId: approvalItem, formData: {} }, users.requester);
      const [approval] = await sql(`SELECT id FROM ${S}.request_approvals WHERE request_id = $1`, [request.id]);
      await reset();
      await m.requests[decision]('acme', request.id, approval.id, 'ok', users.manager);
      await expectTold([`requester:request.${decision === 'approve' ? 'approved' : 'rejected'}`]);
    });
  });

  describe('preferences', () => {
    it('stops the delivery a user switched off, per event and channel', async () => {
      const listed = (await call('GET', '/notifications/preferences', 'requester')).json();
      const email = listed.channels.find((c: { type: string }) => c.type === 'email');
      expect(Object.keys(email).sort()).toEqual(['id', 'is_default', 'name', 'type']);
      const set = (enabled: boolean) => call('PUT', '/notifications/preferences', 'requester',
        { eventType: 'issue.commented', channelId: email.id, enabled });

      const issue = await assignedIssue();
      expect((await set(false)).statusCode).toBe(200);
      await m.issues.addComment('acme', issue.id, 'quiet one', users.agent1);
      expect(await outcome()).toEqual({ inApp: ['requester:issue.commented'], emailed: [] });
      await reset();

      await set(true);
      await m.issues.addComment('acme', issue.id, 'loud one', users.agent1);
      await expectTold(['requester:issue.commented']);
    });
  });

  describe('watching', () => {
    it('can be switched on and off, needs read access, and stops when access is lost', async () => {
      const issue = await assignedIssue();
      const url = `/issues/${issue.id}/watch`;
      expect((await call('POST', url, 'watcher')).json()).toEqual({ watching: true, watcherCount: 1 });
      expect((await call('POST', url, 'watcher')).json()).toEqual({ watching: true, watcherCount: 1 });
      expect((await call('POST', `/issues/${issue.id}/unwatch`, 'watcher')).json()).toEqual({ watching: false, watcherCount: 0 });
      expect((await call('GET', url, 'watcher')).json().watching).toBe(false);
      await call('POST', url, 'watcher');
      expect((await call('DELETE', url, 'watcher')).json()).toEqual({ watching: false, watcherCount: 0 });
      expect((await call('POST', '/issues/00000000-0000-0000-0000-000000000000/watch', 'watcher')).statusCode).toBe(404);

      await addUser('leaver', 'agent');
      await addUser('nobody', 'agent');
      await sql(`DELETE FROM ${S}.user_roles WHERE user_id = $1`, [users.nobody]);
      expect((await call('POST', url, 'nobody')).statusCode).toBe(403);

      expect((await call('POST', url, 'leaver')).statusCode).toBe(200);
      await sql(`DELETE FROM ${S}.user_roles WHERE user_id = $1`, [users.leaver]);
      await m.issues.addComment('acme', issue.id, 'after they left', users.agent1);
      await expectTold(['requester:issue.commented']);
    });
  });

  describe('transactions and bulk changes', () => {
    it('sends nothing when the transaction rolls back', async () => {
      await sql(`CREATE FUNCTION ${S}.fail() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$ LANGUAGE plpgsql`);
      await sql(`CREATE TRIGGER fail BEFORE INSERT ON ${S}.request_status_history
                 FOR EACH ROW EXECUTE FUNCTION ${S}.fail()`);
      try {
        await expect(
          m.requests.create('acme', { catalogItemId: approvalItem, formData: {} }, users.requester)
        ).rejects.toThrow('boom');
      } finally {
        await sql(`DROP TRIGGER fail ON ${S}.request_status_history`);
      }
      const issue = await newIssue();
      await reset();
      await expect(m.executeBulk({ tenantSlug: 'acme', userId: users.admin }, 'issues', 'assign', {
        ids: [issue.id, '00000000-0000-0000-0000-000000000000'], assignedTo: users.agent1,
      })).rejects.toThrow();
      await expectTold([]);
    });

    it('sends one summary for 100 issues assigned at once', async () => {
      const ids = (await sql(
        `INSERT INTO ${S}.issues (issue_number, title, status, priority, reporter_id)
         SELECT 'ISS-' || (90000 + g), 'Bulk ' || g, 'new', 'low', $1 FROM generate_series(1, 100) g RETURNING id`,
        [users.requester]
      )).map((r) => r.id);
      await m.executeBulk({ tenantSlug: 'acme', userId: users.admin }, 'issues', 'assign',
        { ids, assignedTo: users.agent1 });
      await expectTold(['agent1:issue.assigned']);
      const [mail] = mails();
      expect(mail.subject).toBe('100 issues assigned to you');
      expect(mail.text).toContain('ISS-90100 Bulk 100');
      expect(mail.replyTo).toBeUndefined();
      await reset();

      await m.executeBulk({ tenantSlug: 'acme', userId: users.admin }, 'issues', 'status',
        { ids, status: 'resolved' });
      await expectTold(['requester:issue.resolved']);
    });

    it('retries a failed email without repeating what was already delivered', async () => {
      const issue = await newIssue();
      await reset();
      m.sendgrid.send.mockRejectedValueOnce(new Error('SendGrid is down'));
      await m.issues.assign('acme', issue.id, users.agent1, null, users.admin);
      await outcome();
      // First attempt failed, the retry delivered it.
      expect(mails().map((x) => x.to)).toEqual(['agent1@acme.test', 'agent1@acme.test']);
      expect((await outcome()).inApp).toEqual(['agent1:issue.assigned']);
      const statuses = await sql(`SELECT status FROM ${S}.notification_deliveries ORDER BY created_at`);
      expect(statuses.map((d) => d.status)).toEqual(['failed', 'sent']);
    });
  });

  describe('replies by email', () => {
    it('adds a reply to the right issue and tells the others', async () => {
      const other = await newIssue();
      const issue = await assignedIssue();
      await m.issues.addComment('acme', issue.id, 'Is it still burning?', users.agent1);
      await settle();
      const sent = mails().find((x) => x.to === 'requester@acme.test')!;
      await reset();

      const reply = await inbound('requester', `Re: ${sent.subject}`, 'Yes\n\nOn Tue, Help wrote:\n> Is it still burning?');
      expect(reply.json()).toMatchObject({ action: 'added_comment', issueNumber: issue.issue_number });
      const comments = await sql(`SELECT content, is_internal, user_id FROM ${S}.issue_comments WHERE issue_id = $1
                                  ORDER BY created_at DESC`, [issue.id]);
      expect(comments[0]).toMatchObject({ is_internal: false, user_id: users.requester });
      expect(await sql(`SELECT 1 FROM ${S}.issue_comments WHERE issue_id = $1`, [other.id])).toEqual([]);
      await expectTold(['agent1:issue.commented']);
    });

    it('keeps a reply to an internal note internal', async () => {
      const issue = await assignedIssue();
      await m.issues.addComment('acme', issue.id, 'internal question', users.agent2, true);
      await settle();
      const sent = mails().find((x) => x.to === 'agent1@acme.test')!;
      expect(sent.subject).toContain(`[${issue.issue_number}] [Internal note]`);
      await reset();

      await inbound('agent1', `RE: ${sent.subject}`, 'internal answer');
      const [latest] = await sql(`SELECT is_internal FROM ${S}.issue_comments WHERE issue_id = $1
                                  ORDER BY created_at DESC LIMIT 1`, [issue.id]);
      expect(latest.is_internal).toBe(true);
      // Told: nobody who raised the ticket. agent1 wrote it, and no staff watch it.
      await expectTold([]);
    });

    it('accepts the form posts SendGrid and Mailgun send', async () => {
      const issue = await assignedIssue();
      const subject = `Re: [${issue.issue_number}] New Comment`;
      const boundary = 'xYzBoundary';
      const part = (name: string, value: string) =>
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
      const sendgrid = await app.inject({
        method: 'POST',
        url: '/v1/email/webhook/sendgrid/acme',
        headers: {
          'content-type': `multipart/form-data; boundary=${boundary}`,
          'x-sendgrid-webhook-secret': 'sendgrid-fixture-secret',
        },
        payload: part('from', 'Rita <requester@acme.test>') + part('to', 'Help <help@acme.test>')
          + part('subject', subject) + part('text', 'from sendgrid') + `--${boundary}--\r\n`,
      });
      expect(sendgrid.json()).toMatchObject({ action: 'added_comment' });

      const timestamp = String(Math.floor(Date.now() / 1000));
      const token = 'fixture-token';
      const signature = createHmac('sha256', 'mailgun-fixture-key').update(timestamp + token).digest('hex');
      const mailgun = await app.inject({
        method: 'POST',
        url: '/v1/email/webhook/mailgun/acme',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: new URLSearchParams({
          sender: 'requester@acme.test', recipient: 'help@acme.test', subject, 'body-plain': 'from mailgun',
          timestamp, token, signature,
        }).toString(),
      });
      expect(mailgun.json()).toMatchObject({ action: 'added_comment' });

      const rows = await sql(`SELECT user_id FROM ${S}.issue_comments WHERE issue_id = $1`, [issue.id]);
      expect(rows).toEqual([{ user_id: users.requester }, { user_id: users.requester }]);
    });

    it('adds a reply to a request notification to that request', async () => {
      const request = await m.requests.create('acme', { catalogItemId: catalogItem, formData: {} }, users.requester);
      await settle();
      const sent = mails().find((x) => x.to === 'requester@acme.test')!;
      const reply = await inbound('requester', `Re: ${sent.subject}`, 'Please make it silver');
      expect(reply.json()).toMatchObject({ action: 'added_comment' });
      const rows = await sql(`SELECT content FROM ${S}.request_comments WHERE request_id = $1`, [request.id]);
      expect(rows[0].content).toContain('Please make it silver');
    });
  });
});
