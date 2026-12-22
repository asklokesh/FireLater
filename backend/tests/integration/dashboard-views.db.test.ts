import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';

const database = vi.hoisted(() => {
  const url = process.env.RELEASE_TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return url;
});

describe.skipIf(!database)('saved dashboard views on PostgreSQL', () => {
  const app = Fastify();
  const created: string[] = [];
  let owner: string, teammate: string, foreign: string, ordinary: string;
  beforeAll(async () => {
    const { tenantService } = await import('../../src/services/tenant.js');
    const { pool } = await import('../../src/config/database.js');
    await app.register(jwt, { secret: 'isolated-view-integration-signing-key' });
    const { validationPlugin } = await import('../../src/middleware/validation.js');
    await app.register(validationPlugin);
    await app.register((await import('../../src/routes/reporting.js')).default, { prefix: '/v1/reports' });
    await app.ready();
    for (const index of [0, 1]) {
      const slug = 'views-' + randomUUID().slice(0, 8);
      const workspace = await tenantService.create({ slug, name: slug, adminName: 'Demo Owner', adminEmail: 'owner@example.test', adminPassword: randomUUID() });
      created.push(slug);
      const schema = tenantService.getSchemaName(slug);
      const user = (await pool.query(`SELECT id FROM ${schema}.users WHERE email='owner@example.test'`)).rows[0];
      const sign = (id: string, roles: string[]) => app.jwt.sign({ tenantSlug: slug, tenantId: workspace.id, userId: id, roles });
      if (index) { foreign = sign(user.id, ['admin']); continue; }
      owner = sign(user.id, ['admin']);
      const peer = (await pool.query(`INSERT INTO ${schema}.users (email,name,password_hash) VALUES ('peer@example.test','Peer','fixture') RETURNING id`)).rows[0];
      teammate = sign(peer.id, ['admin']);
      ordinary = sign(peer.id, ['user']);
    }
  });
  afterAll(async () => {
    await app.close();
    const { tenantService } = await import('../../src/services/tenant.js');
    for (const slug of created) await tenantService.delete(slug);
  });
  const call = (token: string, method: 'GET'|'POST'|'PUT'|'DELETE', suffix = '', body?: Record<string,unknown>) =>
    app.inject({ method, url: '/v1/reports/views' + suffix, headers: { authorization: 'Bearer ' + token }, payload: body });

  it('persists ordered widgets and limits private, shared and owner-only operations to their workspace', async () => {
    const input = { name: 'Weekly support', widgets: ['activity','priorities'], days: 7 };
    const created = await call(owner, 'POST', '', input);
    expect(created.statusCode).toBe(201);
    const { view } = created.json();
    expect(view).toEqual({ id: expect.any(String), ...input, owned: true, shared: false, sources: {volume:'issues',activity:'all'} });
    const record = '/' + view.id;
    expect((await call(teammate,'GET')).json().views).toEqual([]);
    expect((await call(teammate,'GET',record)).statusCode).toBe(404);
    expect((await call(owner,'PUT',record,{ shared:true })).json().view).toMatchObject({ ...input, shared:true });
    expect((await call(teammate,'GET')).json().views).toEqual([{ ...view, owned:false, shared:true }]);
    expect((await call(foreign,'GET',record)).statusCode).toBe(404);
    expect((await call(teammate,'PUT',record,{name:'Changed'})).statusCode).toBe(404);
    expect((await call(teammate,'DELETE',record)).statusCode).toBe(404);
    expect((await call(ordinary,'POST','',input)).statusCode).toBe(403);
    expect((await call(owner,'PUT',record,{ widgets:['volume','changes'], days:30 })).json().view)
      .toMatchObject({name:input.name, widgets:['volume','changes'], days:30, shared:true});
    for (const body of [{widgets:['volume','volume']},{widgets:[]},{days:9},{owner_id:randomUUID()}]) {
      expect((await call(owner,'PUT',record,body)).statusCode).toBe(400);
    }
    expect((await call(owner, 'PUT', record, { sources: { volume: 'changes', activity: 'request' } })).json().view.sources)
      .toEqual({ volume: 'changes', activity: 'request' });
    expect((await call(owner, 'PUT', record, { name: 'Legacy client edit' })).json().view.sources)
      .toEqual({ volume: 'changes', activity: 'request' });
    expect((await call(owner, 'PUT', record, { sources: { activity: 'issue' } })).json().view.sources)
      .toEqual({ volume: 'changes', activity: 'issue' });
    expect((await call(teammate,'GET',record)).json().view.sources).toEqual({ volume:'changes', activity:'issue' });
    expect((await call(teammate,'PUT',record,{sources:{volume:'issues'}})).statusCode).toBe(404);
    for (const sources of [{volume:'requests'}, {activity:'applications'}, {arbitrary:'field'}, null]) {
      expect((await call(owner,'PUT',record,{sources})).statusCode).toBe(400);
      expect((await call(owner,'POST','',{...input,sources})).statusCode).toBe(400);
    }
    expect((await call(owner,'DELETE',record)).statusCode).toBe(204);
    expect((await call(owner,'GET',record)).statusCode).toBe(404);
  });

  it('fills omitted sources independently for new views', async () => {
    const result = await call(owner, 'POST', '', { name:'Planned changes', widgets:['volume'], days:30, sources:{ volume:'changes' } });
    expect(result.statusCode).toBe(201);
    const view = result.json().view;
    expect(view.sources).toEqual({ volume:'changes', activity:'all' });
    expect((await call(owner,'GET')).json().views.find((row: {id: string}) => row.id === view.id).sources).toEqual(view.sources);
  });
});
