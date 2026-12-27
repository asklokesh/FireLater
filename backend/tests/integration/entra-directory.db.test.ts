import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import directoryRoutes from '../../src/routes/directory.js';
import scimRoutes from '../../src/routes/scim.js';
import { tenantService } from '../../src/services/tenant.js';
import { pool } from '../../src/config/database.js';
import { issueSSOSession } from '../../src/services/sso/session.js';
import { authService } from '../../src/services/auth.js';
import { authenticate } from '../../src/middleware/auth.js';

const enabled = vi.hoisted(() => {
  const v = process.env.RELEASE_TEST_DATABASE_URL;
  if (v) process.env.DATABASE_URL = v;
  return Boolean(v);
});
describe.skipIf(!enabled)('Entra provisioning and reconciliation with a controlled Microsoft Graph', () => {
  const slug = 'entra-' + randomUUID().slice(0, 8),
    other = 'entra-' + randomUUID().slice(0, 8);
  const schema = tenantService.getSchemaName(slug),
    app = Fastify();
  let auth: string, owner: string, actor: string;
  const entry = '/scim/v2/' + slug;
  const patch = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
  const send = (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    token: string,
    body?: Record<string, unknown>,
  ) =>
    app.inject({
      method,
      url,
      headers: {
        authorization: 'Bearer ' + token,
        ...(body
          ? { 'content-type': url.startsWith('/scim/') ? 'application/scim+json' : 'application/json' }
          : {}),
      },
      payload: body,
    });
  beforeAll(async () => {
    for (const tenant of [slug, other])
      await tenantService.create({
        slug: tenant,
        name: 'Directory test',
        adminName: 'Administrator',
        adminEmail: 'owner@example.test',
        adminPassword: randomUUID() + 'Aa1!',
      });
    owner = (await pool.query(`SELECT id FROM ${schema}.users WHERE email='owner@example.test'`)).rows[0].id;
    actor = (
      await pool.query(
        `INSERT INTO ${schema}.users(email,name,status) VALUES ('agent@example.test','Agent','active') RETURNING id`,
      )
    ).rows[0].id;
    await app.register(jwt, { secret: 'local-directory-fixture-for-signed-access-tokens' });
    await app.register(directoryRoutes, { prefix: '/v1/directory' });
    await app.register(scimRoutes, { prefix: '/scim/v2/:tenant' });
    app.get('/private', { preHandler: authenticate }, async () => ({ ok: true }));
    await app.ready();
    auth = app.jwt.sign({
      userId: owner,
      tenantSlug: slug,
      tenantId: randomUUID(),
      email: 'owner@example.test',
      roles: ['admin'],
    });
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await app.close();
    try {
      await tenantService.delete(slug);
      await tenantService.delete(other);
    } finally {
      await pool.end();
    }
  });
  it('isolates the machine credential, actor permissions, native identities and authenticates the actual Entra lifecycle', async () => {
    const agent = app.jwt.sign({
      userId: actor,
      tenantSlug: slug,
      tenantId: randomUUID(),
      email: 'agent@example.test',
      roles: ['requester'],
    });
    expect((await send('POST', '/v1/directory/token', agent)).statusCode).toBe(403);
    const key = (await send('POST', '/v1/directory/token', auth)).json().token;
    expect((await send('GET', '/scim/v2/' + other + '/Users', key)).statusCode).toBe(401);
    expect((await send('GET', '/v1/directory', key)).statusCode).toBe(401);
    expect((await send('GET', entry + '/Users', auth)).statusCode).toBe(401);
    expect((await send('GET', entry + '/ServiceProviderConfig', key)).json().patch.supported).toBe(true);
    const created = await send('POST', entry + '/Users', key, {
      userName: 'Provisioned@example.test',
      displayName: 'Provisioned',
      externalId: 'azure-100',
      active: true,
      roles: ['admin'],
    });
    expect(created.statusCode, created.body).toBe(201);
    const uid = created.json().id;
    expect((await send('POST', entry + '/Users', key, { userName: 'owner@example.test' })).statusCode).toBe(
      409,
    );
    expect(
      (
        await send('PATCH', entry + '/Users/' + owner, key, {
          schemas: [patch],
          Operations: [{ op: 'Replace', path: 'active', value: false }],
        })
      ).statusCode,
    ).toBe(404);
    const matches = await send(
      'GET',
      entry +
        '/Users?filter=' +
        encodeURIComponent('userName eq "Provisioned@example.test"') +
        '&startIndex=1&count=1',
      key,
    );
    expect(matches.json()).toMatchObject({ totalResults: 1, Resources: [{ id: uid, active: true }] });
    const roles = await pool.query(
      `SELECT r.name FROM ${schema}.user_roles ur JOIN ${schema}.roles r ON r.id=ur.role_id WHERE ur.user_id=$1`,
      [uid],
    );
    expect(roles.rows.map((r) => r.name)).toEqual(['requester']);
    const group = await send('POST', entry + '/Groups', key, {
      displayName: 'Workspace engineering',
      externalId: 'azure-group',
      members: [{ value: uid }],
    });
    expect(group.statusCode, group.body).toBe(201);
    const gid = group.json().id;
    const invalid = await send('PATCH', entry + '/Groups/' + gid, key, {
      schemas: [patch],
      Operations: [
        { op: 'Replace', path: 'displayName', value: 'Should roll back' },
        { op: 'Add', path: 'members', value: [{ value: owner }] },
      ],
    });
    expect(invalid.statusCode).toBe(400);
    expect((await send('GET', entry + '/Groups/' + gid, key)).json().displayName).toBe(
      'Workspace engineering',
    );
    const removed = await send('PATCH', entry + '/Groups/' + gid, key, {
      schemas: [patch],
      Operations: [{ op: 'Remove', path: 'members[value eq "' + uid + '"]' }],
    });
    expect(removed.json().members).toEqual([]);
    const provider = (
      await pool.query(`INSERT INTO ${schema}.sso_providers(name,provider_type,provider_name,configuration,auto_create_users)
      VALUES ('Directory login','oidc','azure_ad','{}',false) RETURNING id`)
    ).rows[0].id;
    const session = await issueSSOSession(
      slug,
      provider,
      {
        subject: 'immutable-user',
        issuer: 'https://fixture.example.test',
        email: 'provisioned@example.test',
        name: 'Provisioned',
      },
      (p) => app.jwt.sign(p),
    );
    const refreshed = await authService.refresh(session.refreshToken, slug, (p) => app.jwt.sign(p));
    const before = refreshed.accessToken;
    expect(app.jwt.decode<{ directoryVersion: number }>(session.accessToken)?.directoryVersion).toBe(1);
    expect(app.jwt.decode<{ directoryVersion: number }>(before)?.directoryVersion).toBe(1);
    expect((await send('GET', '/private', before)).statusCode).toBe(200);
    expect(
      (
        await send('PATCH', entry + '/Users/' + uid, key, {
          schemas: [patch],
          Operations: [{ op: 'Replace', path: 'active', value: 'False' }],
        })
      ).json().active,
    ).toBe(false);
    expect((await send('GET', '/private', before)).statusCode).toBe(401);
    await expect(authService.refresh(refreshed.refreshToken, slug, (p) => app.jwt.sign(p))).rejects.toThrow();
    expect((await send('DELETE', entry + '/Users/' + uid, key)).statusCode).toBe(204);
    expect((await send('GET', entry + '/Users/' + uid, key)).statusCode).toBe(404);
    expect(
      (
        await send('POST', entry + '/Users', key, {
          userName: 'provisioned@example.test',
          externalId: 'azure-100',
          active: true,
        })
      ).json().id,
    ).toBe(uid);
    expect((await send('GET', '/private', before)).statusCode).toBe(401);
    const rotated = (await send('POST', '/v1/directory/token', auth)).json().token;
    expect(rotated).not.toEqual(key);
    expect((await send('GET', entry + '/Users', key)).statusCode).toBe(401);
    expect((await send('DELETE', '/v1/directory/token', auth)).statusCode).toBe(200);
    expect((await send('GET', entry + '/Users', rotated)).statusCode).toBe(401);
  });
  it('previews and applies paginated Graph state, detects collisions and refuses stale or on-behalf-of previews', async () => {
    const uid = randomUUID(),
      gid = randomUUID(),
      tenantId = randomUUID(),
      clientId = randomUUID(),
      secret = 'fixture-application-secret';
    const settings = await send('PUT', '/v1/directory/connection', auth, {
      tenantId,
      clientId,
      clientSecret: secret,
    });
    expect(settings.statusCode, settings.body).toBe(200);
    expect(settings.body).not.toContain(secret);
    expect(
      (await pool.query(`SELECT client_secret FROM ${schema}.directory_config`)).rows[0].client_secret,
    ).not.toBe(secret);
    let collision = false,
      listed = true;
    const seen: string[] = [];
    const get = vi.fn(async (path: string | URL, opts: RequestInit) => {
      const url = new URL(path);
      seen.push(url.href);
      if (url.origin === 'https://login.microsoftonline.com') {
        expect(url.pathname).toBe('/' + tenantId + '/oauth2/v2.0/token');
        expect(new URLSearchParams(opts.body as URLSearchParams).get('client_secret')).toBe(secret);
        return Response.json({ access_token: 'controlled-graph-token' });
      }
      expect(url.origin).toBe('https://graph.microsoft.com');
      expect((opts.headers as Record<string, string>).authorization).toBe('Bearer controlled-graph-token');
      if (url.searchParams.get('$top') === '1') return Response.json({ value: [] });
      if (url.pathname.endsWith('/users'))
        return Response.json(
          url.searchParams.has('$skiptoken')
            ? { value: [] }
            : {
                value: listed
                  ? [
                      {
                        id: uid,
                        displayName: 'Cloud agent',
                        userPrincipalName: collision ? 'owner@example.test' : 'graph@example.test',
                        accountEnabled: true,
                      },
                    ]
                  : [],
                '@odata.nextLink': 'https://graph.microsoft.com/v1.0/users?$skiptoken=2',
              },
        );
      if (url.pathname.endsWith('/groups'))
        return Response.json({ value: listed ? [{ id: gid, displayName: 'Cloud team' }] : [] });
      expect(url.pathname).toBe('/v1.0/groups/' + gid + '/members/microsoft.graph.user');
      return Response.json({ value: [{ id: uid }] });
    });
    vi.stubGlobal('fetch', get);
    expect((await send('POST', '/v1/directory/test', auth)).json().connected).toBe(true);
    const preview = async () => (await send('POST', '/v1/directory/preview', auth)).json();
    const apply = (id: string) => send('POST', '/v1/directory/apply', auth, { previewId: id });
    collision = true;
    const conflict = await preview();
    expect(conflict.changes).toContainEqual(expect.objectContaining({ action: 'conflict' }));
    expect((await apply(conflict.id)).statusCode).toBe(409);
    collision = false;
    const first = await preview();
    expect(first.changes.map((x: { action: string }) => x.action)).toEqual(['create', 'create']);
    expect(
      (await pool.query(`SELECT id FROM ${schema}.users WHERE email='graph@example.test'`)).rows,
    ).toHaveLength(0);
    const stale = await preview();
    expect((await apply(first.id)).statusCode).toBe(409);
    expect((await apply(stale.id)).json().applied).toBe(2);
    expect((await apply(stale.id)).statusCode).toBe(409);
    expect((await preview()).changes).toEqual([]);
    expect(
      (
        await pool.query(
          `SELECT u.email FROM ${schema}.group_members gm JOIN ${schema}.users u ON u.id=gm.user_id JOIN ${schema}.groups g ON gm.group_id=g.id WHERE g.name='Cloud team'`,
        )
      ).rows,
    ).toEqual([{ email: 'graph@example.test' }]);
    listed = false;
    const gone = await preview();
    expect(gone.changes.map((x: { action: string }) => x.action).sort()).toEqual(['deactivate', 'retire']);
    expect((await apply(gone.id)).json().applied).toBe(2);
    expect((await preview()).changes).toEqual([]);
    expect((await send('GET', '/v1/directory', auth)).json().reconciled_at).toBeTruthy();
    expect(seen.some((url) => url.includes('$skiptoken'))).toBe(true);
    expect((await send('DELETE', '/v1/directory/connection', auth)).json().graph_configured).toBe(false);
  });
  it('ends the tracked session and audits it when the directory deactivates a person', async () => {
    const key = (await send('POST', '/v1/directory/token', auth)).json().token;
    const created = await send('POST', entry + '/Users', key, {
      userName: 'leaver@example.test', displayName: 'Leaver', externalId: 'azure-leaver', active: true,
    });
    expect(created.statusCode, created.body).toBe(201);
    const uid = created.json().id;
    const session = (
      await pool.query(
        `INSERT INTO ${schema}.auth_sessions(user_id,expires_at) VALUES ($1,now()+interval '1 day') RETURNING id`,
        [uid],
      )
    ).rows[0].id;
    await pool.query(
      `INSERT INTO ${schema}.refresh_tokens(user_id,session_id,token_hash,expires_at) VALUES ($1,$2,$3,now()+interval '1 day')`,
      [uid, session, randomUUID()],
    );
    const patched = await send('PATCH', entry + '/Users/' + uid, key, {
      schemas: [patch],
      Operations: [{ op: 'Replace', path: 'active', value: false }],
    });
    expect(patched.statusCode, patched.body).toBe(200);
    const row = (await pool.query(`SELECT revoked_reason FROM ${schema}.auth_sessions WHERE id=$1`, [session])).rows[0];
    expect(row.revoked_reason).toBe('directory_sync');
    await vi.waitFor(async () => {
      const audit = await pool.query(
        `SELECT metadata FROM ${schema}.audit_logs WHERE action='token_revoked' AND user_id=$1`,
        [uid],
      );
      expect(audit.rows.map((r) => r.metadata)).toEqual([
        expect.objectContaining({ reason: 'directory_sync', sessions: 1, tokens: 1 }),
      ]);
    });
  });
});
