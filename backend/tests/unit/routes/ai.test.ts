import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';

// Real auth middleware, validation and issue routes; only the data layer and the
// model provider (global fetch) are replaced.
vi.mock('../../../src/services/auth.js', () => ({
  authService: {
    getCachedPermissions: vi.fn(),
    getUserPermissions: vi.fn(),
    cacheUserPermissions: vi.fn(),
  },
}));

vi.mock('../../../src/services/tenant.js', () => ({
  tenantService: { getSchemaName: vi.fn().mockReturnValue('tenant_acme') },
}));

vi.mock('../../../src/services/issues.js', () => ({
  issueService: {
    list: vi.fn(),
    create: vi.fn(),
    findById: vi.fn(),
    delete: vi.fn(),
  },
}));

import aiRoutes from '../../../src/routes/ai.js';
import issueRoutes from '../../../src/routes/issues.js';
import { validationPlugin } from '../../../src/middleware/validation.js';
import { errorHandlerPlugin } from '../../../src/plugins/errorHandler.js';
import { authService } from '../../../src/services/auth.js';
import { issueService } from '../../../src/services/issues.js';
import { findEndpoints, matchRoute, parseRequest, redact, isWrite } from '../../../src/services/ai/tools.js';
import { MAX_TURNS } from '../../../src/services/ai/assistant.js';
import type { ChatMessage } from '../../../src/schemas/ai.js';

const API_KEY = 'sk-test-0123456789';
const USER = {
  userId: '11111111-1111-4111-8111-111111111111',
  tenantSlug: 'acme',
  tenantId: 't1',
  email: 'u@acme.test',
  roles: ['agent'],
};

const fetchMock = vi.fn();
let app: FastifyInstance;
let token: string;

const providerReply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const anthropicToolUse = (id: string, name: string, input: unknown) =>
  providerReply({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] });

async function chat(messages: ChatMessage[], extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  const res = await app.inject({
    method: 'POST',
    url: '/v1/ai/chat',
    headers: { authorization: `Bearer ${token}`, 'x-ai-api-key': API_KEY, ...headers },
    payload: { provider: 'anthropic', model: 'claude-test', messages, ...extra },
  });
  return { status: res.statusCode, body: res.json() };
}

const ask: ChatMessage = { role: 'user', content: 'Create an incident for the mail outage' };
const createCall = {
  id: 'call_1',
  name: 'api_request',
  input: { method: 'POST', path: '/v1/issues', body: { title: 'Mail outage', priority: 'high' } },
};
const proposedCreate: ChatMessage = { role: 'assistant', content: '', toolCalls: [createCall] };

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  vi.mocked(authService.getCachedPermissions).mockResolvedValue(['issues:read', 'issues:create']);
  vi.mocked(issueService.create).mockResolvedValue({ id: 'i1', issue_number: 'ISS-00001' } as never);
  vi.mocked(issueService.list).mockResolvedValue({ issues: [], total: 0 } as never);

  app = Fastify();
  await app.register(jwt, { secret: 'test-secret-key-that-is-at-least-32-characters' });
  await app.register(errorHandlerPlugin);
  await app.register(validationPlugin);
  await app.register(issueRoutes, { prefix: '/v1/issues' });
  await app.register(aiRoutes, { prefix: '/v1/ai' });
  await app.ready();
  token = app.jwt.sign(USER);
});

afterEach(async () => {
  await app.close();
  vi.unstubAllGlobals();
});

describe('POST /v1/ai/chat', () => {
  it('requires a signed-in user', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/ai/chat', payload: {} });
    expect(res.statusCode).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requires a provider API key', async () => {
    const res = await chat([ask], {}, { 'x-ai-api-key': '' });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('API key');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the key only to the chosen provider and returns its answer', async () => {
    fetchMock.mockResolvedValue(providerReply({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Hello' }] }));
    const res = await chat([ask]);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'done', changed: false, pending: [] });
    expect(res.body.messages[0]).toMatchObject({ role: 'assistant', content: 'Hello', provider: 'anthropic' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(init.headers['x-api-key']).toBe(API_KEY);
    expect(JSON.parse(init.body).tools.map((t: { name: string }) => t.name)).toEqual(['find_endpoints', 'api_request']);
  });

  it('holds a change back until the user approves it', async () => {
    fetchMock.mockResolvedValue(anthropicToolUse('call_1', 'api_request', createCall.input));
    const res = await chat([ask]);
    expect(res.body.status).toBe('needs_confirmation');
    expect(res.body.pending).toEqual([
      { id: 'call_1', method: 'POST', path: '/v1/issues', body: createCall.input.body },
    ]);
    expect(issueService.create).not.toHaveBeenCalled();

    // asking again without a decision still does not run it
    const again = await chat([ask, proposedCreate]);
    expect(again.body.status).toBe('needs_confirmation');
    expect(issueService.create).not.toHaveBeenCalled();
  });

  it('runs an approved change through the real route as the user', async () => {
    const res = await chat([ask, proposedCreate], { decisions: { call_1: 'approve' } });
    expect(res.body).toMatchObject({ status: 'continue', changed: true });
    expect(res.body.messages[0]).toMatchObject({ role: 'tool', toolCallId: 'call_1', isError: false });
    expect(res.body.messages[0].content).toContain('ISS-00001');
    expect(issueService.create).toHaveBeenCalledWith(
      'acme',
      expect.objectContaining({ title: 'Mail outage', priority: 'high' }),
      USER.userId
    );
    // executing and asking the model are separate steps
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not run a rejected change', async () => {
    const res = await chat([ask, proposedCreate], { decisions: { call_1: 'reject' } });
    expect(res.body).toMatchObject({ status: 'continue', changed: false });
    expect(res.body.messages[0].content).toContain('rejected');
    expect(issueService.create).not.toHaveBeenCalled();
  });

  it('applies the permissions of the user, not more', async () => {
    vi.mocked(authService.getCachedPermissions).mockResolvedValue(['issues:read']);
    const res = await chat([ask, proposedCreate], { decisions: { call_1: 'approve' } });
    expect(res.body.messages[0]).toMatchObject({ isError: true });
    expect(res.body.messages[0].content).toContain('HTTP 403');
    expect(res.body.changed).toBe(false);
    expect(issueService.create).not.toHaveBeenCalled();
  });

  it('applies the validation of the endpoint', async () => {
    const bad = { ...createCall, input: { method: 'POST', path: '/v1/issues', body: { title: 'x' } } };
    const res = await chat([ask, { role: 'assistant', content: '', toolCalls: [bad] }], { decisions: { call_1: 'approve' } });
    expect(res.body.messages[0].content).toContain('HTTP 400');
    expect(issueService.create).not.toHaveBeenCalled();
  });

  it('runs reads without asking, with their query parameters', async () => {
    const call = { id: 'r1', name: 'api_request', input: { method: 'GET', path: '/v1/issues?status=new', query: { priority: 'high' } } };
    const res = await chat([ask, { role: 'assistant', content: '', toolCalls: [call] }]);
    expect(res.body).toMatchObject({ status: 'continue', changed: false });
    expect(res.body.messages[0].content).toContain('HTTP 200');
    expect(vi.mocked(issueService.list).mock.calls[0][2]).toMatchObject({ status: 'new', priority: 'high' });
  });

  it('refuses to call credential endpoints or itself', async () => {
    const calls = ['/v1/ai/chat', '/v1/auth/password', '/v1/issues/../ai/chat'].map((path, i) => ({
      id: `c${i}`,
      name: 'api_request',
      input: { method: 'POST', path, body: {} },
    }));
    const res = await chat([ask, { role: 'assistant', content: '', toolCalls: calls }], {
      decisions: { c0: 'approve', c1: 'approve', c2: 'approve' },
    });
    expect(res.body.messages).toHaveLength(3);
    for (const message of res.body.messages) expect(message.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('replays tool results and an abandoned change to Anthropic in its format', async () => {
    fetchMock.mockResolvedValue(providerReply({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] }));
    await chat([ask, proposedCreate, { role: 'user', content: 'never mind, list incidents' }]);
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body).messages;
    expect(sent[1]).toEqual({ role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'api_request', input: createCall.input }] });
    expect(sent[2].content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'call_1', is_error: true });
    expect(issueService.create).not.toHaveBeenCalled();
  });

  it('replays Anthropic content blocks unchanged, markup included', async () => {
    const blocks = [
      { type: 'thinking', thinking: 'the title is <script>x</script>', signature: 'sig' },
      { type: 'tool_use', id: 'call_1', name: 'find_endpoints', input: { query: 'issues' } },
    ];
    fetchMock.mockResolvedValueOnce(providerReply({ stop_reason: 'tool_use', content: blocks }));
    const first = await chat([ask]);
    const second = await chat([ask, ...first.body.messages]);
    fetchMock.mockResolvedValueOnce(providerReply({ stop_reason: 'end_turn', content: [] }));
    await chat([ask, ...first.body.messages, ...second.body.messages]);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).messages[1].content).toEqual(blocks);
  });

  it.each([
    ['openai', 'https://api.openai.com/v1/chat/completions'],
    ['openrouter', 'https://openrouter.ai/api/v1/chat/completions'],
  ])('speaks the %s chat completions format', async (provider, url) => {
    fetchMock.mockResolvedValue(providerReply({
      choices: [{ message: { content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'api_request', arguments: JSON.stringify(createCall.input) } }] } }],
    }));
    const res = await chat([ask], { provider });
    expect(res.body.status).toBe('needs_confirmation');
    expect(res.body.messages[0].toolCalls).toEqual([createCall]);
    expect(fetchMock.mock.calls[0][0]).toBe(url);
    expect(fetchMock.mock.calls[0][1].headers.authorization).toBe(`Bearer ${API_KEY}`);
  });

  it('reports a rejected key as 400 (not 401) without echoing the key', async () => {
    fetchMock.mockResolvedValue(providerReply({ error: { message: `Incorrect key ${API_KEY}` } }, 401));
    const res = await chat([ask]);
    expect(res.status).toBe(400);
    expect(res.body.userMessage).toContain('rejected the API key');
    expect(JSON.stringify(res.body)).not.toContain(API_KEY);
  });

  it('tells the user which provider failed, and why', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    const down = await chat([ask]);
    expect(down.status).toBe(502);
    expect(down.body.userMessage).toContain('Anthropic could not be reached');

    fetchMock.mockResolvedValueOnce(providerReply({ error: { message: 'slow down' } }, 429));
    const limited = await chat([ask]);
    expect(limited.status).toBe(429);
    expect(limited.body.userMessage).toContain('Anthropic rate limit reached: slow down');
  });

  it('gives up after too many model turns', async () => {
    const messages: ChatMessage[] = [ask];
    for (let i = 0; i < MAX_TURNS; i++) {
      messages.push(
        { role: 'assistant', content: '', toolCalls: [{ id: `t${i}`, name: 'find_endpoints', input: { query: 'issues' } }] },
        { role: 'tool', toolCallId: `t${i}`, content: 'x' }
      );
    }
    const res = await chat(messages);
    expect(res.body.status).toBe('done');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('GET /v1/ai/models', () => {
  it('lists only OpenRouter models that can call tools, after checking the key', async () => {
    fetchMock
      .mockResolvedValueOnce(providerReply({ data: {} }))
      .mockResolvedValueOnce(providerReply({ data: [
        { id: 'a/tools', name: 'Tools', supported_parameters: ['tools'] },
        { id: 'b/none', name: 'None', supported_parameters: ['temperature'] },
      ] }));
    const res = await app.inject({
      method: 'GET',
      url: '/v1/ai/models?provider=openrouter',
      headers: { authorization: `Bearer ${token}`, 'x-ai-api-key': API_KEY },
    });
    expect(res.json()).toEqual({ data: [{ id: 'a/tools', name: 'Tools' }] });
    expect(fetchMock.mock.calls[0][0]).toBe('https://openrouter.ai/api/v1/key');
  });
});

describe('assistant tools', () => {
  it('finds endpoints with their fields, using the words users say', () => {
    const found = findEndpoints(app.routeCatalog(), 'create incident');
    expect(found).toContain('POST /v1/issues  body {title: string, description?: string');
    expect(found).not.toContain('/v1/ai');
  });

  it('matches the route Fastify would run', () => {
    expect(matchRoute(app.routeCatalog(), 'GET', '/v1/issues/abc')?.url).toBe('/v1/issues/:id');
    expect(matchRoute(app.routeCatalog(), 'POST', '/v1/ai/chat')).toBeUndefined();
    expect(matchRoute(app.routeCatalog(), 'GET', '/v1/nothing')).toBeUndefined();
  });

  it.each([
    'http://evil.test/v1/issues',
    '//evil.test/v1/issues',
    '/health',
    '/v1/issues%2F..%2Fai',
    '/v1/%2561i/chat',
  ])('rejects the path %s', (path) => {
    expect(typeof parseRequest({ method: 'GET', path })).toBe('string');
  });

  it('decodes percent-encoding before applying the block list', () => {
    const parsed = parseRequest({ method: 'POST', path: '/v1/%61i/chat' });
    expect(typeof parsed).not.toBe('string');
    expect(matchRoute(app.routeCatalog(), 'POST', (parsed as { path: string }).path)).toBeUndefined();
  });

  it('treats everything but reads as a change', () => {
    const call = (method: string, path: string) => ({ id: 'x', name: 'api_request', input: { method, path } });
    expect(isWrite(call('GET', '/v1/issues'))).toBe(false);
    expect(isWrite(call('post', '/v1/search/query'))).toBe(false);
    expect(isWrite(call('delete', '/v1/issues/1'))).toBe(true);
    expect(isWrite(call('PATCH', '/v1/integrations/1'))).toBe(true);
  });

  it('removes secrets from responses before they reach the model', () => {
    expect(redact({ data: [{ name: 'hook', secret: 'abc', api_key: 'k', credentials: { a: 1 }, tokenCount: 3 }] })).toEqual({
      data: [{ name: 'hook', secret: '[redacted]', api_key: '[redacted]', credentials: '[redacted]', tokenCount: 3 }],
    });
  });
});
