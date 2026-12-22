import { randomBytes, randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import jwt from '@fastify/jwt';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Provider } from '../../src/services/assistant/settings.js';

vi.unmock('../../src/config/redis.js');
const dbUrl = process.env.RELEASE_TEST_DATABASE_URL;
const redisUrl = process.env.RELEASE_TEST_REDIS_URL;

function toolResponse(provider: Provider, title: string) {
  const name = 'workspace_action';
  const input = { operation: 'POST /v1/issues', body: { title, priority: 'medium' } };
  const fn = { name, arguments: JSON.stringify(input) };
  switch (provider) {
    case 'openai': return { output: [{ type: 'function_call', ...fn, call_id: 'issue1' }] };
    case 'anthropic': return { content: [{ type: 'tool_use', id: 'issue1', name, input }] };
    case 'openrouter': return { choices: [{ message: { role: 'assistant', content: null,
      tool_calls: [{ id: 'issue1', type: 'function', function: fn }] } }] };
  }
}

describe.skipIf(!dbUrl || !redisUrl)('assistant persistence on PostgreSQL and Redis', () => {
  const app = Fastify({ requestIdHeader: 'x-request-id' });
  const slug = 'assistant-test-' + randomUUID().slice(0, 8);
  const schema = 'tenant_' + slug.replaceAll('-', '_');
  const auth = (token: string) => ({ authorization: 'Bearer ' + token });
  let owner: string, peer: string, ownerId: string, peerId: string, tenantId: string;
  let pool: typeof import('../../src/config/database.js').pool;
  let redis: typeof import('../../src/config/redis.js').redis;

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', dbUrl!);
    vi.stubEnv('REDIS_URL', redisUrl!);
    vi.stubEnv('ENCRYPTION_KEY', randomBytes(32).toString('hex'));
    ({ pool } = await import('../../src/config/database.js'));
    ({ redis } = await import('../../src/config/redis.js'));
    expect(await redis.ping()).toBe('PONG');
    await app.register(cookie);
    await app.register(jwt, { secret: randomBytes(32).toString('hex') });
    await app.register((await import('../../src/middleware/validation.js')).validationPlugin);
    const { ActionCatalog } = await import('../../src/services/assistant/actions.js');
    const catalog = new ActionCatalog();
    catalog.observe(app);
    await (await import('../../src/routes/assistant.js')).registerAssistant(app, catalog);
    await app.register((await import('../../src/routes/auth.js')).default, { prefix: '/v1/auth' });
    await app.register((await import('../../src/routes/issues.js')).default, { prefix: '/v1/issues' });
    const registered = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: {
      tenantSlug: slug, tenantName: 'Assistant acceptance', adminName: 'Owner', adminEmail: 'owner@example.test', adminPassword: randomUUID(),
    } });
    expect(registered.statusCode).toBe(201);
    const first = registered.json();
    owner = first.accessToken;
    ownerId = first.user.id;
    tenantId = first.tenant.id;
    const joined = await app.inject({ method: 'POST', url: '/v1/auth/register',
      headers: { ...auth(owner), 'x-tenant-slug': slug }, payload: { name: 'Teammate', email: 'peer@example.test', password: randomUUID() } });
    expect(joined.statusCode).toBe(201);
    peer = joined.json().accessToken;
    peerId = joined.json().user.id;
  });

  afterEach(() => vi.unstubAllGlobals());
  afterAll(async () => {
    try {
      await app.close();
      if (tenantId) await (await import('../../src/services/tenant.js')).tenantService.delete(slug);
    } finally {
      await pool?.end();
      await redis?.quit();
      vi.unstubAllEnvs();
    }
  });

  it.each<Provider>(['openai', 'anthropic', 'openrouter'])('%s stores a private key and confirms one attributed incident', async provider => {
    const key = 'fixture-' + randomUUID();
    const model = 'test-model';
    const configured = await app.inject({ method: 'PUT', url: '/v1/assistant/settings', headers: auth(owner),
      payload: { provider, model, apiKey: key } });
    expect(configured.statusCode).toBe(200);
    expect(configured.json()).toMatchObject({ activeProvider: provider });
    expect(configured.body.includes(key)).toBe(false);
    const settings = await pool.query('SELECT providers FROM public.assistant_preferences WHERE tenant_id=$1 AND user_id=$2', [tenantId, ownerId]);
    const encrypted = settings.rows[0].providers[provider];
    expect(encrypted).toMatchObject({ model, ciphertext: expect.any(String) });
    expect(JSON.stringify(encrypted).includes(key)).toBe(false);
    const peerSettings = await app.inject({ url: '/v1/assistant/settings', headers: auth(peer) });
    expect(peerSettings.json().activeProvider).toBeNull();
    expect(peerSettings.json().providers.every((p: {configured: boolean}) => !p.configured)).toBe(true);

    const title = provider + ' acceptance incident ' + randomUUID();
    const prompt = 'Open an incident for the fixture service ' + randomUUID();
    const origins = { openai: 'https://api.openai.com/v1/responses', anthropic: 'https://api.anthropic.com/v1/messages',
      openrouter: 'https://openrouter.ai/api/v1/chat/completions' };
    const transport = vi.fn(async (url: string, options: RequestInit) => {
      expect(String(url)).toBe(origins[provider]);
      const headers = new Headers(options.headers);
      const sentKey = headers.get('authorization')?.replace(/^Bearer /, '') ?? headers.get('x-api-key');
      expect(sentKey === key).toBe(true);
      expect(String(options.body).includes(key)).toBe(false);
      return new Response(JSON.stringify(toolResponse(provider, title)), { headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', transport);
    const chat = await app.inject({ method: 'POST', url: '/v1/assistant/chat', headers: auth(owner),
      payload: { messages: [{ role: 'user', content: prompt }] } });
    expect(chat.statusCode).toBe(200);
    expect(transport).toHaveBeenCalledTimes(1);
    const proposal = chat.json().proposal;
    expect(proposal).toMatchObject({ method: 'POST', path: '/v1/issues', body: { title, priority: 'medium' } });
    const pendingKey = 'assistant:proposal:' + [tenantId, ownerId, proposal.id].join(':');
    expect(await redis.ttl(pendingKey)).toBeGreaterThan(0);
    const incidents = () => pool.query(`SELECT id,title,reporter_id FROM ${schema}.issues WHERE title=$1`, [title]);
    expect((await incidents()).rowCount).toBe(0);

    const url = '/v1/assistant/proposals/' + proposal.id + '/confirm';
    const confirm = (token: string, requestId: string) => app.inject({ method: 'POST', url, headers: { ...auth(token), 'x-request-id': requestId } });
    const denied = randomUUID(), approved = randomUUID(), replay = randomUUID();
    expect((await confirm(peer, denied)).statusCode).toBe(409);
    expect((await incidents()).rowCount).toBe(0);
    expect((await confirm(owner, approved)).statusCode).toBe(200);
    expect((await confirm(owner, replay)).statusCode).toBe(409);
    expect(await redis.exists(pendingKey)).toBe(0);
    const persisted = (await incidents()).rows;
    expect(persisted).toEqual([{ id: expect.any(String), title, reporter_id: ownerId }]);
    const retrieved = await app.inject({ url: '/v1/issues/' + persisted[0].id, headers: auth(owner) });
    expect(retrieved.statusCode).toBe(200);
    expect(retrieved.json().issue ?? retrieved.json()).toMatchObject({ title, reporter_id: ownerId });

    const logs = (await pool.query(`SELECT request_id,user_id,action,request_path,http_method,outcome,metadata,old_values,new_values
      FROM ${schema}.audit_logs WHERE entity_type='assistant_action' AND request_id=ANY($1::text[])`, [[denied,approved,replay]])).rows;
    expect(logs).toHaveLength(3);
    expect(logs).toEqual(expect.arrayContaining([
      expect.objectContaining({ request_id: denied, user_id: peerId, outcome: 'failure' }),
      expect.objectContaining({ request_id: approved, user_id: ownerId, action: 'approve', http_method: 'POST', request_path: '/v1/issues', outcome: 'success' }),
      expect.objectContaining({ request_id: replay, user_id: ownerId, outcome: 'failure' }),
    ]));
    for (const privateValue of [key, prompt, title]) expect(JSON.stringify(logs).includes(privateValue)).toBe(false);
    const disconnected = await app.inject({ method: 'DELETE', url: '/v1/assistant/settings/' + provider, headers: auth(owner) });
    expect(disconnected.json().activeProvider).toBeNull();
    expect((await pool.query('SELECT providers FROM public.assistant_preferences WHERE tenant_id=$1 AND user_id=$2', [tenantId,ownerId])).rows[0].providers).not.toHaveProperty(provider);
  });
});
