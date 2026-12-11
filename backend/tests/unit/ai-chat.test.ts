import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';

// The provider URLs asserted below are the defaults, whatever the shell has set.
vi.hoisted(() => {
  delete process.env.AI_ANTHROPIC_BASE_URL;
  delete process.env.AI_OPENAI_BASE_URL;
  delete process.env.AI_OPENROUTER_BASE_URL;
});

// An in-memory stand-in for the ai_provider_settings table.
const rows = new Map<string, Record<string, unknown>>();
const query = vi.fn(async (sql: string, params: unknown[] = []) => {
  const [userId, provider, model, apiKeyEncrypted, apiKeyLast4] = params as string[];
  if (sql.includes('INSERT INTO')) {
    rows.set(userId, { provider, model, api_key_encrypted: apiKeyEncrypted, api_key_last4: apiKeyLast4, updated_at: new Date() });
    return { rows: [rows.get(userId)] };
  }
  if (sql.includes('DELETE FROM')) {
    rows.delete(userId);
    return { rows: [] };
  }
  return { rows: rows.has(userId) ? [rows.get(userId)] : [] };
});
vi.mock('../../src/config/database.js', () => ({ pool: { query: (...a: [string, unknown[]]) => query(...a) } }));

// Permissions per user; the real auth middleware does the checks.
const permissions: Record<string, string[]> = {
  agent: ['issues:read', 'issues:create', 'issues:update', 'issues:delete', 'integrations:read'],
  viewer: ['issues:read'],
};
vi.mock('../../src/services/auth.js', () => ({
  authService: {
    getCachedPermissions: vi.fn(async (userId: string) => permissions[userId] ?? []),
    getUserPermissions: vi.fn(),
    cacheUserPermissions: vi.fn(),
  },
}));

const issueService = vi.hoisted(() => ({
  create: vi.fn(),
  list: vi.fn(),
  findById: vi.fn(),
}));
vi.mock('../../src/services/issues.js', () => ({ issueService }));

import aiRoutes from '../../src/routes/ai.js';
import issueRoutes from '../../src/routes/issues.js';
import { validationPlugin } from '../../src/middleware/validation.js';
import { routeCatalogPlugin, type ApiRoute } from '../../src/plugins/routeCatalog.js';
import errorHandlerPlugin from '../../src/plugins/errorHandler.js';
import { requiresConfirmation, resolveCall, toApiCall } from '../../src/services/ai-tools.js';

const KEY = 'sk-test-SECRET-abcd1234';
const ISSUE_ID = '4f1b3b3e-8f52-4c53-9d0e-0d5c3b1f0a11';

const providerFetch = vi.fn();
let app: FastifyInstance;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const anthropicTool = (name: string, input: unknown) =>
  json(200, { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_1', name, input }] });
const anthropicText = (text: string) => json(200, { stop_reason: 'end_turn', content: [{ type: 'text', text }] });
const openAiTool = (name: string, args: unknown) =>
  json(200, {
    choices: [{
      finish_reason: 'tool_calls',
      message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] },
    }],
  });
const openAiText = (text: string) =>
  json(200, { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: text } }] });

const sentBody = (call: number) => JSON.parse(providerFetch.mock.calls[call][1].body as string);

function as(userId: string) {
  return { authorization: `Bearer ${app.jwt.sign({ userId, tenantSlug: 'acme', email: `${userId}@acme.test`, roles: [] })}` };
}

const save = (userId: string, payload: Record<string, unknown>) =>
  app.inject({ method: 'PUT', url: '/v1/ai/settings', headers: as(userId), payload });

const chat = (userId: string, content = 'The VPN is down') =>
  app.inject({ method: 'POST', url: '/v1/ai/chat', headers: as(userId), payload: { messages: [{ role: 'user', content }] } });

beforeAll(async () => {
  vi.stubGlobal('fetch', providerFetch);
  app = Fastify();
  await app.register(jwt, { secret: 'test-jwt-secret-for-testing-only' });
  await app.register(errorHandlerPlugin);
  await app.register(validationPlugin);
  await app.register(routeCatalogPlugin);
  await app.register(issueRoutes, { prefix: '/v1/issues' });
  await app.register(aiRoutes, { prefix: '/v1/ai' });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  vi.unstubAllGlobals();
});

beforeEach(async () => {
  rows.clear();
  providerFetch.mockReset();
  issueService.create.mockReset().mockResolvedValue({ id: ISSUE_ID, issue_number: 'ISS-00001', title: 'VPN is down' });
  issueService.list.mockReset().mockResolvedValue({ issues: [], total: 0 });
  issueService.findById.mockReset();
});

describe('AI settings', () => {
  it('never returns the API key and stores it encrypted', async () => {
    const saved = await save('agent', { provider: 'anthropic', apiKey: KEY });
    expect(saved.statusCode).toBe(200);
    const read = await app.inject({ method: 'GET', url: '/v1/ai/settings', headers: as('agent') });

    for (const res of [saved, read]) {
      expect(res.body).not.toContain(KEY);
      expect(res.json()).toMatchObject({ configured: true, provider: 'anthropic', model: 'claude-sonnet-5-5', apiKeyMasked: '••••••••1234' });
    }
    const stored = rows.get('agent')!.api_key_encrypted as string;
    expect(stored).not.toContain(KEY);
    expect(Buffer.from(stored, 'base64').toString()).not.toContain(KEY);
  });

  it('keeps the stored key when only the model changes, but not across providers', async () => {
    await save('agent', { provider: 'anthropic', apiKey: KEY });
    const stored = rows.get('agent')!.api_key_encrypted;

    expect((await save('agent', { provider: 'anthropic', model: 'claude-opus-5-5' })).statusCode).toBe(200);
    expect(rows.get('agent')).toMatchObject({ model: 'claude-opus-5-5', api_key_encrypted: stored });

    const switched = await save('agent', { provider: 'openai' });
    expect(switched.statusCode).toBe(400);
    expect(rows.get('agent')).toMatchObject({ provider: 'anthropic' });
  });

  it('is private to each user and removable', async () => {
    await save('agent', { provider: 'anthropic', apiKey: KEY });
    const other = await app.inject({ method: 'GET', url: '/v1/ai/settings', headers: as('viewer') });
    expect(other.json().configured).toBe(false);

    const removed = await app.inject({ method: 'DELETE', url: '/v1/ai/settings', headers: as('agent') });
    expect(removed.statusCode).toBe(204);
    expect((await chat('agent')).statusCode).toBe(400);
  });

  it('requires authentication', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/ai/settings' });
    expect(res.statusCode).toBe(401);
  });
});

describe('AI chat', () => {
  it('creates an issue through the issues route when the model asks (Anthropic)', async () => {
    await save('agent', { provider: 'anthropic', apiKey: KEY });
    providerFetch
      .mockResolvedValueOnce(anthropicTool('create_issue', { title: 'VPN is down', priority: 'high' }))
      .mockResolvedValueOnce(anthropicText('Raised ISS-00001.'));

    const res = await chat('agent');

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      message: 'Raised ISS-00001.',
      actions: [{ method: 'POST', path: '/v1/issues', status: 201, ok: true, recordId: ISSUE_ID, recordNumber: 'ISS-00001' }],
      pendingActions: [],
    });
    expect(issueService.create).toHaveBeenCalledWith('acme', expect.objectContaining({ title: 'VPN is down', priority: 'high' }), 'agent');

    expect(providerFetch.mock.calls[0][0]).toBe('https://api.anthropic.com/v1/messages');
    expect(providerFetch.mock.calls[0][1].headers['x-api-key']).toBe(KEY);
    const createTool = sentBody(0).tools.find((t: { name: string }) => t.name === 'create_issue');
    // The tool's parameters come from the route's own validation schema
    expect(createTool.input_schema.required).toEqual(['title']);
    expect(createTool.input_schema.properties.priority.enum).toContain('critical');
    expect(sentBody(1).messages.at(-1).content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'toolu_1', is_error: false });
  });

  it.each([
    ['openai', 'https://api.openai.com/v1/chat/completions'],
    ['openrouter', 'https://openrouter.ai/api/v1/chat/completions'],
  ])('runs the same tool loop against %s', async (provider, url) => {
    await save('agent', { provider, apiKey: KEY });
    providerFetch
      .mockResolvedValueOnce(openAiTool('create_issue', { title: 'VPN is down' }))
      .mockResolvedValueOnce(openAiText('Done.'));

    const res = await chat('agent');

    expect(res.json()).toMatchObject({ message: 'Done.', actions: [{ status: 201 }] });
    expect(providerFetch.mock.calls[0][0]).toBe(url);
    expect(providerFetch.mock.calls[0][1].headers.authorization).toBe(`Bearer ${KEY}`);
    expect(sentBody(1).messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'call_1' });
  });

  it('cannot do what the user cannot do', async () => {
    await save('viewer', { provider: 'anthropic', apiKey: KEY });
    providerFetch
      .mockResolvedValueOnce(anthropicTool('create_issue', { title: 'VPN is down' }))
      .mockResolvedValueOnce(anthropicText('You are not allowed to.'));

    const res = await chat('viewer');

    expect(res.json().actions).toMatchObject([{ status: 403, ok: false }]);
    expect(issueService.create).not.toHaveBeenCalled();
    expect(sentBody(1).messages.at(-1).content[0].is_error).toBe(true);
  });

  it('passes route validation errors back to the model', async () => {
    await save('agent', { provider: 'anthropic', apiKey: KEY });
    providerFetch
      .mockResolvedValueOnce(anthropicTool('create_issue', { title: 'x' }))
      .mockResolvedValueOnce(anthropicText('The title is too short.'));

    const res = await chat('agent');

    expect(res.json().actions).toMatchObject([{ status: 400, ok: false }]);
    expect(issueService.create).not.toHaveBeenCalled();
  });

  it('queues a delete for approval, then runs it through /actions', async () => {
    await save('agent', { provider: 'anthropic', apiKey: KEY });
    providerFetch
      .mockResolvedValueOnce(anthropicTool('api_request', { method: 'DELETE', path: `/v1/issues/${ISSUE_ID}/problem` }))
      .mockResolvedValueOnce(anthropicText('Waiting for your approval.'));

    const res = await chat('agent');

    expect(res.json().actions).toEqual([]);
    expect(res.json().pendingActions).toMatchObject([{ method: 'DELETE', path: `/v1/issues/${ISSUE_ID}/problem` }]);
    expect(sentBody(1).messages.at(-1).content[0].content).toContain('NOT executed');

    const unlink = vi.fn();
    Object.assign(issueService, { unlinkFromProblem: unlink });
    const approved = await app.inject({ method: 'POST', url: '/v1/ai/actions', headers: as('agent'), payload: res.json().pendingActions[0] });
    expect(approved.json()).toMatchObject({ status: 200, ok: true });
    expect(unlink).toHaveBeenCalledWith('acme', ISSUE_ID);
  });

  it('refuses blocked and malformed paths on both entry points', async () => {
    for (const path of ['/v1/ai/settings', '/v1/%61i/settings', '/v1/issues/../ai/settings', '/v1/issues?x=1', 'https://evil.test/v1/issues']) {
      const res = await app.inject({ method: 'POST', url: '/v1/ai/actions', headers: as('agent'), payload: { method: 'GET', path } });
      expect(res.statusCode, path).toBe(400);
    }
  });

  it('does not report a provider auth failure as 401 or echo the key', async () => {
    await save('agent', { provider: 'openai', apiKey: KEY });
    providerFetch.mockResolvedValueOnce(json(401, { error: { message: `Incorrect API key ${KEY}` } }));

    const res = await chat('agent');

    expect(res.statusCode).toBe(400);
    expect(res.json().userMessage).toContain('rejected the API key');
    expect(res.body).not.toContain(KEY);
  });

  it('reports what was already done when the provider fails afterwards', async () => {
    await save('agent', { provider: 'anthropic', apiKey: KEY });
    providerFetch
      .mockResolvedValueOnce(anthropicTool('create_issue', { title: 'VPN is down' }))
      .mockResolvedValueOnce(json(500, {}));

    const res = await chat('agent');

    expect(res.statusCode).toBe(200);
    expect(res.json().actions).toMatchObject([{ status: 201 }]);
    expect(res.json().message).toContain('already been processed');
  });

  it('does not run tool calls from a truncated reply', async () => {
    await save('agent', { provider: 'anthropic', apiKey: KEY });
    providerFetch.mockResolvedValueOnce(
      json(200, { stop_reason: 'max_tokens', content: [{ type: 'tool_use', id: 't', name: 'create_issue', input: { title: 'VPN is do' } }] })
    );

    const res = await chat('agent');

    expect(res.json().actions).toEqual([]);
    expect(issueService.create).not.toHaveBeenCalled();
  });

  it('redacts secrets in what is sent to the provider', async () => {
    await save('agent', { provider: 'anthropic', apiKey: KEY });
    issueService.list.mockResolvedValue({
      issues: [{ id: ISSUE_ID, webhook_secret: 'whsec_123', webhookUrl: 'https://hooks.test/T0/abc', credentials: { accessKeyId: 'AKIA123' }, title: 'ok' }],
      total: 1,
    });
    providerFetch.mockResolvedValueOnce(anthropicTool('list_issues', {})).mockResolvedValueOnce(anthropicText('One.'));

    await chat('agent');

    const result = sentBody(1).messages.at(-1).content[0].content;
    expect(result).toContain('[redacted]');
    expect(result).not.toContain('whsec_123');
    expect(result).not.toContain('hooks.test');
    expect(result).not.toContain('AKIA123');
  });
});

describe('AI tool rules', () => {
  const routes: ApiRoute[] = [
    { method: 'GET', url: '/v1/issues/:id' },
    { method: 'POST', url: '/v1/issues' },
    { method: 'POST', url: '/v1/changes/:id/approve' },
    { method: 'POST', url: '/v1/users' },
    { method: 'POST', url: '/v1/reports/schedules' },
    { method: 'POST', url: '/v1/notifications/channels' },
    { method: 'DELETE', url: '/v1/issues/:id' },
    { method: 'POST', url: '/v1/integrations/api-keys' },
    { method: 'POST', url: '/v1/auth/login' },
  ];
  const resolve = (method: string, path: string) => {
    const result = resolveCall(routes, { method, path });
    if ('error' in result) throw new Error(result.error);
    return result;
  };

  it('asks before deletes, approvals and administration, not before everyday writes', () => {
    expect(requiresConfirmation(resolve('GET', `/v1/issues/${ISSUE_ID}`))).toBe(false);
    expect(requiresConfirmation(resolve('POST', '/v1/issues'))).toBe(false);
    expect(requiresConfirmation(resolve('DELETE', `/v1/issues/${ISSUE_ID}`))).toBe(true);
    expect(requiresConfirmation(resolve('POST', `/v1/changes/${ISSUE_ID}/approve`))).toBe(true);
    expect(requiresConfirmation(resolve('POST', '/v1/users'))).toBe(true);
    // both can send data to an address outside the platform
    expect(requiresConfirmation(resolve('POST', '/v1/reports/schedules'))).toBe(true);
    expect(requiresConfirmation(resolve('POST', '/v1/notifications/channels'))).toBe(true);
  });

  it('keeps credential routes out of reach', () => {
    expect(resolveCall(routes, { method: 'POST', path: '/v1/auth/login' })).toHaveProperty('error');
    expect(resolveCall(routes, { method: 'POST', path: '/v1/integrations/api-keys' })).toHaveProperty('error');
  });

  it('does not let an id argument change which route a shortcut hits', () => {
    expect(toApiCall('get_issue', { id: `${ISSUE_ID}/comments` })).toHaveProperty('error');
    expect(toApiCall('get_issue', { id: '..' })).toHaveProperty('error');
  });
});
