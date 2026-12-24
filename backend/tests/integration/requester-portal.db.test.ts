import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import websocket from '@fastify/websocket';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import type Redis from 'ioredis';

/**
 * The requester portal against a real PostgreSQL and Redis: two requesters, one agent and one
 * manager in a tenant, and a requester in a second tenant.
 *
 * Skipped unless given throwaway servers, the same two variables as the on-call suite (CI sets
 * them through scripts/test-local.py). It creates and drops its own database, so the database
 * named in the URL may be empty. It uses Redis database 15:
 *   ONCALL_IT_DATABASE_URL=postgres://postgres@127.0.0.1:<port>/postgres
 *   ONCALL_IT_REDIS_URL=redis://127.0.0.1:<port>
 */
const env = vi.hoisted(() => {
  const server = process.env.ONCALL_IT_DATABASE_URL;
  const redis = process.env.ONCALL_IT_REDIS_URL;
  const database = `portal_it_${process.pid}_${Date.now()}`;
  const uploads = `${process.env.TMPDIR || '/tmp'}/${database}_uploads`;
  if (server && redis) {
    const url = new URL(server);
    url.pathname = `/${database}`;
    process.env.DATABASE_URL = url.toString();
    // A Redis database of its own, so that emptying the queue afterwards removes nobody else's jobs.
    const cache = new URL(redis);
    cache.pathname = '/15';
    process.env.REDIS_URL = cache.toString();
    process.env.LOG_LEVEL = 'fatal';
    process.env.LOCAL_STORAGE_DIR = uploads;
  }
  return { server, database, uploads, enabled: Boolean(server && redis) };
});
vi.unmock('../../src/config/redis.js');

type Actor = 'alice' | 'bob' | 'agent' | 'manager' | 'outsider';

describe.skipIf(!env.enabled)('requester self-service portal', () => {
  const app = Fastify();
  const suffix = randomUUID().slice(0, 8);
  const home = `portal-${suffix}`;
  const away = `portal-other-${suffix}`;
  let pool: Pool;
  let redis: Redis;
  let schema: string;
  const ids = {} as Record<Actor, string>;
  const tokens = {} as Record<Actor, string>;
  let item: string;
  let approvalItem: string;
  let approverGroup: string;
  /** Alice's issue, which the agent works on, and Bob's. */
  let issue: { id: string; issue_number: string; priority: string };
  let bobIssue: { id: string };
  let request: { id: string; request_number: string };
  let agentFile: string;
  let internalComment: string;

  const call = (
    who: Actor,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    payload?: object,
  ) => app.inject({ method, url: `/v1${url}`, payload, headers: { authorization: `Bearer ${tokens[who]}` } });

  const upload = (who: Actor, type: string, id: string, name = 'screenshot.png') => {
    const boundary = 'portaltest';
    return app.inject({
      method: 'POST',
      url: `/v1/attachments/${type}/${id}`,
      headers: {
        authorization: `Bearer ${tokens[who]}`,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload: `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: image/png\r\n\r\nPNG\r\n--${boundary}--\r\n`,
    });
  };

  /** Statements that cannot run inside the database they create or drop. */
  const server = async (sql: string) => {
    const client = new pg.Client({ connectionString: env.server });
    await client.connect();
    try {
      await client.query(sql);
    } finally {
      await client.end();
    }
  };

  beforeAll(async () => {
    // A database of its own, set up by the repository's migration runner from empty.
    await server(`CREATE DATABASE ${env.database}`);
    execFileSync('npx', ['tsx', 'src/migrations/run.ts'], {
      cwd: path.resolve(__dirname, '../..'),
      env: { ...process.env, JWT_SECRET: 'integration-test-secret-at-least-32-characters' },
      stdio: 'pipe',
    });
    ({ pool } = await import('../../src/config/database.js'));
    ({ redis } = await import('../../src/config/redis.js'));
    await app.register(jwt, { secret: randomUUID() });
    await app.register(websocket);
    await app.register((await import('../../src/middleware/validation.js')).validationPlugin);
    const mount = async (module: Promise<{ default: unknown }>, prefix: string) =>
      app.register((await module).default as Parameters<typeof app.register>[0], { prefix });
    await mount(import('../../src/routes/issues.js'), '/v1/issues');
    await mount(import('../../src/routes/requests.js'), '/v1/requests');
    await mount(import('../../src/routes/attachments.js'), '/v1/attachments');
    await mount(import('../../src/routes/search.js'), '/v1/search');
    await mount(import('../../src/routes/portal.js'), '/v1/portal');
    await mount(import('../../src/routes/my-work.js'), '/v1/my-work');
    await mount(import('../../src/routes/knowledge.js'), '/v1/kb');
    await mount(import('../../src/routes/regulatory-sla.js'), '/v1/regulatory-sla');
    await mount(import('../../src/routes/ws.js'), '/v1/ws');
    await app.ready();

    const { tenantService } = await import('../../src/services/tenant.js');
    const workspace = async (slug: string) =>
      tenantService.create({
        name: slug,
        slug,
        adminName: 'Admin',
        adminEmail: `admin@${slug}.test`,
        adminPassword: randomUUID(),
      });
    const first = await workspace(home);
    const second = await workspace(away);
    schema = tenantService.getSchemaName(home);

    const user = async (who: Actor, role: string, slug: string, tenantId: string) => {
      const s = tenantService.getSchemaName(slug);
      ids[who] = (
        await pool.query(
          `INSERT INTO ${s}.users (name, email, status) VALUES ($1, $2, 'active') RETURNING id`,
          [who, `${who}@${slug}.test`],
        )
      ).rows[0].id;
      await pool.query(
        `INSERT INTO ${s}.user_roles (user_id, role_id) SELECT $1, id FROM ${s}.roles WHERE name = $2`,
        [ids[who], role],
      );
      tokens[who] = app.jwt.sign({ userId: ids[who], tenantSlug: slug, tenantId, roles: [role] });
    };
    await user('alice', 'requester', home, first.id);
    await user('bob', 'requester', home, first.id);
    await user('agent', 'agent', home, first.id);
    await user('manager', 'manager', home, first.id);
    await user('outsider', 'requester', away, second.id);

    approverGroup = (await pool.query(`INSERT INTO ${schema}.groups (name) VALUES ('Approvers') RETURNING id`))
      .rows[0].id;
    await pool.query(`INSERT INTO ${schema}.group_members (group_id, user_id) VALUES ($1, $2)`, [
      approverGroup,
      ids.manager,
    ]);
    const catalog = async (name: string, group: string | null) =>
      (
        await pool.query(
          `INSERT INTO ${schema}.catalog_items (name, approval_required, approval_group_id)
           VALUES ($1, $2, $3) RETURNING id`,
          [name, Boolean(group), group],
        )
      ).rows[0].id;
    item = await catalog('New laptop', null);
    approvalItem = await catalog('Admin access', approverGroup);
  }, 120_000);

  afterAll(async () => {
    await app.close();
    // No worker runs here, so the notification jobs raised above would otherwise stay queued.
    const queues = await import('../../src/jobs/ticketNotificationQueue.js');
    await queues.getTicketNotificationQueue().obliterate({ force: true });
    await queues.closeTicketNotificationQueue();
    await pool?.end();
    redis?.disconnect();
    await server(`DROP DATABASE IF EXISTS ${env.database} WITH (FORCE)`);
    rmSync(env.uploads, { recursive: true, force: true });
  });

  it('lets a requester raise an issue with a screenshot and order from the catalog', async () => {
    const raised = await call('alice', 'POST', '/issues', { title: 'Laptop will not start' });
    expect(raised.statusCode, raised.body).toBe(201);
    issue = raised.json();
    const file = await upload('alice', 'issue', issue.id);
    expect(file.statusCode, file.body).toBe(200);

    const ordered = await call('alice', 'POST', '/requests', { catalogItemId: item, formData: {} });
    expect(ordered.statusCode, ordered.body).toBe(201);
    request = ordered.json();

    bobIssue = (await call('bob', 'POST', '/issues', { title: 'Bob cannot print' })).json();

    const assigned = await call('alice', 'POST', '/issues', { title: 'Assign it to me', assignedTo: ids.agent });
    expect(assigned.statusCode).toBe(403);
  });

  it('keeps staff access as it was: the agent works the ticket, with notes and time', async () => {
    const list = await call('agent', 'GET', '/issues?per_page=100');
    expect(list.json().data.map((i: { id: string }) => i.id)).toEqual(
      expect.arrayContaining([issue.id, bobIssue.id]),
    );
    expect((await call('manager', 'POST', `/issues/${issue.id}/assign`, { assignedTo: ids.agent })).statusCode).toBe(200);
    const note = await call('agent', 'POST', `/issues/${issue.id}/comments`, {
      content: 'SECRET internal diagnosis',
      isInternal: true,
    });
    expect(note.statusCode, note.body).toBe(201);
    internalComment = note.json().id;
    expect(
      (await call('agent', 'POST', `/issues/${issue.id}/comments`, { content: 'Which model is it?' })).statusCode,
    ).toBe(201);
    expect(
      (await call('agent', 'POST', `/issues/${issue.id}/worklogs`, { timeSpent: 5, description: 'SECRET work' }))
        .statusCode,
    ).toBe(201);
    agentFile = (await upload('agent', 'issue', issue.id, 'agent-notes.png')).json().id;
    expect(agentFile).toBeTruthy();
    expect((await call('manager', 'GET', `/issues/${bobIssue.id}`)).statusCode).toBe(200);

    expect(
      (await call('agent', 'POST', `/requests/${request.id}/comments`, { content: 'SECRET request note', isInternal: true }))
        .statusCode,
    ).toBe(201);
  });

  it('never shows internal comments or worklogs to the requester, warm cache included', async () => {
    for (const url of [`/issues/${issue.id}/comments`, `/requests/${request.id}/comments`]) {
      const staff = await call('agent', 'GET', url);
      expect(staff.body).toContain('SECRET');
      for (let read = 0; read < 2; read++) {
        const mine = await call('alice', 'GET', url);
        expect(mine.statusCode, mine.body).toBe(200);
        expect(mine.body).not.toContain('SECRET');
      }
    }
    expect((await call('agent', 'GET', `/issues/${issue.id}/worklogs`)).body).toContain('SECRET work');
    const worklogs = await call('alice', 'GET', `/issues/${issue.id}/worklogs`);
    expect(worklogs.statusCode).toBe(403);
    expect(worklogs.body).not.toContain('SECRET');
    for (const url of [`/issues/${issue.id}`, `/issues/${issue.id}/history`, `/issues/${issue.id}/import-history`]) {
      const mine = await call('alice', 'GET', url);
      expect(mine.statusCode, mine.body).toBe(200);
      expect(mine.body).not.toContain('SECRET');
    }
    expect((await upload('alice', 'comment', internalComment)).statusCode).toBe(404);
    expect((await call('alice', 'GET', `/attachments/comment/${internalComment}`)).statusCode).toBe(404);
  });

  it('answers 404 for another person or another tenant on every record path', async () => {
    const paths: Array<['GET' | 'POST' | 'PUT' | 'DELETE', () => string, object?]> = [
      ['GET', () => `/issues/${issue.id}`],
      ['GET', () => `/issues/${issue.issue_number}`],
      ['GET', () => `/issues/${issue.id}/comments`],
      ['POST', () => `/issues/${issue.id}/comments`, { content: 'let me in' }],
      ['GET', () => `/issues/${issue.id}/worklogs`],
      ['POST', () => `/issues/${issue.id}/worklogs`, { timeSpent: 1, description: 'x' }],
      ['GET', () => `/issues/${issue.id}/history`],
      ['GET', () => `/issues/${issue.id}/import-history`],
      ['GET', () => `/issues/${issue.id}/problem`],
      ['GET', () => `/issues/${issue.id}/watchers`],
      ['POST', () => `/issues/${issue.id}/watch`],
      ['PUT', () => `/issues/${issue.id}`, { priority: 'critical' }],
      ['POST', () => `/issues/${issue.id}/assign`, { assignedTo: ids.bob }],
      ['POST', () => `/issues/${issue.id}/close`],
      ['POST', () => `/issues/${issue.id}/reopen`],
      ['GET', () => `/attachments/issue/${issue.id}`],
      ['GET', () => `/attachments/file/${agentFile}`],
      ['GET', () => `/attachments/file/${agentFile}/download`],
      ['GET', () => `/attachments/file/${agentFile}/view-url`],
      ['DELETE', () => `/attachments/file/${agentFile}`],
      ['GET', () => `/requests/${request.id}`],
      ['GET', () => `/requests/${request.request_number}`],
      ['GET', () => `/requests/${request.id}/comments`],
      ['POST', () => `/requests/${request.id}/comments`, { content: 'let me in' }],
      ['GET', () => `/requests/${request.id}/history`],
      ['GET', () => `/requests/${request.id}/import-history`],
      ['GET', () => `/requests/${request.id}/approvals`],
      ['GET', () => `/requests/${request.id}/watchers`],
      ['PUT', () => `/requests/${request.id}`, { priority: 'critical' }],
      ['POST', () => `/requests/${request.id}/cancel`, { reason: 'x' }],
      ['POST', () => `/requests/${request.id}/reopen`],
      ['GET', () => `/attachments/request/${request.id}`],
    ];
    for (const who of ['bob', 'outsider'] as const) {
      for (const [method, url, payload] of paths) {
        const response = await call(who, method, url(), payload);
        expect(response.statusCode, `${who} ${method} ${url()} ${response.body}`).toBe(404);
        expect(response.body).not.toContain('Laptop');
      }
      expect((await upload(who, 'issue', issue.id)).statusCode).toBe(404);
      expect((await upload(who, 'request', request.id)).statusCode).toBe(404);
      const file = { entityType: 'issue', entityId: issue.id, filename: 'x.png', mimeType: 'image/png', fileSize: 1 };
      for (const [url, payload] of [
        ['/attachments/upload-url', file],
        ['/attachments/confirm-upload', { ...file, storageKey: 'x' }],
      ] as const) {
        const response = await call(who, 'POST', url, payload);
        // The record error, not an unknown route, which would also be a 404.
        expect(response.statusCode, `${who} ${url} ${response.body}`).toBe(404);
        expect(response.body).toContain(`Issue with id '${issue.id}' not found`);
      }
    }
  });

  it('filters lists, filters and search to the caller', async () => {
    const own = async (who: Actor, url: string) => {
      const response = await call(who, 'GET', url);
      expect(response.statusCode, response.body).toBe(200);
      return response.json().data.map((r: { id: string }) => r.id);
    };
    // Warm the staff list first: the requester's answer must not come from it.
    await own('agent', '/issues');
    expect(await own('alice', '/issues')).toEqual([issue.id]);
    expect(await own('bob', `/issues?reporter_id=${ids.alice}`)).toEqual([bobIssue.id]);
    expect(await own('alice', '/issues/my')).toEqual([issue.id]);
    expect(await own('agent', '/issues/my')).toEqual([]);
    expect(await own('bob', '/requests')).toEqual([]);
    expect(await own('bob', `/requests?requester_id=${ids.alice}`)).toEqual([]);
    expect(await own('bob', '/requests/my')).toEqual([]);
    expect(await own('bob', '/requests/assigned')).toEqual([]);
    expect(await own('alice', '/requests/my')).toEqual([request.id]);
    expect(await own('outsider', '/issues')).toEqual([]);

    const found = async (who: Actor) =>
      (await call(who, 'GET', '/search?q=laptop&types=issue')).json().results.map((r: { id: string }) => r.id);
    expect(await found('agent')).toEqual([issue.id]);
    expect(await found('alice')).toEqual([issue.id]);
    expect(await found('bob')).toEqual([]);
    expect(await found('outsider')).toEqual([]);
    const suggested = await call('bob', 'GET', '/search/suggest?q=lapt');
    expect(suggested.statusCode, suggested.body).toBe(200);
    expect(suggested.json().records).toEqual([]);
    expect((await call('alice', 'GET', '/search/suggest?q=lapt')).json().records).toHaveLength(1);
  });

  it('lets the requester reply and attach, but not touch priority, assignee or SLA', async () => {
    const reply = await call('alice', 'POST', `/issues/${issue.id}/comments`, { content: 'It is a T14' });
    expect(reply.statusCode, reply.body).toBe(201);
    expect((await call('alice', 'POST', `/requests/${request.id}/comments`, { content: 'Thanks' })).statusCode).toBe(201);
    expect(
      (await call('alice', 'POST', `/issues/${issue.id}/comments`, { content: 'hide', isInternal: true })).statusCode,
    ).toBe(403);

    for (const [method, url, payload] of [
      ['PUT', `/issues/${issue.id}`, { priority: 'critical' }],
      ['PUT', `/issues/${issue.id}`, { urgency: 'immediate' }],
      ['POST', `/issues/${issue.id}/assign`, { assignedTo: ids.alice }],
      ['POST', `/issues/${issue.id}/status`, { status: 'resolved' }],
      ['POST', `/issues/${issue.id}/escalate`, {}],
      ['PUT', `/requests/${request.id}`, { priority: 'critical' }],
      ['POST', `/requests/${request.id}/assign`, { assignedTo: ids.alice }],
      ['POST', `/regulatory-sla/incidents/${issue.id}/classify`, {}],
    ] as const) {
      const response = await call('alice', method, url, payload);
      expect(response.statusCode, `${method} ${url} ${response.body}`).toBe(403);
    }
    expect((await call('alice', 'GET', '/regulatory-sla/frameworks')).statusCode).toBe(403);
    expect((await call('agent', 'GET', '/regulatory-sla/frameworks')).statusCode).toBe(200);
    expect((await call('agent', 'GET', `/issues/${issue.id}`)).json().priority).toBe(issue.priority);

    // Someone who may only reply can remove their own file, never staff's.
    expect((await call('alice', 'DELETE', `/attachments/file/${agentFile}`)).statusCode).toBe(403);
    const mine = (await upload('alice', 'issue', issue.id, 'mistake.png')).json().id;
    expect((await call('alice', 'DELETE', `/attachments/file/${mine}`)).statusCode).toBe(200);
  });

  it('lists issues and requests together, newest activity first, a page at a time', async () => {
    const page = async (who: Actor, query: string) => (await call(who, 'GET', `/portal/items?${query}`)).json();
    await call('agent', 'POST', `/issues/${issue.id}/comments`, { content: 'Bring it to the desk' });
    let mine = await page('alice', 'state=open');
    expect(mine.data.map((r: { type: string; id: string }) => `${r.type}:${r.id}`)).toEqual([
      `issue:${issue.id}`,
      `request:${request.id}`,
    ]);
    await call('alice', 'POST', `/requests/${request.id}/comments`, { content: 'Any news?' });
    mine = await page('alice', 'state=open');
    expect(mine.data[0].id).toBe(request.id);

    const first = await page('alice', 'state=open&per_page=1&page=1');
    const next = await page('alice', 'state=open&per_page=1&page=2');
    expect([first.data[0].id, next.data[0].id]).toEqual([request.id, issue.id]);
    expect(first.pagination).toMatchObject({ total: 2, totalPages: 2 });
    expect((await page('alice', 'state=open&q=LAPTOP+WILL')).data.map((r: { id: string }) => r.id)).toEqual([issue.id]);
    expect((await page('bob', 'state=open')).data.map((r: { id: string }) => r.id)).toEqual([bobIssue.id]);
    expect((await page('outsider', 'state=open')).data).toEqual([]);
    expect((await page('agent', 'state=open')).data).toEqual([]);
    expect((await page('alice', 'state=closed')).data).toEqual([]);
  });

  it('shows a request to the person it was raised for', async () => {
    const forBob = await call('alice', 'POST', '/requests', {
      catalogItemId: item,
      formData: {},
      requestedForId: ids.bob,
    });
    expect(forBob.statusCode, forBob.body).toBe(201);
    const id = forBob.json().id;
    expect((await call('bob', 'GET', `/requests/${id}`)).statusCode).toBe(200);
    expect((await call('bob', 'GET', '/requests/my')).json().data.map((r: { id: string }) => r.id)).toEqual([id]);
    expect((await call('outsider', 'GET', `/requests/${id}`)).statusCode).toBe(404);
  });

  it('cancels and reopens the requester’s own tickets', async () => {
    const cancelled = await call('alice', 'POST', `/issues/${issue.id}/close`);
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    expect(cancelled.json().status).toBe('closed');
    expect((await call('alice', 'GET', `/issues/${issue.id}/history`)).body).toContain('Cancelled by requester');
    const closed = (await call('alice', 'GET', '/portal/items?state=closed')).json().data;
    expect(closed.map((r: { id: string }) => r.id)).toContain(issue.id);
    const reopened = await call('alice', 'POST', `/issues/${issue.id}/reopen`);
    expect(reopened.json().status).toBe('in_progress');

    const second = (await call('alice', 'POST', '/requests', { catalogItemId: approvalItem, formData: {} })).json();
    const stopped = await call('alice', 'POST', `/requests/${second.id}/cancel`, { reason: 'Changed my mind' });
    expect(stopped.json().status, stopped.body).toBe('cancelled');
    const again = await call('alice', 'POST', `/requests/${second.id}/reopen`);
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().status).toBe('pending_approval');
    const waiting = (await call('manager', 'GET', '/requests/pending-approvals')).json().data;
    expect(waiting.filter((a: { request_id: string }) => a.request_id === second.id)).toHaveLength(1);
    expect((await call('alice', 'POST', `/requests/${second.id}/reopen`)).statusCode).toBe(400);
  });

  it('lets an approver with only the requester role decide what is assigned to them', async () => {
    await pool.query(
      `INSERT INTO ${schema}.role_permissions (role_id, permission_id)
       SELECT r.id, p.id FROM ${schema}.roles r, ${schema}.permissions p
       WHERE r.name = 'requester' AND p.resource = 'approvals' ON CONFLICT DO NOTHING`,
    );
    // Permissions are cached per account for a few minutes.
    await redis.del(`permissions:${home}:${ids.bob}`);
    await pool.query(`INSERT INTO ${schema}.group_members (group_id, user_id) VALUES ($1, $2)`, [
      approverGroup,
      ids.bob,
    ]);
    const wanted = (await call('alice', 'POST', '/requests', { catalogItemId: approvalItem, formData: {} })).json();
    const waiting = (await call('bob', 'GET', '/requests/pending-approvals')).json().data;
    const approval = waiting.find((a: { request_id: string }) => a.request_id === wanted.id);
    expect(approval).toBeTruthy();
    // Deciding is allowed, reading the rest of someone else's request is not.
    expect((await call('bob', 'GET', `/requests/${wanted.id}`)).statusCode).toBe(404);
    const decided = await call('bob', 'POST', `/requests/${wanted.id}/approvals/${approval.id}/approve`, {});
    expect(decided.statusCode, decided.body).toBe(200);
    expect((await call('bob', 'POST', `/requests/${request.id}/approvals/${approval.id}/approve`, {})).statusCode).toBe(404);
  });

  it('hides another person’s linked incident on a knowledge article and in my work', async () => {
    const article = (
      await pool.query(
        `INSERT INTO ${schema}.kb_articles (article_number, title, slug, content, status, visibility, related_issue_id, author_id)
         VALUES ('KB-1', 'Printing', 'printing', 'Turn it off and on', 'published', 'public', $1, $2) RETURNING id`,
        [bobIssue.id, ids.agent],
      )
    ).rows[0].id;
    expect((await call('agent', 'GET', `/kb/${article}`)).body).toContain('Bob cannot print');
    expect((await call('alice', 'GET', `/kb/${article}`)).body).not.toContain('Bob cannot print');
    expect((await call('bob', 'GET', `/kb/${article}`)).body).toContain('Bob cannot print');

    await pool.query(`UPDATE ${schema}.issues SET assigned_to = $1 WHERE id = $2`, [ids.alice, bobIssue.id]);
    const work = await call('alice', 'GET', '/my-work');
    expect(work.statusCode, work.body).toBe(200);
    expect(work.body).not.toContain('Bob cannot print');
    await pool.query(`UPDATE ${schema}.issues SET assigned_to = NULL WHERE id = $1`, [bobIssue.id]);
  });

  it('delivers live updates to a requester for their own tickets only', async () => {
    const { realtimeBridge } = await import('../../src/lib/websocket/realtime-bridge.js');
    // A real socket on a port the system picks.
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const open = async (who: Actor) => {
      const messages: Array<Record<string, unknown>> = [];
      const socket = new WebSocket(`${address.replace('http', 'ws')}/v1/ws?token=${tokens[who]}`);
      socket.addEventListener('message', (event) => messages.push(JSON.parse(String(event.data))));
      await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true });
        socket.addEventListener('error', reject, { once: true });
      });
      return { socket, messages };
    };
    const until = async (check: () => boolean) => {
      for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
      expect(check()).toBe(true);
    };
    const bob = await open('bob');
    const agent = await open('agent');
    for (const channel of [`issue:${issue.id}`, `request:${request.id}`, 'change']) {
      const before = bob.messages.length;
      bob.socket.send(JSON.stringify({ type: 'subscribe', channel }));
      await until(() => bob.messages.length > before);
      expect(bob.messages.at(-1), channel).toEqual({ type: 'error', message: 'Record not found' });
    }
    for (const connection of [bob, agent]) {
      connection.socket.send(JSON.stringify({ type: 'subscribe', channel: 'issue' }));
      await until(() => connection.messages.some((m) => m.type === 'subscribed'));
    }
    for (const id of [issue.id, bobIssue.id]) {
      await realtimeBridge.publish({
        tenantSlug: home, entityType: 'issue', entityId: id, action: 'updated', timestamp: new Date().toISOString(),
      });
    }
    const seen = (c: { messages: Array<Record<string, unknown>> }) =>
      c.messages.filter((m) => m.type === 'event').map((m) => (m.event as { entityId: string }).entityId);
    await until(() => seen(agent).length === 2 && seen(bob).length >= 1);
    await new Promise((r) => setTimeout(r, 200));
    expect(seen(bob)).toEqual([bobIssue.id]);
    bob.socket.close();
    agent.socket.close();
  });

  it('refuses an email reply to a ticket the sender has no access to', async () => {
    const { emailInboundService } = await import('../../src/services/email-inbound.js');
    await pool.query(
      `INSERT INTO ${schema}.email_configs (name, email_address, provider, is_active, spam_filter_enabled)
       VALUES ('Help', $1, 'smtp', true, false)`,
      [`help@${home}.test`],
    );
    const reply = (from: Actor, number: string) =>
      emailInboundService.processInboundEmail(
        home,
        { from: `${from}@${home}.test`, to: `help@${home}.test`, subject: `Re: [${number}] news`, textBody: `from ${from}` },
        `help@${home}.test`,
      );
    for (const number of [issue.issue_number, request.request_number]) {
      expect((await reply('bob', number)).action, number).toBe('rejected');
      expect((await reply('alice', number)).action, number).toBe('added_comment');
      expect((await reply('agent', number)).action, number).toBe('added_comment');
    }
    const thread = await call('alice', 'GET', `/issues/${issue.id}/comments`);
    expect(thread.body).toContain('from alice');
    expect(thread.body).not.toContain('from bob');
  });

  it('keeps internal files and worklogs from a requester even if their role may update', async () => {
    await pool.query(
      `INSERT INTO ${schema}.role_permissions (role_id, permission_id)
       SELECT r.id, p.id FROM ${schema}.roles r, ${schema}.permissions p
       WHERE r.name = 'requester' AND p.resource = 'issues' AND p.action = 'update' ON CONFLICT DO NOTHING`,
    );
    await redis.del(`permissions:${home}:${ids.alice}`);
    await pool.query(
      `UPDATE ${schema}.attachments SET metadata = '{"legacyImport":{"internal":true}}' WHERE id = $1`,
      [agentFile],
    );
    await redis.del(`cache:${home}:storage:attachment:${agentFile}`, `cache:${home}:storage:entity:issue:${issue.id}`);
    expect((await call('agent', 'GET', `/attachments/issue/${issue.id}`)).body).toContain('agent-notes.png');
    expect((await call('alice', 'GET', `/attachments/issue/${issue.id}`)).body).not.toContain('agent-notes.png');
    expect((await call('alice', 'GET', `/attachments/file/${agentFile}`)).statusCode).toBe(404);
    expect((await call('alice', 'GET', `/issues/${issue.id}/comments`)).body).not.toContain('SECRET');
    expect((await call('alice', 'GET', `/issues/${issue.id}/worklogs`)).statusCode).toBe(403);
  });

  it('upgrades a tenant that existed before the permission did', async () => {
    const { migration060RequesterPortal } = await import('../../src/migrations/060_requester_portal.js');
    await pool.query(`DELETE FROM ${schema}.permissions WHERE action = 'comment'`);
    await migration060RequesterPortal(pool);
    await migration060RequesterPortal(pool);
    const granted = await pool.query(
      `SELECT r.name || ' ' || p.resource AS grant FROM ${schema}.role_permissions rp
       JOIN ${schema}.roles r ON r.id = rp.role_id JOIN ${schema}.permissions p ON p.id = rp.permission_id
       WHERE p.action = 'comment' ORDER BY 1`,
    );
    expect(granted.rows.map((r) => r.grant)).toEqual(
      ['admin', 'agent', 'manager', 'requester'].flatMap((role) => [`${role} issues`, `${role} requests`]),
    );
  });
});
