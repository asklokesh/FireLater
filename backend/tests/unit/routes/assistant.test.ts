import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { authenticate, requirePermission } from '../../../src/middleware/auth.js';
import { z } from 'zod';
import { validate, validationPlugin } from '../../../src/middleware/validation.js';
import { ActionCatalog } from '../../../src/services/assistant/actions.js';
import { registerAssistant } from '../../../src/routes/assistant.js';
import type { ModelSession } from '../../../src/services/assistant/provider.js';

const fixture = vi.hoisted(() => ({ next: vi.fn<ModelSession>(), audit: vi.fn(), save: vi.fn(), remove: vi.fn(), pending: new Map<string,string>() }));
vi.mock('../../../src/services/auth.js', () => ({ authService: {
  getCachedPermissions: async () => ['issues:read'],
} }));
vi.mock('../../../src/services/audit.js', () => ({ auditService: { logSafe: fixture.audit } }));
vi.mock('../../../src/services/assistant/settings.js', async original => ({
  ...await original<typeof import('../../../src/services/assistant/settings.js')>(),
  saveSettings: fixture.save, removeSettings: fixture.remove,
  getCredential: () => ({ provider: 'openai', apiKey: 'test', model: 'test' }),
}));
vi.mock('../../../src/services/assistant/provider.js', () => ({ startModel: () => fixture.next }));
vi.mock('../../../src/config/redis.js', () => ({
  redis: {
    set: (k: string, v: string) => fixture.pending.set(k,v),
    eval: (_s: string, _count: number, k: string) => { const v = fixture.pending.get(k); fixture.pending.delete(k); return v ?? null; },
  },
}));
const app = Fastify();
const catalog = new ActionCatalog();
const owner = { userId: randomUUID(), tenantId: randomUUID(), roles: ['agent'], email: 'agent@example.test', tenantSlug: 'alpha' };
const writes: string[] = [];
const headers = (overrides = {}) => ({ authorization: 'Bearer ' + app.jwt.sign({ ...owner, ...overrides }) });
const chat = () => app.inject({ method: 'POST', url: '/v1/assistant/chat', headers: headers(), payload: { messages: [{ role: 'user', content: 'Inspect this incident' }] } });
const stage = async () => {
  fixture.next.mockResolvedValueOnce({ text: '', calls: [{ name: 'workspace_action', id: '1', input: { operation: 'POST /v1/issues', body: { title: 'Workspace test' } } }] });
  const res = await chat();
  expect(res.statusCode).toBe(200);
  return res.json().proposal;
};
beforeAll(async () => {
  await app.register(jwt, { secret: 'test-jwt-secret-for-testing-only' });
  await app.register(validationPlugin);
  catalog.observe(app);
  await registerAssistant(app, catalog);
  app.get('/v1/issues', { preHandler: authenticate }, async req => ({ actor: req.user.userId, accessToken: 'secret', priority: 'high' }));
  app.get('/v1/reports/schedules', async () => ({ data: [{ id: 'r1', name: 'Weekly', delivery_config: { url: 'private destination' }, recipients: ['private address'] }] }));
  app.post('/v1/migration/upload', { preHandler: requirePermission('admin:write') }, async () => ({ submitted: true }));
  app.get('/v1/integrations/api-keys/:id', { preHandler: requirePermission('admin:read') }, async () => ({ data: 'private-native-result' }));
  app.get('/v1/integrations/api-keys/owned', async () => ({ data: 'different-native-route' }));
  app.get('/v1/roles', { preHandler: requirePermission('roles:read') }, async () => ({}));
  app.get('/v1/issues/:id', async () => ({}));
  app.post('/v1/issues', { preHandler: authenticate }, async (req, reply) => {
    if (!req.user.roles.includes('agent')) return reply.code(403).send({ message: 'Permission denied' });
    writes.push(req.user.userId);
    return reply.code(201).send({ id: randomUUID() });
  });
  for (const route of ['/v1/reports/schedules','/v1/notifications/channels','/v1/workflows/rules','/v1/cloud/accounts/:id/test','/v1/jobs/scheduler/:taskName/trigger']) {
    app.post(route, async () => ({}));
  }
  app.post('/v1/bulk/:entity/update', async () => ({}));
  app.post('/v1/bulk/:entity/status', async () => ({}));
  app.post('/v1/issues/:id/status', { preHandler: requirePermission('issues:update') }, async () => ({}));
  await app.register((await import('../../../src/routes/directory.js')).default,{prefix:'/v1/directory'});
  app.get('/scim/v2/:tenant/Users',async()=>({}));
  for(const area of ['issues','requests','changes']) {
    app.get('/v1/'+area+'/:id/import-history',{preHandler:requirePermission(area+':read')},async()=>({events:[{body:'private history'}]}));
  }
  app.get('/v1/assistant/private', async () => ({}));
  await app.ready();
});
beforeEach(() => { fixture.audit.mockClear(); fixture.next.mockReset(); fixture.pending.clear(); writes.length = 0; });
afterAll(() => app.close());
afterEach(() => vi.unstubAllGlobals());

describe('Workspace assistant', () => {
  it('only proposes status destinations allowed to the acting editor', () => {
    const access = {roles:['editor'],permissions:['issues:update','changes:update','requests:update']};
    const issue = 'POST /v1/issues/:id/status', bulk = 'POST /v1/bulk/:entity/status', id = randomUUID();
    expect(JSON.stringify(catalog.discover('', issue, access))).not.toContain('"resolved"');
    expect(() => catalog.prepare({operation:issue,params:{id},body:{status:'resolved'}}, access)).toThrow();
    for (const [entity, status] of [['issues','resolved'],['changes','approved'],['changes','completed'],['requests','approved']]) {
      expect(JSON.stringify(catalog.discover('', bulk, access, 0, entity))).not.toContain('"'+status+'"');
      expect(() => catalog.prepare({operation:bulk,params:{entity},body:{ids:[id],status}}, access)).toThrow();
    }
    const approver = {...access, permissions:[...access.permissions,'changes:approve']};
    expect(catalog.prepare({operation:bulk,params:{entity:'changes'},body:{ids:[id],status:'approved'}}, approver).method).toBe('POST');
  });

  it('keeps directory credentials on the admin page, machine protocols outside chat, and original history in private views',()=>{
    const admin={roles:['admin'],permissions:[]};
    const reader={roles:['requester'],permissions:['issues:read']};
    const adminRoutes=catalog.coverage(admin).routes;
    const directory=adminRoutes.filter(route=>route.area==='directory');
    expect(directory).toHaveLength(8);
    expect(directory.every(route=>route.mode==='workspace' && route.destination==='/admin/directory')).toBe(true);
    expect(catalog.coverage(reader).routes.some(route=>route.area==='directory')).toBe(false);
    expect(adminRoutes.some(route=>route.operation.includes('/scim/'))).toBe(false);
    for(const area of ['issues','requests','changes']){
      const operation='GET /v1/'+area+'/:id/import-history';
      expect(adminRoutes.find(r=>r.operation===operation)?.mode).toBe('private');
      expect(()=>catalog.prepare({operation,params:{id:randomUUID()}},admin)).toThrow();
    }
    expect(()=>catalog.prepare({operation:'POST /v1/directory/token'},admin)).toThrow();
  });
  it('authenticates all assistant routes', async () => {
    const res = await app.inject('/v1/assistant/settings');
    expect(res.statusCode).toBe(401);
  });
  it('returns live data under the original actor and strips credentials from tool results', async () => {
    fixture.next.mockResolvedValueOnce({ text: '', calls: [{ id: '1', name: 'workspace_action', input: { operation: 'GET /v1/issues' } }] });
    fixture.next.mockImplementationOnce(async results => {
      expect(JSON.parse(results![0].content)).toEqual({ status: 200, data: { actor: owner.userId, priority: 'high' } });
      return { text: 'High priority', calls: [] };
    });
    expect((await chat()).json().message).toBe('High priority');
  });
  it('filters discovery, schemas and secure destinations by the authenticated role and permissions', async () => {
    const get = (url: string, roles: string[]) => app.inject({ method: 'GET', url, headers: headers({ roles }) });
    const member = (await get('/v1/assistant/coverage', ['agent'])).json();
    const admin = (await get('/v1/assistant/coverage', ['admin'])).json();
    expect(member.routes.some((r: { operation: string }) => r.operation === 'GET /v1/roles')).toBe(false);
    expect(member.destinations).not.toHaveProperty('roles');
    expect(admin.destinations).toHaveProperty('roles', '/admin/roles');
    expect(admin.routes).toEqual(expect.arrayContaining([expect.objectContaining({ operation: 'GET /v1/roles', mode: 'read' })]));
    expect((await get('/v1/assistant/operations?operation=GET%20%2Fv1%2Froles', ['agent'])).json()).toHaveProperty('error');
    expect(() => catalog.prepare({ operation: 'GET /v1/roles' }, { roles: ['agent'], permissions: [] })).toThrow();
    expect(catalog.prepare({ operation: 'GET /v1/roles' }, { roles: ['custom_support'], permissions: ['roles:read'] })).toHaveProperty('method', 'GET');
  });
  it('supplies operational schedule metadata while keeping the delivery configuration private', async () => {
    fixture.next.mockResolvedValueOnce({ text: '', calls: [{ id: '1', name: 'workspace_action', input: { operation: 'GET /v1/reports/schedules' } }] });
    fixture.next.mockImplementationOnce(async results => {
      expect(JSON.parse(results![0].content).data).toEqual({ data: [{ id: 'r1', name: 'Weekly' }] });
      return { text: 'One weekly schedule.', calls: [] };
    });
    expect((await chat()).json().message).toBe('One weekly schedule.');
  });
  it.each(['openai', 'anthropic', 'openrouter'] as const)('requires confirmation for a write proposed through the real %s SDK', async provider => {
    const sdk = await vi.importActual<typeof import('../../../src/services/assistant/provider.js')>('../../../src/services/assistant/provider.js');
    const args = { operation: 'POST /v1/issues', body: { title: 'SDK confirmation fixture' } };
    const sdkFrames = {
      openai: { id: 'response', output: [{ type: 'function_call', name: 'workspace_action', arguments: JSON.stringify(args), call_id: 'tool' }] },
      anthropic: { content: [{ type: 'tool_use', id: 'tool', name: 'workspace_action', input: args }] },
      openrouter: { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'tool', type: 'function', function: { name: 'workspace_action', arguments: JSON.stringify(args) } }] } }] },
    };
    const fetch = vi.fn(async () => new Response(JSON.stringify(sdkFrames[provider]), { headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetch);
    fixture.next.mockImplementation(sdk.startModel({ provider, model: 'fixture', apiKey: 'synthetic-test-only' }, [{ role: 'user', content: 'Create an incident' }]));
    const preview = await chat();
    expect(preview.statusCode).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(writes).toEqual([]);
    const url = '/v1/assistant/proposals/' + preview.json().proposal.id + '/confirm';
    expect((await app.inject({ method: 'POST', url, headers: headers({ userId: randomUUID() }) })).statusCode).toBe(409);
    expect((await app.inject({ method: 'POST', url, headers: headers() })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url, headers: headers() })).statusCode).toBe(409);
    expect(writes).toEqual([owner.userId]);
  });
  it('opens an empty private action and rejects a model attempt to submit or fill it', async () => {
    const operation = 'POST /v1/migration/upload';
    fixture.next.mockResolvedValueOnce({ text: '', calls: [{ id: '1', name: 'open_private_action', input: { operation } }] });
    const result = await app.inject({ method: 'POST', url: '/v1/assistant/chat', headers: headers({ roles: ['admin'] }),
      payload: { messages: [{ role: 'user', content: 'Import my records' }] } });
    expect(result.json()).toEqual({ message: 'Complete this form privately in your browser.', privateAction: { operation, title: 'Upload records for import' }, links: [] });
    expect(fixture.pending.size).toBe(0);
    expect(() => catalog.prepare({ operation, body: { file: 'content' } })).toThrow();
    fixture.next.mockResolvedValueOnce({ text: '', calls: [{ id: '1', name: 'open_private_action', input: { operation, fields: {} } }] });
    fixture.next.mockImplementationOnce(async results => {
      expect(JSON.parse(results![0].content)).toHaveProperty('error');
      return { text: 'Open the import form.', calls: [] };
    });
    expect((await chat()).json()).not.toHaveProperty('privateAction');
  });
  it('checks private native route matching and access at the API boundary', async () => {
    const operation = 'GET /v1/integrations/api-keys/:id';
    const getForm = (roles: string[]) => app.inject({ url: '/v1/assistant/private-operations?operation=' + encodeURIComponent(operation), headers: headers({ roles }) });
    expect((await getForm(['agent'])).statusCode).toBe(404);
    expect((await getForm(['admin'])).json().action).toMatchObject({ operation, encoding: 'none', responseType: 'json', schemas: { params: expect.anything() } });
    const submit = (suffix: string, roles: string[]) => app.inject({ url: '/v1/integrations/api-keys/' + suffix, headers: { ...headers({ roles }), 'x-firelater-private-action': operation } });
    expect((await submit('owned', ['admin'])).statusCode).toBe(400);
    expect((await submit(randomUUID(), ['agent'])).statusCode).toBe(404);
    const response = await submit(randomUUID(), ['admin']);
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(fixture.next).not.toHaveBeenCalled();
    expect(fixture.audit).toHaveBeenCalledWith(owner.tenantSlug, expect.objectContaining({
      entityType: 'assistant_private_action', requestPath: '/v1/integrations/api-keys/:id', outcome: 'success',
    }));
    expect(JSON.stringify(fixture.audit.mock.calls)).not.toContain('private-native-result');
  });
  it('supports paged action discovery and the effective inline validator contract', async () => {
    const routes = Fastify();
    const index = new ActionCatalog();
    await routes.register(validationPlugin);
    index.observe(routes);
    for (let i = 0; i < 40; i++) routes.get('/v1/issues/list-' + i, async () => []);
    routes.post('/v1/issues/validate', {preHandler: validate({body: z.object({note:z.string().min(4)})})}, async () => ({}));
    await routes.ready();
    const first = index.discover('list');
    const second = index.discover('list', undefined, {roles:['agent'],permissions:[]}, 32);
    expect(first).toHaveProperty('nextOffset', 32);
    expect(new Set([...(first.operations ?? []), ...(second.operations ?? [])]).size).toBe(40);
    expect(index.discover('', 'POST /v1/issues/validate')).toHaveProperty('schema.body.properties.note.minLength',4);
    await routes.close();
  });
  it('shows validated fields and executes an approved action only once', async () => {
    const proposal = await stage();
    expect(proposal).toMatchObject({ method: 'POST', path: '/v1/issues', body: { title: 'Workspace test' } });
    expect(writes).toEqual([]);
    const url = '/v1/assistant/proposals/' + proposal.id + '/confirm';
    const responses = await Promise.all([1,2].map(() => app.inject({ method: 'POST', url, headers: headers() })));
    expect(responses.map(r => r.statusCode).sort()).toEqual([200,409]);
    expect(writes).toEqual([owner.userId]);
  });
  it('binds confirmations to the user and tenant and rechecks permissions', async () => {
    const p = await stage();
    const url = '/v1/assistant/proposals/' + p.id + '/confirm';
    for (const identity of [{ userId: randomUUID() }, { tenantId: randomUUID() }]) {
      expect((await app.inject({ method: 'POST', url, headers: headers(identity) })).statusCode).toBe(409);
    }
    expect((await app.inject({ method: 'POST', url, headers: headers({ roles: [] }) })).statusCode).toBe(403);
    expect(writes).toEqual([]);
  });
  it('attributes successful and denied confirmations without persisting the prompt, proposal, body or query', async () => {
    for (const roles of [['agent'], []]) {
      const proposal = await stage();
      expect(fixture.audit).not.toHaveBeenCalled();
      const { statusCode } = await app.inject({ method: 'POST', url: '/v1/assistant/proposals/' + proposal.id + '/confirm?private=value', headers: headers({ roles }) });
      expect(statusCode).toBe(roles.length ? 200 : 403);
      expect(fixture.audit).toHaveBeenCalledExactlyOnceWith(owner.tenantSlug, {
        action: 'approve', entityType: 'assistant_action', userId: owner.userId, requestId: expect.any(String),
        httpMethod: 'POST', requestPath: '/v1/issues', outcome: roles.length ? 'success' : 'failure',
      });
      fixture.audit.mockClear();
    }
  });
  it('audits provider changes and failures while retaining only approved provider names', async () => {
    const url = '/v1/assistant/settings';
    fixture.save.mockResolvedValueOnce({ activeProvider: 'openai' }).mockRejectedValueOnce(new Error('failed'));
    fixture.remove.mockResolvedValueOnce({ activeProvider: null });
    for (const status of [200, 500]) {
      const response = await app.inject({ method: 'PUT', url, headers: headers(), payload: { provider: 'openai', model: 'private-model', apiKey: 'private-key' } });
      expect(response.statusCode).toBe(status);
      expect(fixture.audit).toHaveBeenCalledExactlyOnceWith(owner.tenantSlug, {
        entityType: 'assistant_provider', action: 'config_change', userId: owner.userId, requestId: expect.any(String),
        httpMethod: 'PUT', requestPath: url, outcome: status === 200 ? 'success' : 'failure', metadata: { provider: 'openai' },
      });
      fixture.audit.mockClear();
    }
    const response = await app.inject({ method: 'DELETE', url: url + '/openai', headers: headers() });
    expect(response.statusCode).toBe(200);
    expect(fixture.audit).toHaveBeenCalledExactlyOnceWith(owner.tenantSlug, {
      entityType: 'assistant_provider', action: 'delete', userId: owner.userId, requestId: expect.any(String),
      httpMethod: 'DELETE', requestPath: url + '/:provider', outcome: 'success', metadata: { provider: 'openai' },
    });
  });
  it('cancels a pending change without executing it', async () => {
    const p = await stage();
    const url = '/v1/assistant/proposals/' + p.id;
    expect((await app.inject({ method: 'POST', url: url + '/cancel', headers: headers() })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: url + '/confirm', headers: headers() })).statusCode).toBe(409);
    expect(writes).toEqual([]);
  });
  it('hands off secure configuration to a server-selected local page', async () => {
    fixture.next.mockResolvedValueOnce({ text: '', calls: [{ name: 'open_workspace', id: '1', input: { area: 'integrations' } }] });
    const reply = await app.inject({ method: 'POST', url: '/v1/assistant/chat', headers: headers({ roles: ['admin'] }),
      payload: { messages: [{ role: 'user', content: 'Open integrations' }] } });
    expect(reply.json().links).toEqual([{ label: 'Open workspace', href: '/admin/integrations' }]);
  });
  it('limits tools to discovered workspace routes and validates tool input', () => {
    for (const input of [
      { operation: 'GET /v1/assistant/private' }, { operation: 'GET https://example.test' },
      { operation: 'GET /v1/issues/:id', params: { id: '../auth' } },
      { operation: 'POST /v1/issues', body: { title: 'A', apiKey: 'x' } },
      { operation: 'POST /v1/issues', body: { title: 'A' } },
      { operation: 'POST /v1/bulk/:entity/update', params: { entity: 'issues' }, body: { nested: { webhookUrl: 'blocked' } } },
      ...['/v1/reports/schedules','/v1/notifications/channels','/v1/workflows/rules','/v1/cloud/accounts/:id/test','/v1/jobs/scheduler/:taskName/trigger']
        .map(route => ({ operation: 'POST ' + route })),
    ]) expect(() => catalog.prepare(input)).toThrow();
    expect(catalog.discover('issues')).toHaveProperty('operations', expect.arrayContaining(['POST /v1/issues']));
    expect(catalog.discover('', 'POST /v1/issues')).toHaveProperty('schema.body.properties.title');
  });
});
