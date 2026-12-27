import { describe, it, expect, vi, beforeEach } from 'vitest';
import crypto from 'crypto';

/**
 * Refresh token lifecycle: rotation, reuse detection, Redis revocation list,
 * session tracking, optional device binding and auth audit events.
 * The pool, Redis and the audit service are mocked; see
 * tests/integration/auth-token-lifecycle.db.test.ts for the same flows on PostgreSQL.
 */

const mockQuery = vi.fn();
const txControl = /^\s*(BEGIN|COMMIT|ROLLBACK)/i;
const mockClientQuery = (sql: string, ...rest: unknown[]) =>
  txControl.test(sql) ? Promise.resolve({ rows: [] }) : mockQuery(sql, ...rest);
vi.mock('../../../src/config/database.js', () => ({
  pool: {
    query: (...args: unknown[]) => mockQuery(...args),
    connect: () => Promise.resolve({ query: mockClientQuery, release: vi.fn() }),
  },
}));

const redisData = new Map<string, string>();
const redisTtl = new Map<string, number>();
vi.mock('../../../src/config/redis.js', () => ({
  redis: {
    get: vi.fn((key: string) => Promise.resolve(redisData.get(key) ?? null)),
    setex: vi.fn((key: string, ttl: number, value: string) => {
      redisData.set(key, value);
      redisTtl.set(key, ttl);
      return Promise.resolve('OK');
    }),
    del: vi.fn((...keys: string[]) => {
      keys.flat().forEach((k) => redisData.delete(k));
      return Promise.resolve(1);
    }),
  },
}));

const mockConfig = vi.hoisted(() => ({
  jwt: { secret: 'x'.repeat(40), accessExpiry: '15m', refreshExpiry: '7d', deviceBinding: true },
  redis: { url: 'redis://localhost:6379' },
}));
vi.mock('../../../src/config/index.js', () => ({ config: mockConfig }));

vi.mock('../../../src/services/tenant.js', () => ({
  tenantService: {
    findBySlug: vi.fn(),
    getSchemaName: vi.fn(),
  },
}));
vi.mock('../../../src/services/email.js', () => ({ emailService: {} }));
const mockAuditLogSafe = vi.fn().mockResolvedValue('audit-1');
vi.mock('../../../src/services/audit.js', () => ({
  auditService: { logSafe: (...args: unknown[]) => mockAuditLogSafe(...args) },
}));
vi.mock('../../../src/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { AuthService } from '../../../src/services/auth.js';
import { tenantService } from '../../../src/services/tenant.js';
import { tokenRevocation, refreshTokenKey, sessionKey, minVersionKey } from '../../../src/services/token-revocation.js';
import { authenticate } from '../../../src/middleware/auth.js';
import { computeDeviceFingerprint } from '../../../src/lib/device-fingerprint.js';
import { parseDurationSeconds } from '../../../src/lib/duration.js';

const sha = (t: string) => crypto.createHash('sha256').update(t).digest('hex');
const future = () => new Date(Date.now() + 3600_000);
const auditActions = () => mockAuditLogSafe.mock.calls.map((c) => (c[1] as { action: string }).action);
const auditEntry = (action: string) =>
  mockAuditLogSafe.mock.calls.map((c) => c[1] as Record<string, any>).find((e) => e.action === action);

const device = { ipAddress: '203.0.113.7', userAgent: 'Mozilla/5.0 (X11)', deviceId: 'dev-1', requestId: 'req-1' };

const liveToken = (o: Record<string, unknown> = {}) => ({
  id: 'rt-1', user_id: 'user-1', session_id: 'session-1', generation: 2,
  expires_at: future(), revoked_at: null, rotated_at: null, ...o,
});
const liveSession = (o: Record<string, unknown> = {}) => ({
  id: 'session-1', user_id: 'user-1', token_version: 0,
  device_fingerprint: computeDeviceFingerprint(device.userAgent, device.deviceId),
  ip_address: device.ipAddress, user_agent: device.userAgent,
  expires_at: future(), revoked_at: null, ...o,
});
const userRow = (o: Record<string, unknown> = {}) => ({
  id: 'user-1', email: 'user@example.com', status: 'active', refresh_token_version: 0, roles: ['user'], ...o,
});

describe('token lifecycle', () => {
  let auth: AuthService;
  const sign = vi.fn();

  beforeEach(() => {
    mockQuery.mockReset();
    mockAuditLogSafe.mockClear();
    sign.mockReset().mockReturnValue('jwt');
    redisData.clear();
    redisTtl.clear();
    mockConfig.jwt.deviceBinding = true;
    auth = new AuthService();
    vi.mocked(tenantService.findBySlug).mockResolvedValue({ id: 'tenant-1', slug: 'acme' } as never);
    vi.mocked(tenantService.getSchemaName).mockReturnValue('tenant_acme');
  });

  describe('helpers', () => {
    it('parses JWT style durations', () => {
      expect(parseDurationSeconds('15m', 1)).toBe(900);
      expect(parseDurationSeconds('1h', 1)).toBe(3600);
      expect(parseDurationSeconds('7d', 1)).toBe(604800);
      expect(parseDurationSeconds('90', 1)).toBe(90);
      expect(parseDurationSeconds('soon', 42)).toBe(42);
    });

    it('fingerprints differ by User-Agent and by device id', () => {
      const a = computeDeviceFingerprint('UA-1', 'dev-1');
      expect(a).toMatch(/^[0-9a-f]{64}$/);
      expect(computeDeviceFingerprint('UA-1', 'dev-1')).toBe(a);
      expect(computeDeviceFingerprint('UA-2', 'dev-1')).not.toBe(a);
      expect(computeDeviceFingerprint('UA-1', 'dev-2')).not.toBe(a);
    });
  });

  describe('Redis revocation list', () => {
    it('stores refresh token revocations with the refresh lifetime as TTL', async () => {
      await tokenRevocation.revokeRefreshToken('acme', 'abc');
      expect(redisData.has(refreshTokenKey('acme', 'abc'))).toBe(true);
      expect(redisTtl.get(refreshTokenKey('acme', 'abc'))).toBe(7 * 24 * 3600);
      expect(await tokenRevocation.isRefreshTokenRevoked('acme', 'abc')).toBe(true);
      expect(await tokenRevocation.isRefreshTokenRevoked('acme', 'other')).toBe(false);
    });

    it('stores session and version revocations for the access token lifetime only', async () => {
      await tokenRevocation.revokeSession('acme', 's1');
      await tokenRevocation.setMinimumVersion('acme', 'u1', 3);
      expect(redisTtl.get(sessionKey('acme', 's1'))).toBe(900);
      expect(redisTtl.get(minVersionKey('acme', 'u1'))).toBe(900);
    });

    it('rejects access tokens of a revoked session or an older token version', async () => {
      const base = { tenantSlug: 'acme', userId: 'u1' };
      expect(await tokenRevocation.isAccessTokenRevoked({ ...base, sid: 's1', rtv: 0 })).toBe(false);
      await tokenRevocation.revokeSession('acme', 's1');
      expect(await tokenRevocation.isAccessTokenRevoked({ ...base, sid: 's1', rtv: 0 })).toBe(true);
      expect(await tokenRevocation.isAccessTokenRevoked({ ...base, sid: 's2', rtv: 0 })).toBe(false);

      await tokenRevocation.setMinimumVersion('acme', 'u1', 2);
      expect(await tokenRevocation.isAccessTokenRevoked({ ...base, sid: 's2', rtv: 1 })).toBe(true);
      expect(await tokenRevocation.isAccessTokenRevoked({ ...base, sid: 's2', rtv: 2 })).toBe(false);
      // tokens issued before sessions existed carry neither claim and are not affected
      expect(await tokenRevocation.isAccessTokenRevoked(base)).toBe(false);
    });

    it('authenticate() refuses a validly signed token whose session was revoked', async () => {
      const payload = { userId: 'u1', tenantSlug: 'acme', email: 'a@b.c', roles: [], sid: 's1', rtv: 0 };
      const request = { user: payload, jwtVerify: vi.fn().mockResolvedValue(undefined) } as never;
      await expect(authenticate(request, {} as never)).resolves.toBeUndefined();

      await tokenRevocation.revokeSession('acme', 's1');
      await expect(authenticate(request, {} as never)).rejects.toThrow('Token has been revoked');
    });
  });

  describe('login (session tracking and issuance audit)', () => {
    it('records IP, User-Agent and device fingerprint on the session and audits token_issued', async () => {
      const bcrypt = (await import('bcrypt')).default;
      mockQuery.mockResolvedValueOnce({
        rows: [{
          id: 'user-1', email: 'user@example.com', name: 'U', status: 'active', auth_provider: 'local',
          password_hash: await bcrypt.hash('pw', 4), roles: ['user'], refresh_token_version: 4,
        }],
      });
      mockQuery.mockResolvedValueOnce({ rows: [] }); // last_login
      mockQuery.mockResolvedValueOnce({ rows: [{ id: 'session-9' }] }); // insert session
      mockQuery.mockResolvedValue({ rows: [] });

      const result = await auth.login({ tenantSlug: 'acme', email: 'user@example.com', password: 'pw', context: device }, sign);

      const sessionInsert = mockQuery.mock.calls.find((c) => String(c[0]).includes('auth_sessions'))!;
      expect(sessionInsert[1]).toEqual(expect.arrayContaining([
        'user-1', 4, device.ipAddress, device.userAgent, device.deviceId,
        computeDeviceFingerprint(device.userAgent, device.deviceId),
      ]));
      expect(sign).toHaveBeenCalledWith(expect.objectContaining({ sid: 'session-9', rtv: 4 }));
      expect(result.refreshToken).toHaveLength(128);

      const tokenInsert = mockQuery.mock.calls.find((c) => String(c[0]).includes('INSERT INTO tenant_acme.refresh_tokens'))!;
      expect(tokenInsert[1][1]).toBe('session-9');
      expect(tokenInsert[1][2]).toBe(sha(result.refreshToken)); // only the hash is stored

      const issued = auditEntry('token_issued')!;
      expect(issued).toMatchObject({ entityType: 'auth', userId: 'user-1', sessionId: 'session-9', ipAddress: device.ipAddress });
    });

    it('does not compute a fingerprint when device binding is off', async () => {
      mockConfig.jwt.deviceBinding = false;
      const bcrypt = (await import('bcrypt')).default;
      mockQuery.mockResolvedValueOnce({
        rows: [{ id: 'user-1', email: 'u@e.c', name: 'U', status: 'active', auth_provider: 'local', password_hash: await bcrypt.hash('pw', 4), roles: [] }],
      });
      mockQuery.mockResolvedValueOnce({ rows: [] });
      mockQuery.mockResolvedValueOnce({ rows: [{ id: 'session-1' }] });
      mockQuery.mockResolvedValue({ rows: [] });
      await auth.login({ tenantSlug: 'acme', email: 'u@e.c', password: 'pw', context: device }, sign);
      const sessionInsert = mockQuery.mock.calls.find((c) => String(c[0]).includes('auth_sessions'))!;
      expect(sessionInsert[1][6]).toBeNull();
    });
  });

  describe('refresh', () => {
    const queueHappyPath = () => {
      mockQuery.mockResolvedValueOnce({ rows: [liveToken()] }); // find token
      mockQuery.mockResolvedValueOnce({ rows: [liveSession()] }); // find session
      mockQuery.mockResolvedValueOnce({ rows: [userRow()] }); // user
      mockQuery.mockResolvedValueOnce({ rows: [liveToken()] }); // consume
      mockQuery.mockResolvedValueOnce({ rows: [] }); // touch
      mockQuery.mockResolvedValueOnce({ rows: [] }); // insert
    };

    it('rotates: consumes the presented token, stores only the hash of the next one at generation+1', async () => {
      queueHappyPath();
      const result = await auth.refresh('old-token', 'acme', sign, device);

      expect(result.refreshToken).not.toBe('old-token');
      expect(result.refreshToken).toHaveLength(128);
      expect(mockQuery.mock.calls[0][1]).toEqual([sha('old-token')]);
      expect(mockQuery.mock.calls[3][1]).toEqual([sha('old-token')]);
      const insert = mockQuery.mock.calls[5];
      expect(insert[1]).toEqual(['user-1', 'session-1', sha(result.refreshToken), 3, expect.any(Date)]);
      expect(auditActions()).toEqual(['token_refreshed']);
      expect(auditEntry('token_refreshed')).toMatchObject({ sessionId: 'session-1', newValues: { sessionId: 'session-1', generation: 3 } });
    });

    it('detects reuse of an already rotated token: revokes the session everywhere and audits it', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [liveToken({ rotated_at: new Date(), revoked_at: new Date() })] });
      mockQuery.mockResolvedValueOnce({ rows: [{ id: 'session-1' }] }); // revoke session
      mockQuery.mockResolvedValueOnce({ rows: [{ token_hash: 'live-hash' }] }); // revoke its tokens

      await expect(auth.refresh('stolen', 'acme', sign, device)).rejects.toThrow('Invalid or expired refresh token');

      expect(mockQuery.mock.calls[1][0]).toContain('auth_sessions SET revoked_at');
      expect(mockQuery.mock.calls[1][1]).toEqual(['session-1', 'reuse_detected', null]);
      expect(redisData.has(sessionKey('acme', 'session-1'))).toBe(true);
      expect(redisData.has(refreshTokenKey('acme', 'live-hash'))).toBe(true);
      expect(auditEntry('token_reuse_detected')).toMatchObject({ severity: 'high', outcome: 'denied', sessionId: 'session-1', userId: 'user-1' });
      expect(sign).not.toHaveBeenCalled();
    });

    it('treats losing the rotation race as reuse', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [liveToken()] });
      mockQuery.mockResolvedValueOnce({ rows: [liveSession()] });
      mockQuery.mockResolvedValueOnce({ rows: [userRow()] });
      mockQuery.mockResolvedValueOnce({ rows: [] }); // consume: someone else got it first
      mockQuery.mockResolvedValueOnce({ rows: [{ id: 'session-1' }] });
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await expect(auth.refresh('raced', 'acme', sign, device)).rejects.toThrow('Invalid or expired refresh token');
      expect(auditActions()).toContain('token_reuse_detected');
      expect(redisData.has(sessionKey('acme', 'session-1'))).toBe(true);
    });

    it('rejects a token on the Redis revocation list without touching the database', async () => {
      await tokenRevocation.revokeRefreshToken('acme', sha('revoked-token'));
      await expect(auth.refresh('revoked-token', 'acme', sign, device)).rejects.toThrow('Invalid or expired refresh token');
      expect(mockQuery).not.toHaveBeenCalled();
      expect(auditEntry('token_refresh_failed')).toMatchObject({ outcome: 'failure', metadata: { reason: 'revoked' } });
    });

    it('rejects unknown, expired and revoked-session tokens', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });
      await expect(auth.refresh('nope', 'acme', sign, device)).rejects.toThrow('Invalid or expired refresh token');

      mockQuery.mockResolvedValueOnce({ rows: [liveToken({ expires_at: new Date(Date.now() - 1000) })] });
      await expect(auth.refresh('old', 'acme', sign, device)).rejects.toThrow('Invalid or expired refresh token');

      mockQuery.mockResolvedValueOnce({ rows: [liveToken()] });
      mockQuery.mockResolvedValueOnce({ rows: [liveSession({ revoked_at: new Date() })] });
      await expect(auth.refresh('dead-session', 'acme', sign, device)).rejects.toThrow('Invalid or expired refresh token');
      expect(auditActions().filter((a) => a === 'token_refresh_failed')).toHaveLength(3);
    });

    it('rejects a session issued under an older refresh_token_version', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [liveToken()] });
      mockQuery.mockResolvedValueOnce({ rows: [liveSession({ token_version: 1 })] });
      mockQuery.mockResolvedValueOnce({ rows: [userRow({ refresh_token_version: 2 })] });
      mockQuery.mockResolvedValue({ rows: [] });
      await expect(auth.refresh('t', 'acme', sign, device)).rejects.toThrow('Invalid or expired refresh token');
      expect(auditEntry('token_refresh_failed')).toMatchObject({ metadata: { reason: 'version_mismatch' } });
    });

    describe('device binding', () => {
      it('refuses a refresh from a different device and revokes the session', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [liveToken()] });
        mockQuery.mockResolvedValueOnce({ rows: [liveSession()] });
        mockQuery.mockResolvedValueOnce({ rows: [userRow()] });
        mockQuery.mockResolvedValueOnce({ rows: [{ id: 'session-1' }] });
        mockQuery.mockResolvedValueOnce({ rows: [] });

        await expect(
          auth.refresh('t', 'acme', sign, { ...device, deviceId: 'attacker-laptop' })
        ).rejects.toThrow('Invalid or expired refresh token');

        expect(auditEntry('device_mismatch')).toMatchObject({ severity: 'high', outcome: 'denied', sessionId: 'session-1' });
        expect(redisData.has(sessionKey('acme', 'session-1'))).toBe(true);
        expect(sign).not.toHaveBeenCalled();
      });

      it('refuses a different User-Agent with the same device id', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [liveToken()] });
        mockQuery.mockResolvedValueOnce({ rows: [liveSession()] });
        mockQuery.mockResolvedValueOnce({ rows: [userRow()] });
        mockQuery.mockResolvedValue({ rows: [] });
        await expect(auth.refresh('t', 'acme', sign, { ...device, userAgent: 'curl/8' })).rejects.toThrow();
        expect(auditActions()).toContain('device_mismatch');
      });

      it('does not enforce binding when it is switched off', async () => {
        mockConfig.jwt.deviceBinding = false;
        queueHappyPath();
        await expect(auth.refresh('t', 'acme', sign, { ...device, deviceId: 'other' })).resolves.toBeDefined();
      });

      it('does not bind sessions created without a fingerprint', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [liveToken()] });
        mockQuery.mockResolvedValueOnce({ rows: [liveSession({ device_fingerprint: null })] });
        mockQuery.mockResolvedValueOnce({ rows: [userRow()] });
        mockQuery.mockResolvedValueOnce({ rows: [liveToken()] });
        mockQuery.mockResolvedValue({ rows: [] });
        await expect(auth.refresh('t', 'acme', sign, { ...device, deviceId: 'other' })).resolves.toBeDefined();
      });
    });
  });

  describe('revocation', () => {
    it('logout ends the session, lists the token and audits token_revoked', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [{ user_id: 'user-1', session_id: 'session-1' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ id: 'session-1' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ token_hash: 'h' }] });

      await auth.logout('tok', 'acme', device);

      expect(redisData.has(refreshTokenKey('acme', sha('tok')))).toBe(true);
      expect(redisData.has(sessionKey('acme', 'session-1'))).toBe(true);
      expect(auditEntry('token_revoked')).toMatchObject({ sessionId: 'session-1', metadata: { reason: 'logout' } });
    });

    it('revoking all of a user bumps the version and lists sessions, tokens and the minimum version in Redis', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [{ refresh_token_version: 5 }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ id: 's1' }, { id: 's2' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ token_hash: 'a' }, { token_hash: 'b' }] });

      const count = await auth.revokeAllSessions('acme', 'user-1', 'admin_revoked', { userId: 'admin-1' }, device);

      expect(count).toBe(2);
      expect(redisData.get(minVersionKey('acme', 'user-1'))).toBe('5');
      expect(redisData.has(sessionKey('acme', 's1'))).toBe(true);
      expect(redisData.has(sessionKey('acme', 's2'))).toBe(true);
      expect(redisData.has(refreshTokenKey('acme', 'a'))).toBe(true);
      expect(redisData.has(refreshTokenKey('acme', 'b'))).toBe(true);
      expect(auditEntry('token_revoked')).toMatchObject({
        userId: 'admin-1', metadata: { reason: 'admin_revoked', targetUserId: 'user-1', sessions: 2 },
      });
    });

    it('revoking a session that is not the caller\'s is a not found', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });
      await expect(auth.revokeSession('acme', 'user-1', 'someone-elses', { userId: 'user-1' })).rejects.toThrow(/not found/i);
      expect(mockQuery.mock.calls[0][1]).toEqual(['someone-elses', 'revoked', 'user-1']);
    });

    it('keeps working when Redis is down (database stays authoritative)', async () => {
      const { redis } = await import('../../../src/config/redis.js');
      vi.mocked(redis.setex).mockRejectedValueOnce(new Error('down'));
      vi.mocked(redis.get).mockRejectedValueOnce(new Error('down'));
      await expect(tokenRevocation.revokeSession('acme', 's1')).resolves.toBeUndefined();
      await expect(tokenRevocation.isRefreshTokenRevoked('acme', 'x')).resolves.toBe(false);
    });
  });

  describe('audit of every issuance, refusal and revocation', () => {
    it('audits a refresh refused because the account is not active', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [liveToken()] });
      mockQuery.mockResolvedValueOnce({ rows: [liveSession()] });
      mockQuery.mockResolvedValueOnce({ rows: [userRow({ status: 'inactive' })] });

      await expect(auth.refresh('t', 'acme', sign, device)).rejects.toThrow('Account is not active');

      expect(auditEntry('token_refresh_failed')).toMatchObject({
        userId: 'user-1', sessionId: 'session-1', outcome: 'denied', metadata: { reason: 'account_inactive' },
      });
    });

    it('audits the revocation a password change causes', async () => {
      const bcrypt = (await import('bcrypt')).default;
      mockQuery.mockResolvedValueOnce({ rows: [{ password_hash: await bcrypt.hash('old', 4) }] });
      mockQuery.mockResolvedValueOnce({ rows: [] });
      mockQuery.mockResolvedValueOnce({ rows: [{ refresh_token_version: 3 }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ id: 's1' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ token_hash: 'a' }] });

      await auth.changePassword('user-1', 'old', 'new-password', 'tenant_acme', 'acme', device);

      expect(auditEntry('token_revoked')).toMatchObject({
        userId: 'user-1', ipAddress: device.ipAddress,
        metadata: { reason: 'password_changed', targetUserId: 'user-1', sessions: 1 },
      });
    });

    it('ends and audits the sessions of an SSO sign-out', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [{ id: 'session-1', user_id: 'user-1' }] }); // sessions of the SSO sign-in
      mockQuery.mockResolvedValueOnce({ rows: [{ id: 'session-1' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ token_hash: 'h' }] });

      await auth.endSsoSessions('acme', { ssoSessionId: 'sso-1', userId: 'user-1' }, 'sso_logout', device);

      expect(mockQuery.mock.calls[0][1]).toEqual(['sso-1', 'user-1']);
      expect(redisData.has(sessionKey('acme', 'session-1'))).toBe(true);
      expect(redisData.has(refreshTokenKey('acme', 'h'))).toBe(true);
      expect(auditEntry('token_revoked')).toMatchObject({ sessionId: 'session-1', metadata: { reason: 'sso_logout' } });
    });
  });

  describe('device binding of SSO sessions', () => {
    const unbound = (token: Record<string, unknown>) => {
      mockQuery.mockResolvedValueOnce({ rows: [liveToken(token)] });
      mockQuery.mockResolvedValueOnce({ rows: [{ ok: 1 }] }); // SSO session still valid
      mockQuery.mockResolvedValueOnce({ rows: [liveSession({ device_fingerprint: null })] });
      mockQuery.mockResolvedValueOnce({ rows: [userRow()] });
      mockQuery.mockResolvedValueOnce({ rows: [liveToken(token)] });
      mockQuery.mockResolvedValue({ rows: [] });
    };
    const binds = () => mockQuery.mock.calls.filter(([sql]) => String(sql).includes('SET device_id = $2'));

    it('binds the session to the device of the first refresh', async () => {
      unbound({ sso_session_id: 'sso-1', generation: 0 });
      await auth.refresh('t', 'acme', sign, device);
      expect(binds()).toHaveLength(1);
      expect(binds()[0][1]).toEqual([
        'session-1', 'dev-1', computeDeviceFingerprint(device.userAgent, device.deviceId),
      ]);
    });

    it('does not bind a later refresh of a session that started unbound', async () => {
      unbound({ sso_session_id: 'sso-1', generation: 1 });
      await auth.refresh('t', 'acme', sign, device);
      expect(binds()).toHaveLength(0);
    });
  });
});
