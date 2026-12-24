/**
 * Administration over HTTP against a real database and Redis: API keys, outbound
 * webhooks, third-party integrations, roles and the background job queues.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { servicesAvailable, startStack, type Stack } from '../../helpers/stack.js';
import { createFactories, type Actor } from '../../helpers/factories.js';

vi.unmock('../../../src/config/redis.js');

// Nothing here may leave the machine: what would be sent to a third party is recorded instead.
const outbound = vi.hoisted(() => ({
  calls: [] as Array<{ url: string; method?: string }>,
  status: 200,
}));
vi.mock('../../../src/utils/public-webhook.js', () => ({
  requestPublicWebhook: async (url: string, options: { method?: string }) => {
    outbound.calls.push({ url, method: options.method });
    return new Response(outbound.status === 204 ? null : '{}', { status: outbound.status });
  },
}));

const MISSING = '00000000-0000-4000-8000-000000000000';
// A public address literal, so registering it needs no DNS lookup.
const HOOK = 'http://93.184.216.34/hook';

describe.skipIf(!servicesAvailable)('administration routes', () => {
  let stack: Stack;
  let make: ReturnType<typeof createFactories>;
  let admin: Actor, agent: Actor;
  const schema = 'tenant_acme';

  beforeAll(async () => {
    stack = await startStack('administration');
    make = createFactories(stack);
    ({ admin } = await make.tenant('acme'));
    agent = await make.user(admin, 'agent');
  }, 180_000);

  afterAll(async () => {
    vi.unstubAllGlobals();
    await stack?.close();
  }, 60_000);

  describe('API keys', () => {
    let key: string;
    let id: string;

    it('are issued once, listed without their hash, edited, checked and revoked', async () => {
      const created = await make.ok(admin, 'POST', '/integrations/api-keys', {
        name: 'Monitoring',
        description: 'Read only',
        permissions: ['issues:read'],
        rateLimit: 100,
        expiresAt: '2040-01-01T00:00:00.000Z',
        ipWhitelist: ['192.0.2.1'],
      });
      key = created.key;
      id = created.data.id;
      expect(key.length).toBeGreaterThan(20);
      expect(created.data).not.toHaveProperty('key_hash');

      const listed = await make.ok(admin, 'GET', '/integrations/api-keys');
      expect(listed.data.map((row: { id: string }) => row.id)).toEqual([id]);
      expect(JSON.stringify(listed)).not.toContain('key_hash');
      expect((await make.ok(admin, 'GET', `/integrations/api-keys/${id}`)).data.name).toBe('Monitoring');

      expect((await make.ok(admin, 'POST', '/integrations/api-keys/validate', { key })).data.valid).toBe(true);
      expect((await make.ok(admin, 'POST', '/integrations/api-keys/validate', { key: 'nope' })).data.valid).toBe(false);
      const [used] = await stack.sql<{ usage_count: number }>(`SELECT usage_count FROM ${schema}.api_keys WHERE id = $1`, [id]);
      expect(Number(used.usage_count)).toBe(1);

      const updated = await make.ok(admin, 'PATCH', `/integrations/api-keys/${id}`, {
        name: 'Monitoring (old)',
        description: null,
        permissions: [],
        rateLimit: 5,
        isActive: false,
        expiresAt: null,
        ipWhitelist: [],
      });
      expect(updated.data).toMatchObject({ name: 'Monitoring (old)', is_active: false });
      // A switched-off key no longer validates.
      expect((await make.ok(admin, 'POST', '/integrations/api-keys/validate', { key })).data.valid).toBe(false);
      await make.ok(admin, 'PATCH', `/integrations/api-keys/${id}`, { isActive: true, expiresAt: '2041-01-01T00:00:00.000Z' });
    });

    // KNOWN DEFECT: src/routes/integrations.ts POST /api-keys/validate returns the stored row,
    // including key_hash, which every other API key route strips.
    it.fails('does not return the stored hash when a key is checked', async () => {
      const checked = await make.ok(admin, 'POST', '/integrations/api-keys/validate', { key });
      expect(checked.data.apiKey).not.toHaveProperty('key_hash');
    });

    it('are 404 once deleted and out of reach without the permission', async () => {
      expect((await make.api(admin, 'DELETE', `/integrations/api-keys/${id}`)).statusCode).toBe(204);
      expect((await make.api(admin, 'GET', `/integrations/api-keys/${id}`)).statusCode).toBe(404);
      expect((await make.api(admin, 'DELETE', `/integrations/api-keys/${id}`)).statusCode).toBe(404);
      expect((await make.api(admin, 'PATCH', `/integrations/api-keys/${MISSING}`, { name: 'x' })).statusCode).toBe(404);
      expect((await make.api(agent, 'GET', '/integrations/api-keys')).statusCode).toBe(403);
    });
  });

  describe('webhooks', () => {
    it('are registered, tested, inspected, edited and removed without exposing the secret', async () => {
      const created = await make.ok(admin, 'POST', '/integrations/webhooks', {
        name: 'Ticket feed',
        description: 'New issues',
        url: HOOK,
        secret: 'sign-me',
        events: ['issue.created'],
        filters: { priority: 'high' },
        retryCount: 2,
        retryDelay: 30,
        timeout: 10,
        customHeaders: { 'x-team': 'ops' },
      });
      const id = created.data.id;
      const base = `/integrations/webhooks/${id}`;

      const listed = await make.ok(admin, 'GET', '/integrations/webhooks');
      expect(listed.data.map((row: { id: string }) => row.id)).toEqual([id]);
      expect(JSON.stringify(listed)).not.toContain('sign-me');
      expect((await make.ok(admin, 'GET', base)).data.url).toBe(HOOK);

      outbound.calls.length = 0;
      outbound.status = 200;
      expect((await make.ok(admin, 'POST', `${base}/test`)).data).toEqual({ success: true, status: 200 });
      expect(outbound.calls).toEqual([expect.objectContaining({ url: HOOK, method: 'POST' })]);
      outbound.status = 500;
      expect((await make.ok(admin, 'POST', `${base}/test`)).data).toEqual({ success: false, status: 500 });
      outbound.status = 200;

      const deliveries = await make.ok(admin, 'GET', `${base}/deliveries?status=failed&page=1&limit=10`);
      expect(deliveries.meta.limit).toBe(10);
      for (const query of ['status=weird', 'page=0', 'limit=500']) {
        expect((await make.api(admin, 'GET', `${base}/deliveries?${query}`)).statusCode, query).toBe(400);
      }

      const updated = await make.ok(admin, 'PATCH', base, {
        name: 'Ticket feed v2',
        description: null,
        url: 'http://93.184.216.34/v2',
        events: ['issue.created', 'issue.updated'],
        filters: {},
        isActive: false,
        retryCount: 0,
        retryDelay: 60,
        timeout: 20,
      });
      expect(updated.data).toMatchObject({ name: 'Ticket feed v2', is_active: false });

      const internal = await make.api(admin, 'PATCH', base, { url: 'http://127.0.0.1/steal' });
      expect(internal.statusCode).toBe(400);
      expect((await make.ok(admin, 'GET', base)).data.url).toBe('http://93.184.216.34/v2');

      expect((await make.api(admin, 'DELETE', base)).statusCode).toBe(204);
      expect((await make.api(admin, 'GET', base)).statusCode).toBe(404);
    });

    it('answer 404 for an unknown webhook', async () => {
      const unknown = `/integrations/webhooks/${MISSING}`;
      expect((await make.api(admin, 'GET', `${unknown}/deliveries`)).statusCode).toBe(404);
      expect((await make.api(admin, 'PATCH', unknown, { name: 'Ghost' })).statusCode).toBe(404);
      expect((await make.api(admin, 'DELETE', unknown)).statusCode).toBe(404);
      expect((await make.ok(admin, 'POST', `${unknown}/test`)).data.success).toBe(false);
      expect((await make.api(agent, 'GET', '/integrations/webhooks')).statusCode).toBe(403);
    });
  });

  describe('integrations', () => {
    /**
     * KNOWN DEFECT: src/services/integrations.ts writes and reads columns (description, credentials,
     * sync_*, field_mappings, created_by, connection_status, last_error) that no migration adds to
     * the table from 003_catalog_requests.ts, so POST /integrations and POST /integrations/:id/test
     * fail on every install. Rows used below are inserted with the columns that do exist.
     */
    const seed = async (name: string, type: string, config: object = {}) => {
      const [row] = await stack.sql<{ id: string }>(
        `INSERT INTO ${schema}.integrations (name, type, config) VALUES ($1, $2, $3) RETURNING id`,
        [name, type, JSON.stringify(config)]
      );
      await stack.flushCache();
      return row.id;
    };

    it.fails('creates an integration from the documented fields', async () => {
      await make.ok(admin, 'POST', '/integrations', {
        name: 'Chat',
        type: 'slack',
        description: 'Alerts',
        config: { channel: '#ops' },
        credentials: { botToken: 'stored-bot-token' },
        syncEnabled: true,
        syncInterval: 15,
        syncDirection: 'outbound',
        fieldMappings: { title: 'text' },
      });
    });

    it('lists, reads and deletes without returning secrets from the configuration', async () => {
      const id = await seed('Chat', 'slack', { channel: '#ops', botToken: 'stored-bot-token' });
      for (const url of ['/integrations', `/integrations/${id}`]) {
        const body = JSON.stringify(await make.ok(admin, 'GET', url));
        expect(body).toContain('Chat');
        expect(body).not.toContain('stored-bot-token');
      }
      const logs = await make.ok(admin, 'GET', `/integrations/${id}/logs?limit=5`);
      expect(logs).toEqual({ data: [], meta: { total: 0, limit: 5 } });

      expect((await make.api(admin, 'DELETE', `/integrations/${id}`)).statusCode).toBe(204);
      expect((await make.api(admin, 'GET', `/integrations/${id}`)).statusCode).toBe(404);
      expect((await make.api(admin, 'DELETE', `/integrations/${id}`)).statusCode).toBe(404);
      expect((await make.api(admin, 'GET', `/integrations/${id}/logs`)).statusCode).toBe(404);
      expect((await make.api(agent, 'GET', '/integrations')).statusCode).toBe(403);
    });

    const providers = [
      ['slack', { botToken: 'xoxb-ok' }, 'https://slack.com/api/auth.test'],
      ['teams', { webhookUrl: HOOK }, HOOK],
      ['jira', { baseUrl: 'https://jira.example.test', email: 'a@b.test', apiToken: 't' }, 'jira.example.test'],
      ['pagerduty', { apiKey: 'k' }, 'https://api.pagerduty.com/abilities'],
      ['servicenow', { instanceUrl: 'https://snow.example.test', username: 'u', password: 'p' }, 'snow.example.test'],
      ['webhook', { url: HOOK }, HOOK],
    ] as const;

    it.each(providers)('contacts the %s provider with the stored settings', async (type, config, expected) => {
      const id = await seed(`Good ${type}`, type, config);
      outbound.calls.length = 0;
      const fetchMock = vi.fn(async (url: string) => {
        outbound.calls.push({ url });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      });
      vi.stubGlobal('fetch', fetchMock);
      await make.api(admin, 'POST', `/integrations/${id}/test`);
      vi.unstubAllGlobals();
      expect(outbound.calls.map((call) => call.url).join(' ')).toContain(expected);
    });

    it.each(providers)('copes with a %s provider that refuses the connection', async (type, config) => {
      const id = await seed(`Bad ${type}`, type, config);
      outbound.status = 503;
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: false, error: 'invalid_auth' }), { status: 401 })));
      const response = await make.api(admin, 'POST', `/integrations/${id}/test`);
      vi.unstubAllGlobals();
      outbound.status = 200;
      expect(response.body).not.toContain('"success":true');
    });

    it('contacts nobody when a setting is missing', async () => {
      outbound.calls.length = 0;
      for (const type of ['slack', 'teams', 'jira', 'pagerduty', 'servicenow', 'webhook', 'email']) {
        const id = await seed(`Empty ${type}`, type);
        const response = await make.api(admin, 'POST', `/integrations/${id}/test`);
        expect(response.body, type).not.toContain('"success":true');
      }
      expect((await make.ok(admin, 'POST', `/integrations/${MISSING}/test`)).data.success).toBe(false);
      expect(outbound.calls).toEqual([]);
    });

    // KNOWN DEFECT: see the note above; recording the outcome of the test fails.
    it.fails('reports the outcome of a connection test', async () => {
      const id = await seed('Hook', 'webhook', { url: HOOK });
      const result = await make.ok(admin, 'POST', `/integrations/${id}/test`);
      expect(result.data).toEqual({ success: true });
    });
  });

  describe('roles', () => {
    const permissionIds = async () =>
      (await make.ok(admin, 'GET', '/roles/permissions')).data.map((permission: { id: string }) => permission.id);

    it('are created with permissions, read back, edited and deleted', async () => {
      const [first, second] = await permissionIds();
      const role = await make.ok(admin, 'POST', '/roles', {
        name: 'auditor',
        displayName: 'Auditor',
        description: 'Reads things',
        permissionIds: [first],
      });
      const read = await make.ok(admin, 'GET', `/roles/${role.id}`);
      expect(read.permissions.map((permission: { id: string }) => permission.id)).toEqual([first]);
      const listed = await make.ok(admin, 'GET', '/roles');
      expect(listed.data.map((row: { name: string }) => row.name)).toContain('auditor');

      await make.ok(admin, 'PUT', `/roles/${role.id}`, {
        displayName: 'Internal auditor',
        description: 'Reads more',
        permissionIds: [second],
      });
      const changed = await make.ok(admin, 'GET', `/roles/${role.id}`);
      expect(changed).toMatchObject({ display_name: 'Internal auditor', description: 'Reads more' });
      expect(changed.permissions.map((permission: { id: string }) => permission.id)).toEqual([second]);
      await make.ok(admin, 'PUT', `/roles/${role.id}`, { permissionIds: [] });
      expect((await make.ok(admin, 'GET', `/roles/${role.id}`)).permissions).toEqual([]);

      expect((await make.api(admin, 'DELETE', `/roles/${role.id}`)).statusCode).toBe(204);
      expect((await make.api(admin, 'GET', `/roles/${role.id}`)).statusCode).toBe(404);
    });

    it('protect the built-in roles and refuse duplicates and unknown ids', async () => {
      const listed = await make.ok(admin, 'GET', '/roles');
      const builtIn = listed.data.find((row: { name: string }) => row.name === 'agent');
      expect((await make.api(admin, 'DELETE', `/roles/${builtIn.id}`)).statusCode).toBe(400);
      expect((await make.api(admin, 'PUT', `/roles/${MISSING}`, { displayName: 'Ghost' })).statusCode).toBe(404);
      expect((await make.api(admin, 'DELETE', `/roles/${MISSING}`)).statusCode).toBe(404);
      expect((await make.api(agent, 'POST', '/roles', { name: 'sneaky', displayName: 'Sneaky' })).statusCode).toBe(403);
    });
  });

  // KNOWN DEFECT: src/routes/roles.ts POST / does not check for an existing name, so the
  // unique constraint surfaces as a 500 instead of a conflict.
  it.fails('answers a duplicate role name with a conflict', async () => {
    const response = await make.api(admin, 'POST', '/roles', { name: 'agent', displayName: 'Another agent' });
    expect(response.statusCode).toBe(409);
  });

  describe('background jobs', () => {
    let jobId: string;

    beforeAll(async () => {
      const { notificationQueue } = await import('../../../src/jobs/queues.js');
      const job = await notificationQueue.add('send', { tenantSlug: 'acme' }, { delay: 3_600_000 });
      jobId = String(job.id);
    });

    it('shows a workspace its own job and nobody else’s', async () => {
      const job = await make.ok(admin, 'GET', `/jobs/queues/notifications/jobs/${jobId}`);
      expect(job).toMatchObject({ id: jobId, name: 'send', state: 'delayed' });
      expect((await make.api(admin, 'POST', `/jobs/queues/notifications/jobs/${jobId}/retry`)).statusCode).toBe(409);
      const other = await make.tenant('globex');
      expect((await make.api(other.admin, 'GET', `/jobs/queues/notifications/jobs/${jobId}`)).statusCode).toBe(404);
      expect((await make.api(admin, 'GET', `/jobs/queues/nothing/jobs/${jobId}`)).statusCode).toBe(404);
    }, 60_000);

    it('keeps queue operations for the deployment operator', async () => {
      expect((await make.api(admin, 'GET', '/jobs/queues')).statusCode).toBe(403);
      const { config } = await import('../../../src/config/index.js');
      const claims = stack.app.jwt.decode<{ tenantId: string; userId: string }>(admin.token)!;
      config.deploymentOperators.push(`${claims.tenantId}:${claims.userId}`.toLowerCase());

      const all = await make.ok(admin, 'GET', '/jobs/queues');
      expect(JSON.stringify(all)).toContain('notifications');
      expect((await make.ok(admin, 'GET', '/jobs/scheduler')).tasks).toBeDefined();

      const queue = await make.ok(admin, 'GET', '/jobs/queues/notifications');
      expect(queue.jobs.delayed.map((job: { id: string }) => job.id)).toContain(jobId);

      await make.ok(admin, 'POST', '/jobs/queues/notifications/pause');
      expect((await make.ok(admin, 'GET', '/jobs/queues/notifications')).paused).toBe(true);
      await make.ok(admin, 'POST', '/jobs/queues/notifications/resume');
      expect((await make.ok(admin, 'GET', '/jobs/queues/notifications')).paused).toBe(false);

      expect(await make.ok(admin, 'DELETE', '/jobs/queues/notifications/failed')).toMatchObject({ removedCount: 0 });
      expect(await make.ok(admin, 'POST', '/jobs/queues/notifications/retry-failed')).toMatchObject({ retriedCount: 0 });
      expect((await make.api(admin, 'POST', '/jobs/scheduler/no-such-task/trigger')).statusCode).toBe(400);

      for (const [method, url] of [
        ['GET', '/jobs/queues/nothing'],
        ['POST', '/jobs/queues/nothing/pause'],
        ['POST', '/jobs/queues/nothing/resume'],
        ['DELETE', '/jobs/queues/nothing/failed'],
        ['POST', '/jobs/queues/nothing/retry-failed'],
      ] as const) {
        expect((await make.api(admin, method, url)).statusCode, url).toBe(404);
      }
      config.deploymentOperators.length = 0;
    });
  });
});
