import type { PoolClient } from 'pg';
import { pool } from '../config/database.js';

/** Where a login / refresh request came from. */
export interface ClientContext {
  ipAddress?: string;
  userAgent?: string;
  deviceId?: string;
  requestId?: string;
}

export interface AuthSession {
  id: string;
  user_id: string;
  token_version: number;
  ip_address: string | null;
  user_agent: string | null;
  device_id: string | null;
  device_fingerprint: string | null;
  rotation_count: number;
  created_at: Date;
  last_used_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
  revoked_reason: string | null;
}

export interface RefreshTokenRow {
  id: string;
  user_id: string;
  session_id: string | null;
  token_hash: string;
  generation: number;
  expires_at: Date;
  revoked_at: Date | null;
  rotated_at: Date | null;
  sso_session_id?: string | null;
}

type Queryable = Pick<PoolClient, 'query'> | typeof pool;

/**
 * Persistence for active sessions and the refresh tokens that belong to them.
 * `schema` is always the output of tenantService.getSchemaName().
 */
export class SessionRepository {
  async create(
    schema: string,
    params: {
      userId: string;
      tokenVersion: number;
      expiresAt: Date;
      ipAddress?: string;
      userAgent?: string;
      deviceId?: string;
      deviceFingerprint?: string | null;
    },
    db: Queryable = pool
  ): Promise<AuthSession> {
    const result = await db.query(
      `INSERT INTO ${schema}.auth_sessions
         (user_id, token_version, expires_at, ip_address, user_agent, device_id, device_fingerprint)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        params.userId,
        params.tokenVersion,
        params.expiresAt,
        params.ipAddress?.slice(0, 64) ?? null,
        params.userAgent ?? null,
        params.deviceId?.slice(0, 255) ?? null,
        params.deviceFingerprint ?? null,
      ]
    );
    return result.rows[0];
  }

  async findById(schema: string, sessionId: string, db: Queryable = pool): Promise<AuthSession | null> {
    const result = await db.query(`SELECT * FROM ${schema}.auth_sessions WHERE id = $1`, [sessionId]);
    return result.rows[0] ?? null;
  }

  async listActiveForUser(schema: string, userId: string): Promise<AuthSession[]> {
    const result = await pool.query(
      `SELECT * FROM ${schema}.auth_sessions
       WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > NOW()
       ORDER BY last_used_at DESC`,
      [userId]
    );
    return result.rows;
  }

  async bindDevice(
    schema: string,
    sessionId: string,
    deviceId: string | undefined,
    fingerprint: string,
    db: Queryable = pool
  ): Promise<void> {
    await db.query(
      `UPDATE ${schema}.auth_sessions SET device_id = $2, device_fingerprint = $3 WHERE id = $1`,
      [sessionId, deviceId?.slice(0, 255) ?? null, fingerprint]
    );
  }

  /** Active sessions that came from one SSO sign-in, or from any sign-in through a provider. */
  async findBySso(
    schema: string,
    filter: { ssoSessionId: string; userId: string } | { providerId: string }
  ): Promise<Array<{ id: string; user_id: string }>> {
    const bySession = 'ssoSessionId' in filter;
    const result = await pool.query(
      `SELECT DISTINCT s.id, s.user_id
       FROM ${schema}.auth_sessions s
       JOIN ${schema}.refresh_tokens rt ON rt.session_id = s.id
       JOIN ${schema}.sso_sessions ss ON ss.id = rt.sso_session_id
       WHERE s.revoked_at IS NULL AND ${bySession ? 'ss.id = $1 AND ss.user_id = $2' : 'ss.provider_id = $1'}`,
      bySession ? [filter.ssoSessionId, filter.userId] : [filter.providerId]
    );
    return result.rows;
  }

  /** Record a rotation: new expiry, last-used time and generation counter. */
  async touch(schema: string, sessionId: string, expiresAt: Date, db: Queryable = pool): Promise<void> {
    await db.query(
      `UPDATE ${schema}.auth_sessions
       SET last_used_at = NOW(), expires_at = $2, rotation_count = rotation_count + 1
       WHERE id = $1`,
      [sessionId, expiresAt]
    );
  }

  /**
   * Revoke one session and every refresh token in it. Returns null when the
   * session was already revoked, unknown, or belongs to another user;
   * otherwise the hashes of the tokens that were still live.
   */
  async revoke(
    schema: string,
    sessionId: string,
    reason: string,
    userId?: string,
    db: Queryable = pool
  ): Promise<string[] | null> {
    const result = await db.query(
      `UPDATE ${schema}.auth_sessions SET revoked_at = NOW(), revoked_reason = $2
       WHERE id = $1 AND revoked_at IS NULL AND ($3::uuid IS NULL OR user_id = $3)
       RETURNING id`,
      [sessionId, reason, userId ?? null]
    );
    if (result.rows.length === 0) return null;
    const tokens = await db.query(
      `UPDATE ${schema}.refresh_tokens SET revoked_at = NOW()
       WHERE session_id = $1 AND revoked_at IS NULL
       RETURNING token_hash`,
      [sessionId]
    );
    return tokens.rows.map((r: { token_hash: string }) => r.token_hash);
  }

  /**
   * Revoke every session and refresh token of a user and bump
   * users.refresh_token_version. Returns the ids of the sessions that were
   * active, the hashes of the refresh tokens that were still live and the new version.
   */
  async revokeAllForUser(
    schema: string,
    userId: string,
    reason: string
  ): Promise<{ sessionIds: string[]; tokenHashes: string[]; version: number | null }> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const versionResult = await client.query(
        `UPDATE ${schema}.users SET refresh_token_version = refresh_token_version + 1
         WHERE id = $1 RETURNING refresh_token_version`,
        [userId]
      );
      const sessions = await client.query(
        `UPDATE ${schema}.auth_sessions SET revoked_at = NOW(), revoked_reason = $2
         WHERE user_id = $1 AND revoked_at IS NULL
         RETURNING id`,
        [userId, reason]
      );
      const tokens = await client.query(
        `UPDATE ${schema}.refresh_tokens SET revoked_at = NOW()
         WHERE user_id = $1 AND revoked_at IS NULL
         RETURNING token_hash`,
        [userId]
      );
      await client.query('COMMIT');
      return {
        sessionIds: sessions.rows.map((r: { id: string }) => r.id),
        tokenHashes: tokens.rows.map((r: { token_hash: string }) => r.token_hash),
        version: versionResult.rows[0]?.refresh_token_version ?? null,
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  // ---- refresh tokens ----

  async insertToken(
    schema: string,
    params: {
      userId: string; sessionId: string; tokenHash: string; generation: number; expiresAt: Date;
      ssoSessionId?: string | null;
    },
    db: Queryable = pool
  ): Promise<void> {
    const values: unknown[] = [params.userId, params.sessionId, params.tokenHash, params.generation, params.expiresAt];
    if (params.ssoSessionId) values.push(params.ssoSessionId);
    await db.query(
      `INSERT INTO ${schema}.refresh_tokens (user_id, session_id, token_hash, generation, expires_at${params.ssoSessionId ? ', sso_session_id' : ''})
       VALUES (${values.map((_value, i) => `$${i + 1}`).join(', ')})`,
      values
    );
  }

  async findToken(schema: string, tokenHash: string, db: Queryable = pool): Promise<RefreshTokenRow | null> {
    const result = await db.query(`SELECT * FROM ${schema}.refresh_tokens WHERE token_hash = $1`, [tokenHash]);
    return result.rows[0] ?? null;
  }

  /**
   * Atomically mark a live token as rotated. Exactly one concurrent caller
   * wins; everyone else gets null and must treat the token as used.
   */
  async consumeToken(schema: string, tokenHash: string, db: Queryable = pool): Promise<RefreshTokenRow | null> {
    const result = await db.query(
      `UPDATE ${schema}.refresh_tokens SET rotated_at = NOW(), revoked_at = NOW()
       WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > NOW()
       RETURNING *`,
      [tokenHash]
    );
    return result.rows[0] ?? null;
  }

  /** Drop expired sessions and long-dead tokens. Returns rows removed. */
  async purgeExpired(schema: string): Promise<number> {
    await pool.query(
      `DELETE FROM ${schema}.refresh_tokens
       WHERE expires_at < NOW() OR revoked_at < NOW() - INTERVAL '7 days'`
    );
    const result = await pool.query(
      `DELETE FROM ${schema}.auth_sessions
       WHERE expires_at < NOW() - INTERVAL '7 days'
          OR revoked_at < NOW() - INTERVAL '30 days'`
    );
    return result.rowCount ?? 0;
  }
}

export const sessionRepository = new SessionRepository();
