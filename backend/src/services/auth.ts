import bcrypt from 'bcrypt';
import crypto from 'crypto';
import type { PoolClient } from 'pg';
import { pool } from '../config/database.js';
import { redis } from '../config/redis.js';
import { tenantService } from './tenant.js';
import { emailService } from './email.js';
import { UnauthorizedError, NotFoundError, BadRequestError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { config } from '../config/index.js';
import { parseDurationSeconds } from '../lib/duration.js';
import { computeDeviceFingerprint } from '../lib/device-fingerprint.js';
import { auditService, type AuditLogEntry } from './audit.js';
import { sessionRepository, type ClientContext, type AuthSession } from './session-repository.js';
import { tokenRevocation } from './token-revocation.js';
import type { JwtPayload } from '../types/index.js';

export type { ClientContext } from './session-repository.js';

interface LoginParams {
  tenantSlug: string;
  email: string;
  password: string;
  context?: ClientContext;
}

interface LoginResult {
  accessToken: string;
  refreshToken: string;
  user: {
    id: string;
    email: string;
    name: string;
    roles: string[];
  };
}

interface User {
  preferred_language?: string | null;
  id: string;
  email: string;
  name: string;
  avatar_url: string | null;
  status: string;
  password_hash: string | null;
  auth_provider: string;
}

/** Lets API messages follow the saved language without a lookup on each request. */
const languageClaim = (user: { preferred_language?: string | null }) =>
  user.preferred_language ? { lang: user.preferred_language } : {};

export class AuthService {
  private refreshTokenExpiry = parseDurationSeconds(config.jwt.refreshExpiry, 7 * 24 * 60 * 60) * 1000;

  private fingerprintFor(context?: ClientContext): string | null {
    return config.jwt.deviceBinding ? computeDeviceFingerprint(context?.userAgent, context?.deviceId) : null;
  }

  /** Auth events go to the tenant audit log (entity type "auth"); never blocks or fails the caller. */
  private audit(
    tenantSlug: string,
    context: ClientContext | undefined,
    entry: Pick<AuditLogEntry, 'action'> & Partial<AuditLogEntry>
  ): void {
    void auditService.logSafe(tenantSlug, {
      entityType: 'auth',
      ipAddress: context?.ipAddress,
      userAgent: context?.userAgent,
      requestId: context?.requestId,
      httpMethod: 'POST',
      ...entry,
    });
  }

  /** Audit a new session: password, registration and SSO sign-in all issue through here. */
  auditTokenIssued(
    tenantSlug: string,
    context: ClientContext | undefined,
    user: { id: string; email?: string; name?: string },
    session: { id: string; deviceBound?: boolean },
    method: 'password' | 'sso'
  ): void {
    this.audit(tenantSlug, context, {
      action: 'token_issued',
      userId: user.id,
      userEmail: user.email,
      userName: user.name,
      entityId: session.id,
      sessionId: session.id,
      newValues: { sessionId: session.id, generation: 0, deviceBound: !!session.deviceBound },
      metadata: { method },
      statusCode: 200,
    });
  }

  async login(
    params: LoginParams,
    signToken: (payload: JwtPayload) => string
  ): Promise<LoginResult> {
    const tenant = await tenantService.findBySlug(params.tenantSlug);
    if (!tenant) {
      throw new NotFoundError('Tenant', params.tenantSlug);
    }

    const schema = tenantService.getSchemaName(params.tenantSlug);

    // Get user with roles
    const userResult = await pool.query(
      `SELECT u.*, array_agg(r.name) as roles
       FROM ${schema}.users u
       LEFT JOIN ${schema}.user_roles ur ON u.id = ur.user_id
       LEFT JOIN ${schema}.roles r ON ur.role_id = r.id
       WHERE u.email = $1
       GROUP BY u.id`,
      [params.email]
    );

    const user = userResult.rows[0] as User & { roles: string[]; failed_login_attempts?: number; locked_until?: Date };
    if (!user) {
      throw new UnauthorizedError('Invalid email or password');
    }

    if (user.auth_provider === 'entra_directory') throw new UnauthorizedError('Sign in with your enterprise identity provider.');
    if (user.status !== 'active') {
      throw new UnauthorizedError('Account is not active');
    }

    // Check if account is locked
    if (user.locked_until && new Date(user.locked_until) > new Date()) {
      const lockoutMinutesRemaining = Math.ceil((new Date(user.locked_until).getTime() - Date.now()) / 60000);
      throw new UnauthorizedError(
        `Account is temporarily locked due to multiple failed login attempts. Please try again in ${lockoutMinutesRemaining} minute(s).`
      );
    }

    if (user.auth_provider !== 'local' || !user.password_hash) {
      throw new UnauthorizedError('Please use SSO to login');
    }

    const validPassword = await bcrypt.compare(params.password, user.password_hash);
    if (!validPassword) {
      // Increment failed login attempts
      const newAttempts = (user.failed_login_attempts || 0) + 1;
      const lockoutThreshold = 5;

      if (newAttempts >= lockoutThreshold) {
        // Lock account for 30 minutes
        const lockoutDurationMs = 30 * 60 * 1000;
        const lockedUntil = new Date(Date.now() + lockoutDurationMs);

        await pool.query(
          `UPDATE ${schema}.users SET failed_login_attempts = $1, locked_until = $2 WHERE id = $3`,
          [newAttempts, lockedUntil, user.id]
        );

        throw new UnauthorizedError(
          'Account has been temporarily locked due to too many failed login attempts. Please try again in 30 minutes.'
        );
      } else {
        // Just increment the counter
        await pool.query(
          `UPDATE ${schema}.users SET failed_login_attempts = $1 WHERE id = $2`,
          [newAttempts, user.id]
        );

        const attemptsRemaining = lockoutThreshold - newAttempts;
        throw new UnauthorizedError(
          `Invalid email or password. ${attemptsRemaining} attempt(s) remaining before account lockout.`
        );
      }
    }

    // Successful login - reset failed attempts and lockout
    await pool.query(
      `UPDATE ${schema}.users
       SET last_login_at = NOW(), failed_login_attempts = 0, locked_until = NULL
       WHERE id = $1`,
      [user.id]
    );

    // Generate tokens
    const roles = user.roles.filter(Boolean);
    const tokenVersion = (user as { refresh_token_version?: number }).refresh_token_version ?? 0;
    const { session, refreshToken } = await this.startSession(schema, user.id, tokenVersion, params.context);

    const payload: JwtPayload = {
      userId: user.id,
      tenantId: tenant.id,
      tenantSlug: params.tenantSlug,
      email: user.email,
      ...languageClaim(user),
      roles,
      sid: session.id,
      rtv: tokenVersion,
    };
    const accessToken = signToken(payload);

    this.auditTokenIssued(
      params.tenantSlug, params.context, user, { id: session.id, deviceBound: !!session.device_fingerprint }, 'password'
    );
    logger.info({ userId: user.id, tenantSlug: params.tenantSlug }, 'User logged in');

    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        roles,
      },
    };
  }

  /**
   * Exchange a refresh token for a new access token and a new refresh token.
   * The presented token is single use: replaying it revokes the whole session.
   */
  async refresh(
    refreshToken: string,
    tenantSlug: string,
    signToken: (payload: JwtPayload) => string,
    context?: ClientContext
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const tenant = await tenantService.findBySlug(tenantSlug);
    if (!tenant) {
      throw new NotFoundError('Tenant', tenantSlug);
    }

    const schema = tenantService.getSchemaName(tenantSlug);
    const tokenHash = this.hashToken(refreshToken);
    const invalid = (reason: string, extra: Partial<AuditLogEntry> = {}): never => {
      this.audit(tenantSlug, context, {
        action: 'token_refresh_failed',
        outcome: 'failure',
        severity: 'low',
        statusCode: 401,
        metadata: { reason },
        ...extra,
      });
      throw new UnauthorizedError('Invalid or expired refresh token');
    };

    // Fast negative path: explicitly revoked (logout, admin revoke, session kill).
    if (await tokenRevocation.isRefreshTokenRevoked(tenantSlug, tokenHash)) {
      return invalid('revoked');
    }

    const existing = await sessionRepository.findToken(schema, tokenHash);
    if (!existing) {
      return invalid('unknown_token');
    }

    // A token that was already exchanged is being replayed: assume theft and kill the session.
    if (existing.rotated_at) {
      if (existing.session_id) {
        await this.terminateSession(tenantSlug, schema, existing.session_id, 'reuse_detected');
      }
      this.audit(tenantSlug, context, {
        action: 'token_reuse_detected',
        userId: existing.user_id,
        entityId: existing.session_id ?? undefined,
        sessionId: existing.session_id ?? undefined,
        severity: 'high',
        outcome: 'denied',
        statusCode: 401,
        metadata: { generation: existing.generation },
      });
      throw new UnauthorizedError('Invalid or expired refresh token');
    }

    if (existing.revoked_at || new Date(existing.expires_at) <= new Date()) {
      return invalid('revoked_or_expired', { userId: existing.user_id });
    }

    // SSO tokens die with their SSO session or when the provider is disabled.
    if (existing.sso_session_id) {
      const sso = await pool.query(
        `SELECT 1 FROM ${schema}.sso_sessions ss JOIN ${schema}.sso_providers sp ON sp.id = ss.provider_id
         WHERE ss.id = $1 AND ss.expires_at > NOW() AND sp.enabled`,
        [existing.sso_session_id]
      );
      if (!sso.rows.length) {
        return invalid('sso_session_ended', { userId: existing.user_id });
      }
    }
    const session = existing.session_id ? await sessionRepository.findById(schema, existing.session_id) : null;
    if (existing.session_id && (!session || session.revoked_at || new Date(session.expires_at) <= new Date())) {
      return invalid('session_ended', { userId: existing.user_id, sessionId: existing.session_id });
    }

    const userResult = await pool.query(
      `SELECT u.id, u.email, u.status, u.refresh_token_version, u.preferred_language,
              (SELECT session_version FROM ${schema}.directory_users WHERE user_id = u.id) AS directory_version,
              COALESCE(array_agg(r.name) FILTER (WHERE r.name IS NOT NULL), '{}') AS roles
       FROM ${schema}.users u
       LEFT JOIN ${schema}.user_roles ur ON u.id = ur.user_id
       LEFT JOIN ${schema}.roles r ON ur.role_id = r.id
       WHERE u.id = $1
       GROUP BY u.id`,
      [existing.user_id]
    );
    const user = userResult.rows[0];
    if (!user) {
      return invalid('unknown_user', { userId: existing.user_id });
    }
    if (user.status !== 'active') {
      this.audit(tenantSlug, context, {
        action: 'token_refresh_failed',
        userId: user.id,
        userEmail: user.email,
        sessionId: session?.id,
        entityId: session?.id,
        outcome: 'denied',
        severity: 'low',
        statusCode: 401,
        metadata: { reason: 'account_inactive' },
      });
      throw new UnauthorizedError('Account is not active');
    }
    if (session && session.token_version < user.refresh_token_version) {
      await this.terminateSession(tenantSlug, schema, session.id, 'version_mismatch');
      return invalid('version_mismatch', { userId: user.id, sessionId: session.id });
    }

    // Device binding: the session only refreshes from the device that logged in.
    if (config.jwt.deviceBinding && session?.device_fingerprint) {
      if (this.fingerprintFor(context) !== session.device_fingerprint) {
        await this.terminateSession(tenantSlug, schema, session.id, 'device_mismatch');
        this.audit(tenantSlug, context, {
          action: 'device_mismatch',
          userId: user.id,
          userEmail: user.email,
          entityId: session.id,
          sessionId: session.id,
          severity: 'high',
          outcome: 'denied',
          statusCode: 401,
          oldValues: { ipAddress: session.ip_address, userAgent: session.user_agent },
        });
        throw new UnauthorizedError('Invalid or expired refresh token');
      }
    }

    // Rotate: consume the old token, issue the next generation, in one transaction.
    const expiresAt = new Date(Date.now() + this.refreshTokenExpiry);
    const newToken = crypto.randomBytes(64).toString('hex');
    const client = await pool.connect();
    let activeSession: AuthSession | null = session;
    let generation = existing.generation + 1;
    try {
      await client.query('BEGIN');
      const consumed = await sessionRepository.consumeToken(schema, tokenHash, client);
      if (!consumed) {
        // Lost a race with another request presenting the same token.
        await client.query('ROLLBACK');
        client.release();
        if (existing.session_id) {
          await this.terminateSession(tenantSlug, schema, existing.session_id, 'reuse_detected');
        }
        this.audit(tenantSlug, context, {
          action: 'token_reuse_detected',
          userId: user.id,
          entityId: existing.session_id ?? undefined,
          sessionId: existing.session_id ?? undefined,
          severity: 'high',
          outcome: 'denied',
          statusCode: 401,
          metadata: { generation: existing.generation, concurrent: true },
        });
        throw new UnauthorizedError('Invalid or expired refresh token');
      }
      if (activeSession) {
        await sessionRepository.touch(schema, activeSession.id, expiresAt, client);
        // SSO sign-in is a browser redirect with no device id, so its session binds here.
        const fingerprint = this.fingerprintFor(context);
        if (fingerprint && existing.sso_session_id && existing.generation === 0 && !activeSession.device_fingerprint) {
          await sessionRepository.bindDevice(schema, activeSession.id, context?.deviceId, fingerprint, client);
        }
      } else {
        // Token issued before sessions existed: adopt it into a new session.
        activeSession = await sessionRepository.create(
          schema,
          {
            userId: user.id,
            tokenVersion: user.refresh_token_version,
            expiresAt,
            ipAddress: context?.ipAddress,
            userAgent: context?.userAgent,
            deviceId: context?.deviceId,
            deviceFingerprint: this.fingerprintFor(context),
          },
          client
        );
        generation = 1;
      }
      await sessionRepository.insertToken(
        schema,
        {
          userId: user.id,
          sessionId: activeSession.id,
          tokenHash: this.hashToken(newToken),
          generation,
          expiresAt,
          ssoSessionId: existing.sso_session_id,
        },
        client
      );
      await client.query('COMMIT');
      client.release();
    } catch (error) {
      if (!(error instanceof UnauthorizedError)) {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
      throw error;
    }

    const roles: string[] = user.roles;
    const accessToken = signToken({
      userId: user.id,
      tenantId: tenant.id,
      tenantSlug,
      email: user.email,
      ...(user.directory_version ? { directoryVersion: user.directory_version } : {}),
      ...languageClaim(user),
      roles,
      sid: activeSession.id,
      rtv: user.refresh_token_version,
    });

    this.audit(tenantSlug, context, {
      action: 'token_refreshed',
      userId: user.id,
      userEmail: user.email,
      entityId: activeSession.id,
      sessionId: activeSession.id,
      newValues: { sessionId: activeSession.id, generation },
      statusCode: 200,
    });

    return { accessToken, refreshToken: newToken };
  }

  /** End the session a refresh token (or access token) belongs to. */
  async logout(
    refreshToken: string | undefined,
    tenantSlug: string,
    context?: ClientContext,
    accessSessionId?: string
  ): Promise<void> {
    const schema = tenantService.getSchemaName(tenantSlug);
    let sessionId = accessSessionId;
    let userId: string | undefined;

    if (refreshToken) {
      const tokenHash = this.hashToken(refreshToken);
      const token = await sessionRepository.findToken(schema, tokenHash);
      if (token) {
        userId = token.user_id;
        sessionId = token.session_id ?? sessionId;
        if (!token.session_id) {
          await pool.query(
            `UPDATE ${schema}.refresh_tokens SET revoked_at = COALESCE(revoked_at, NOW()) WHERE token_hash = $1`,
            [tokenHash]
          );
        }
      }
      await tokenRevocation.revokeRefreshToken(tenantSlug, tokenHash);
    }

    if (sessionId) {
      await this.terminateSession(tenantSlug, schema, sessionId, 'logout');
    }

    this.audit(tenantSlug, context, {
      action: 'token_revoked',
      userId,
      entityId: sessionId,
      sessionId,
      metadata: { reason: 'logout' },
      statusCode: 200,
    });
  }

  /** Revoke one session everywhere (database, Redis refresh and access-token lists). */
  private async terminateSession(
    tenantSlug: string,
    schema: string,
    sessionId: string,
    reason: string,
    userId?: string
  ): Promise<boolean> {
    const hashes = await sessionRepository.revoke(schema, sessionId, reason, userId);
    if (hashes === null) return false;
    await Promise.all([
      tokenRevocation.revokeSession(tenantSlug, sessionId),
      ...hashes.map((h) => tokenRevocation.revokeRefreshToken(tenantSlug, h)),
    ]);
    return true;
  }

  async listSessions(tenantSlug: string, userId: string): Promise<AuthSession[]> {
    return sessionRepository.listActiveForUser(tenantService.getSchemaName(tenantSlug), userId);
  }

  /** Revoke one of a user's sessions. `actor` is who asked (the user themself or an admin). */
  async revokeSession(
    tenantSlug: string,
    userId: string,
    sessionId: string,
    actor: { userId: string; email?: string },
    context?: ClientContext
  ): Promise<void> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const revoked = await this.terminateSession(tenantSlug, schema, sessionId, 'revoked', userId);
    if (!revoked) {
      throw new NotFoundError('Session', sessionId);
    }
    this.audit(tenantSlug, context, {
      action: 'token_revoked',
      userId: actor.userId,
      userEmail: actor.email,
      entityId: sessionId,
      sessionId,
      metadata: { reason: 'revoked', targetUserId: userId },
      statusCode: 200,
    });
  }

  /**
   * Revoke every session and refresh token of a user and bump their
   * refresh_token_version. With a tenant slug the Redis revocation list is
   * updated too, so access tokens already issued stop working immediately.
   * Returns the number of sessions ended.
   */
  async revokeAllUserTokens(
    userId: string,
    schema: string,
    tenantSlug?: string,
    reason = 'revoked'
  ): Promise<number> {
    const { sessionIds, tokenHashes, version } = await sessionRepository.revokeAllForUser(schema, userId, reason);
    if (tenantSlug) {
      await Promise.all([
        version !== null ? tokenRevocation.setMinimumVersion(tenantSlug, userId, version) : Promise.resolve(),
        ...sessionIds.map((id) => tokenRevocation.revokeSession(tenantSlug, id)),
        ...tokenHashes.map((h) => tokenRevocation.revokeRefreshToken(tenantSlug, h)),
      ]);
    }
    return sessionIds.length;
  }

  /** Revoke all of a user's sessions on behalf of `actor` and audit it. */
  async revokeAllSessions(
    tenantSlug: string,
    userId: string,
    reason: string,
    actor?: { userId: string; email?: string },
    context?: ClientContext
  ): Promise<number> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const count = await this.revokeAllUserTokens(userId, schema, tenantSlug, reason);
    this.audit(tenantSlug, context, {
      action: 'token_revoked',
      userId: actor?.userId ?? userId,
      userEmail: actor?.email,
      entityId: userId,
      metadata: { reason, targetUserId: userId, sessions: count },
      statusCode: 200,
    });
    return count;
  }

  /**
   * End the sessions started by an SSO sign-in (SSO logout) or by any sign-in
   * through a provider (provider removal). Call before the SSO rows are
   * deleted: that cascades to the refresh tokens that link them to sessions.
   */
  async endSsoSessions(
    tenantSlug: string,
    filter: { ssoSessionId: string; userId: string } | { providerId: string },
    reason: 'sso_logout' | 'sso_provider_removed',
    context?: ClientContext
  ): Promise<void> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const sessions = await sessionRepository.findBySso(schema, filter);
    for (const session of sessions) {
      if (!(await this.terminateSession(tenantSlug, schema, session.id, reason))) continue;
      this.audit(tenantSlug, context, {
        action: 'token_revoked',
        userId: session.user_id,
        entityId: session.id,
        sessionId: session.id,
        metadata: { reason },
        statusCode: 200,
      });
    }
  }

  async changePassword(
    userId: string,
    oldPassword: string,
    newPassword: string,
    schema: string,
    tenantSlug?: string,
    context?: ClientContext,
    email?: string
  ): Promise<void> {
    const userResult = await pool.query(
      `SELECT password_hash FROM ${schema}.users WHERE id = $1`,
      [userId]
    );

    const user = userResult.rows[0];
    if (!user || !user.password_hash) {
      throw new BadRequestError('Cannot change password for SSO users');
    }

    const validPassword = await bcrypt.compare(oldPassword, user.password_hash);
    if (!validPassword) {
      throw new UnauthorizedError('Current password is incorrect');
    }

    const newHash = await bcrypt.hash(newPassword, 12);
    await pool.query(
      `UPDATE ${schema}.users SET password_hash = $1, updated_at = NOW() WHERE id = $2`,
      [newHash, userId]
    );

    // Revoke all sessions (and, via the version bump, outstanding access tokens)
    if (tenantSlug) {
      await this.revokeAllSessions(tenantSlug, userId, 'password_changed', { userId, email }, context);
    } else {
      await this.revokeAllUserTokens(userId, schema, tenantSlug, 'password_changed');
    }

    logger.info({ userId }, 'Password changed');
  }

  /** Create a session and its first refresh token (generation 0). */
  async startSession(
    schema: string,
    userId: string,
    tokenVersion: number,
    context?: ClientContext,
    sso?: { db: PoolClient; ssoSessionId: string; expiresAt: Date }
  ): Promise<{ session: AuthSession; refreshToken: string }> {
    const token = crypto.randomBytes(64).toString('hex');
    const expiresAt = sso?.expiresAt ?? new Date(Date.now() + this.refreshTokenExpiry);

    const session = await sessionRepository.create(schema, {
      userId,
      tokenVersion,
      expiresAt,
      ipAddress: context?.ipAddress,
      userAgent: context?.userAgent,
      deviceId: context?.deviceId,
      deviceFingerprint: sso ? null : this.fingerprintFor(context),
    }, sso?.db);
    await sessionRepository.insertToken(schema, {
      userId,
      sessionId: session.id,
      tokenHash: this.hashToken(token),
      generation: 0,
      expiresAt,
      ssoSessionId: sso?.ssoSessionId,
    }, sso?.db);

    // Clean up expired sessions and tokens opportunistically (not inside a caller's transaction)
    if (!sso) {
      await sessionRepository.purgeExpired(schema).catch((err) => logger.warn({ err }, 'Session purge failed'));
    }

    return { session, refreshToken: token };
  }

  private hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  async getUserPermissions(userId: string, schema: string): Promise<string[]> {
    const result = await pool.query(
      `SELECT DISTINCT p.resource || ':' || p.action as permission
       FROM ${schema}.user_roles ur
       JOIN ${schema}.role_permissions rp ON ur.role_id = rp.role_id
       JOIN ${schema}.permissions p ON rp.permission_id = p.id
       WHERE ur.user_id = $1`,
      [userId]
    );

    return result.rows.map((r) => r.permission);
  }

  async cacheUserPermissions(userId: string, tenantSlug: string, permissions: string[]): Promise<void> {
    try {
      const key = `permissions:${tenantSlug}:${userId}`;
      await redis.setex(key, 300, JSON.stringify(permissions)); // 5 min cache
    } catch (error) {
      // Log but don't throw - cache is not critical
      logger.warn({ error, userId, tenantSlug }, 'Failed to cache user permissions');
    }
  }

  async getCachedPermissions(userId: string, tenantSlug: string): Promise<string[] | null> {
    try {
      const key = `permissions:${tenantSlug}:${userId}`;
      const cached = await redis.get(key);
      return cached ? JSON.parse(cached) : null;
    } catch (error) {
      // Log and return null - graceful degradation to DB lookup
      logger.warn({ error, userId, tenantSlug }, 'Failed to get cached permissions');
      return null;
    }
  }

  async requestPasswordReset(tenantSlug: string, email: string): Promise<void> {
    const tenant = await tenantService.findBySlug(tenantSlug);
    if (!tenant) {
      // Silently return to prevent tenant enumeration
      logger.debug({ tenantSlug }, 'Password reset requested for non-existent tenant');
      return;
    }

    const schema = tenantService.getSchemaName(tenantSlug);

    // Check if user exists
    const userResult = await pool.query(
      `SELECT id, email, name FROM ${schema}.users WHERE email = $1 AND status = 'active' AND auth_provider <> 'entra_directory'`,
      [email]
    );

    if (userResult.rows.length === 0) {
      // Silently return to prevent email enumeration
      logger.debug({ email }, 'Password reset requested for non-existent user');
      return;
    }

    const user = userResult.rows[0];

    // Generate reset token
    const resetToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = this.hashToken(resetToken);
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

    // Store reset token in Redis
    const key = `password_reset:${tenantSlug}:${tokenHash}`;
    try {
      await redis.setex(key, 3600, JSON.stringify({
        userId: user.id,
        email: user.email,
      }));
    } catch (error) {
      logger.error({ error, userId: user.id }, 'Failed to store password reset token in Redis');
      throw new Error('Failed to initiate password reset. Please try again later.');
    }

    // Send password reset email
    await emailService.sendPasswordResetEmail(user.email, user.name, resetToken, tenantSlug);

    logger.info({
      userId: user.id,
      email: user.email,
      expiresAt,
    }, 'Password reset email sent');
  }

  async resetPassword(
    tenantSlug: string,
    token: string,
    newPassword: string,
    context?: ClientContext
  ): Promise<void> {
    const tenant = await tenantService.findBySlug(tenantSlug);
    if (!tenant) {
      throw new BadRequestError('Invalid or expired reset token');
    }

    const tokenHash = this.hashToken(token);
    const key = `password_reset:${tenantSlug}:${tokenHash}`;

    // Get token data from Redis
    let tokenData: string | null;
    try {
      tokenData = await redis.get(key);
    } catch (error) {
      logger.error({ error, tenantSlug }, 'Failed to retrieve password reset token from Redis');
      throw new Error('Password reset service unavailable. Please try again later.');
    }

    if (!tokenData) {
      throw new BadRequestError('Invalid or expired reset token');
    }

    const { userId, email } = JSON.parse(tokenData);
    const schema = tenantService.getSchemaName(tenantSlug);

    // Update password
    const newHash = await bcrypt.hash(newPassword, 12);
    await pool.query(
      `UPDATE ${schema}.users SET password_hash = $1, updated_at = NOW() WHERE id = $2`,
      [newHash, userId]
    );

    // Delete used token
    try {
      await redis.del(key);
    } catch (error) {
      // Log but don't throw - password is already updated
      logger.warn({ error, userId }, 'Failed to delete used password reset token from Redis');
    }

    // Revoke all sessions (and, via the version bump, outstanding access tokens)
    await this.revokeAllSessions(tenantSlug, userId, 'password_reset', { userId, email }, context);

    logger.info({ userId, email }, 'Password reset completed');
  }

  async createEmailVerificationToken(userId: string, schema: string): Promise<string> {
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = this.hashToken(token);
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

    // Delete any existing tokens for this user
    await pool.query(
      `DELETE FROM ${schema}.email_verification_tokens WHERE user_id = $1`,
      [userId]
    );

    // Create new token
    await pool.query(
      `INSERT INTO ${schema}.email_verification_tokens (user_id, token_hash, expires_at)
       VALUES ($1, $2, $3)`,
      [userId, tokenHash, expiresAt]
    );

    return token;
  }

  async verifyEmail(tenantSlug: string, token: string): Promise<{ email: string }> {
    const tenant = await tenantService.findBySlug(tenantSlug);
    if (!tenant) {
      throw new BadRequestError('Invalid or expired verification token');
    }

    const schema = tenantService.getSchemaName(tenantSlug);
    const tokenHash = this.hashToken(token);

    // Find and validate token
    const tokenResult = await pool.query(
      `SELECT evt.*, u.email, u.email_verified
       FROM ${schema}.email_verification_tokens evt
       JOIN ${schema}.users u ON evt.user_id = u.id
       WHERE evt.token_hash = $1
         AND evt.expires_at > NOW()
         AND evt.used_at IS NULL`,
      [tokenHash]
    );

    if (tokenResult.rows.length === 0) {
      throw new BadRequestError('Invalid or expired verification token');
    }

    const tokenData = tokenResult.rows[0];

    if (tokenData.email_verified) {
      throw new BadRequestError('Email is already verified');
    }

    // Mark email as verified
    await pool.query(
      `UPDATE ${schema}.users
       SET email_verified = true, email_verified_at = NOW(), updated_at = NOW()
       WHERE id = $1`,
      [tokenData.user_id]
    );

    // Mark token as used
    await pool.query(
      `UPDATE ${schema}.email_verification_tokens SET used_at = NOW() WHERE id = $1`,
      [tokenData.id]
    );

    logger.info({ userId: tokenData.user_id, email: tokenData.email }, 'Email verified');

    return { email: tokenData.email };
  }

  async resendVerificationEmail(tenantSlug: string, email: string): Promise<void> {
    const tenant = await tenantService.findBySlug(tenantSlug);
    if (!tenant) {
      // Silently return to prevent tenant enumeration
      logger.debug({ tenantSlug }, 'Resend verification requested for non-existent tenant');
      return;
    }

    const schema = tenantService.getSchemaName(tenantSlug);

    // Check if user exists and is not yet verified
    const userResult = await pool.query(
      `SELECT id, email, name, email_verified FROM ${schema}.users WHERE email = $1`,
      [email]
    );

    if (userResult.rows.length === 0) {
      // Silently return to prevent email enumeration
      logger.debug({ email }, 'Resend verification requested for non-existent user');
      return;
    }

    const user = userResult.rows[0];

    if (user.email_verified) {
      throw new BadRequestError('Email is already verified');
    }

    // Generate new verification token
    const verificationToken = await this.createEmailVerificationToken(user.id, schema);

    // Send verification email
    await emailService.sendVerificationEmail(user.email, user.name, verificationToken, tenantSlug);

    logger.info({
      userId: user.id,
      email: user.email,
    }, 'Verification email resent');
  }

  async sendVerificationEmailForNewUser(userId: string, email: string, name: string, tenantSlug: string, schema: string): Promise<void> {
    const verificationToken = await this.createEmailVerificationToken(userId, schema);

    // Send verification email
    await emailService.sendVerificationEmail(email, name, verificationToken, tenantSlug);

    logger.info({
      userId,
      email,
    }, 'Verification email sent for new user');
  }
}

export const authService = new AuthService();
