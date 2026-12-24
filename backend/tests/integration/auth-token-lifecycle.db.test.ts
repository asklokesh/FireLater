import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';

/**
 * Refresh token lifecycle against a real PostgreSQL database, through the
 * real auth routes: login, rotation, reuse detection, device binding,
 * session listing and revocation, access-token revocation and the auth audit
 * endpoint. Redis is the in-memory mock from tests/setup.ts.
 *
 * Runs only when AUTH_DB_TEST_URL points at a database migrated with
 * `npm run migrate` (it creates and drops its own tenant); skipped otherwise.
 */
const DB_URL = process.env.AUTH_DB_TEST_URL;
if (DB_URL) {
  process.env.DATABASE_URL = DB_URL;
  process.env.AUTH_DEVICE_BINDING = 'true';
  process.env.JWT_SECRET = 'lifecycle-test-secret-lifecycle-test-secret';
}

describe.skipIf(!DB_URL)('refresh token lifecycle on PostgreSQL', () => {
  const slug = `tok${Date.now().toString(36)}`;
  const schema = `tenant_${slug}`;
  const email = `admin@${slug}.test`;
  const password = 'Str0ng!Passw0rd#2026';
  const UA = 'LifecycleTest/1.0';
  let app: FastifyInstance;
  let pool: typeof import('../../src/config/database.js')['pool'];
  let tenantService: typeof import('../../src/services/tenant.js')['tenantService'];
  let userId: string;

  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;

  const cookieOf = (res: { cookies: Array<{ name: string; value: string }> }) =>
    res.cookies.find((c) => c.name === 'refreshToken')?.value as string;

  const login = async (deviceId = 'laptop-1', ua = UA) => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: { 'user-agent': ua, 'x-device-id': deviceId },
      payload: { tenant: slug, email, password },
    });
    expect(res.statusCode).toBe(200);
    return { access: res.json().accessToken as string, refresh: cookieOf(res) };
  };

  const refresh = (token: string, deviceId = 'laptop-1', ua = UA) =>
    app.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      headers: { 'user-agent': ua, 'x-device-id': deviceId, 'x-tenant-slug': slug },
      cookies: { refreshToken: token },
      payload: {},
    });

  const me = (access: string) =>
    app.inject({ method: 'GET', url: '/v1/auth/me', headers: { authorization: `Bearer ${access}` } });

  const waitForAudit = async (action: string, min = 1) => {
    for (let i = 0; i < 50; i++) {
      const rows = await q(`SELECT 1 FROM ${schema}.audit_logs WHERE action = $1`, [action]);
      if (rows.length >= min) return;
      await new Promise((r) => setTimeout(r, 100));
    }
  };

  beforeAll(async () => {
    const Fastify = (await import('fastify')).default;
    const jwt = (await import('@fastify/jwt')).default;
    const cookie = (await import('@fastify/cookie')).default;
    const { default: errorHandlerPlugin } = await import('../../src/plugins/errorHandler.js');
    const { default: authRoutes } = await import('../../src/routes/auth.js');
    pool = (await import('../../src/config/database.js')).pool;
    tenantService = (await import('../../src/services/tenant.js')).tenantService;

    app = Fastify({ logger: false });
    await app.register(cookie, { secret: 'cookie-secret' });
    await app.register(jwt, { secret: process.env.JWT_SECRET!, sign: { expiresIn: '1h' } });
    await app.register(errorHandlerPlugin);
    await app.register(authRoutes, { prefix: '/v1/auth' });
    await app.ready();

    await tenantService.create({ name: 'Token lifecycle', slug, adminEmail: email, adminName: 'Admin', adminPassword: password });
    userId = (await q(`SELECT id FROM ${schema}.users WHERE email = $1`, [email]))[0].id;
  });

  afterAll(async () => {
    if (app) await app.close();
    if (tenantService) await tenantService.delete(slug).catch(() => undefined);
  });

  it('a fresh tenant has the version column, sessions table and rotation columns', async () => {
    const cols = async (table: string) =>
      (await q(`SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2`, [schema, table]))
        .map((r) => r.column_name as string);
    expect(await cols('users')).toContain('refresh_token_version');
    expect(await cols('auth_sessions')).toEqual(expect.arrayContaining(['ip_address', 'user_agent', 'device_fingerprint', 'revoked_at']));
    expect(await cols('refresh_tokens')).toEqual(expect.arrayContaining(['session_id', 'generation', 'rotated_at']));
    expect((await q(`SELECT refresh_token_version FROM ${schema}.users WHERE id = $1`, [userId]))[0].refresh_token_version).toBe(0);
  });

  it('login creates a tracked session and a refresh token that is stored only as a hash', async () => {
    const { access, refresh: token } = await login();
    expect(token).toBeTruthy();
    const sessions = await q(`SELECT * FROM ${schema}.auth_sessions WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ user_agent: UA, device_id: 'laptop-1', rotation_count: 0 });
    expect(sessions[0].ip_address).toBeTruthy();
    expect(sessions[0].device_fingerprint).toMatch(/^[0-9a-f]{64}$/);
    const tokens = await q(`SELECT token_hash, generation FROM ${schema}.refresh_tokens WHERE session_id = $1`, [sessions[0].id]);
    expect(tokens).toHaveLength(1);
    expect(tokens[0].token_hash).not.toBe(token);
    expect(tokens[0].generation).toBe(0);

    const list = await app.inject({ method: 'GET', url: '/v1/auth/sessions', headers: { authorization: `Bearer ${access}` } });
    expect(list.statusCode).toBe(200);
    expect(list.json().sessions).toHaveLength(1);
    expect(list.json().sessions[0]).toMatchObject({ current: true, deviceBound: true, userAgent: UA });
    expect(JSON.stringify(list.json())).not.toContain('token_hash');
    await app.inject({ method: 'POST', url: '/v1/auth/sessions/revoke-all', headers: { authorization: `Bearer ${access}` } });
  });

  it('rotates on refresh, and replaying the old token revokes the whole session', async () => {
    const first = await login();
    const r1 = await refresh(first.refresh);
    expect(r1.statusCode).toBe(200);
    const second = cookieOf(r1);
    expect(second).toBeTruthy();
    expect(second).not.toBe(first.refresh);
    const access2 = r1.json().accessToken as string;
    expect((await me(access2)).statusCode).toBe(200);

    const session = (await q(`SELECT * FROM ${schema}.auth_sessions WHERE revoked_at IS NULL`))[0];
    expect(session.rotation_count).toBe(1);
    expect((await q(`SELECT generation FROM ${schema}.refresh_tokens WHERE revoked_at IS NULL AND session_id = $1`, [session.id]))[0].generation).toBe(1);

    // The new token works once...
    const r2 = await refresh(second);
    expect(r2.statusCode).toBe(200);
    const third = cookieOf(r2);

    // ...and replaying an already used token is theft: everything in the session dies.
    const replay = await refresh(first.refresh);
    expect(replay.statusCode).toBe(401);
    expect((await refresh(third)).statusCode).toBe(401);
    expect((await q(`SELECT revoked_reason FROM ${schema}.auth_sessions WHERE id = $1`, [session.id]))[0].revoked_reason).toBe('reuse_detected');
    // The access token minted before the revocation is refused immediately, not after it expires.
    const afterReplay = await me(r2.json().accessToken);
    expect(afterReplay.statusCode).toBe(401);
    expect(afterReplay.json().message ?? afterReplay.body).toMatch(/revoked/i);

    await waitForAudit('token_reuse_detected');
    const events = (await q(`SELECT action, session_id, outcome FROM ${schema}.audit_logs WHERE entity_type = 'auth'`)).map((r) => r.action);
    expect(events).toEqual(expect.arrayContaining(['token_issued', 'token_refreshed', 'token_reuse_detected']));
  });

  it('device binding: a different device id or User-Agent cannot refresh and loses the session', async () => {
    const { refresh: token } = await login('laptop-1');
    const stolen = await refresh(token, 'attacker-box');
    expect(stolen.statusCode).toBe(401);
    // the rightful device is signed out too: the token may have leaked
    expect((await refresh(token, 'laptop-1')).statusCode).toBe(401);
    await waitForAudit('device_mismatch');
    expect((await q(`SELECT 1 FROM ${schema}.audit_logs WHERE action = 'device_mismatch' AND outcome = 'denied'`)).length).toBeGreaterThan(0);

    const again = await login('laptop-1');
    expect((await refresh(again.refresh, 'laptop-1', 'curl/8.0')).statusCode).toBe(401);
  });

  it('logout revokes the session and its access token', async () => {
    const { access, refresh: token } = await login();
    const res = await app.inject({
      method: 'POST', url: '/v1/auth/logout',
      headers: { authorization: `Bearer ${access}`, 'user-agent': UA }, cookies: { refreshToken: token },
    });
    expect(res.statusCode).toBe(200);
    expect((await refresh(token)).statusCode).toBe(401);
    expect((await me(access)).statusCode).toBe(401);
  });

  it('a user can list and revoke an individual session, but not someone else\'s', async () => {
    const a = await login('dev-a');
    const b = await login('dev-b');
    const list = await app.inject({ method: 'GET', url: '/v1/auth/sessions', headers: { authorization: `Bearer ${a.access}` } });
    const sessions = list.json().sessions as Array<{ id: string; current: boolean; deviceId: string }>;
    const other = sessions.find((s) => s.deviceId === 'dev-b')!;
    expect(sessions.filter((s) => s.current)).toHaveLength(1);

    const del = await app.inject({ method: 'DELETE', url: `/v1/auth/sessions/${other.id}`, headers: { authorization: `Bearer ${a.access}` } });
    expect(del.statusCode).toBe(200);
    expect((await refresh(b.refresh, 'dev-b')).statusCode).toBe(401);
    expect((await me(b.access)).statusCode).toBe(401);
    expect((await me(a.access)).statusCode).toBe(200);

    const unknown = await app.inject({ method: 'DELETE', url: `/v1/auth/sessions/${other.id}`, headers: { authorization: `Bearer ${a.access}` } });
    expect(unknown.statusCode).toBe(404);
    await app.inject({ method: 'POST', url: '/v1/auth/sessions/revoke-all', headers: { authorization: `Bearer ${a.access}` } });
  });

  it('changing the password bumps refresh_token_version and ends every session and access token', async () => {
    const a = await login('dev-a');
    const b = await login('dev-b');
    const before = (await q(`SELECT refresh_token_version v FROM ${schema}.users WHERE id = $1`, [userId]))[0].v;
    const res = await app.inject({
      method: 'PUT', url: '/v1/auth/password', headers: { authorization: `Bearer ${a.access}` },
      payload: { oldPassword: password, newPassword: 'An0ther!Passw0rd#2026' },
    });
    expect(res.statusCode).toBe(200);
    expect((await q(`SELECT refresh_token_version v FROM ${schema}.users WHERE id = $1`, [userId]))[0].v).toBe(before + 1);
    expect((await me(a.access)).statusCode).toBe(401);
    expect((await me(b.access)).statusCode).toBe(401);
    expect((await refresh(b.refresh, 'dev-b')).statusCode).toBe(401);
    expect(await q(`SELECT 1 FROM ${schema}.auth_sessions WHERE user_id = $1 AND revoked_at IS NULL`, [userId])).toHaveLength(0);
  });

  it('exposes auth events to administrators at GET /v1/auth/audit', async () => {
    // password was changed above
    const res = await app.inject({
      method: 'POST', url: '/v1/auth/login',
      headers: { 'user-agent': UA, 'x-device-id': 'dev-z' },
      payload: { tenant: slug, email, password: 'An0ther!Passw0rd#2026' },
    });
    expect(res.statusCode).toBe(200);
    const access = res.json().accessToken as string;
    await waitForAudit('token_revoked');
    await waitForAudit('token_issued', 5);

    const audit = await app.inject({ method: 'GET', url: '/v1/auth/audit?limit=100', headers: { authorization: `Bearer ${access}` } });
    expect(audit.statusCode).toBe(200);
    const actions = (audit.json().logs as Array<{ action: string; entity_type: string }>);
    expect(actions.every((l) => l.entity_type === 'auth')).toBe(true);
    expect(actions.map((l) => l.action)).toEqual(expect.arrayContaining(['token_issued', 'token_refreshed', 'token_revoked', 'token_reuse_detected', 'device_mismatch']));

    const filtered = await app.inject({ method: 'GET', url: '/v1/auth/audit?action=device_mismatch', headers: { authorization: `Bearer ${access}` } });
    expect((filtered.json().logs as Array<{ action: string }>).every((l) => l.action === 'device_mismatch')).toBe(true);

    // admin revoke of another user's sessions
    const adminRevoke = await app.inject({ method: 'POST', url: `/v1/auth/users/${userId}/revoke-sessions`, headers: { authorization: `Bearer ${access}` } });
    expect(adminRevoke.statusCode).toBe(200);
    expect(adminRevoke.json().revoked).toBeGreaterThanOrEqual(1);
    expect((await me(access)).statusCode).toBe(401);
  });

  it('rejects the audit endpoint without authentication', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/auth/audit' });
    expect(res.statusCode).toBe(401);
  });

  it('binds a registration to the deviceId sent in its body, so its first refresh is accepted', async () => {
    // Signed directly: earlier tests change the admin's password
    const tenantId = (await tenantService.findBySlug(slug))!.id;
    const access = app.jwt.sign({ userId, tenantSlug: slug, tenantId, email, roles: ['admin'] });
    const headers = { 'user-agent': UA, 'x-tenant-slug': slug };
    const registered = await app.inject({
      method: 'POST', url: '/v1/auth/register',
      headers: { ...headers, authorization: `Bearer ${access}` },
      payload: { email: `joiner@${slug}.test`, password, name: 'Joiner', deviceId: 'tablet-1' },
    });
    expect(registered.statusCode, registered.body).toBe(201);
    const res = await app.inject({
      method: 'POST', url: '/v1/auth/refresh', headers,
      cookies: { refreshToken: cookieOf(registered) }, payload: { deviceId: 'tablet-1' },
    });
    expect(res.statusCode, res.body).toBe(200);
  });
});
