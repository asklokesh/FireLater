import { redis } from '../config/redis.js';
import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';
import { parseDurationSeconds } from '../lib/duration.js';
import type { JwtPayload } from '../types/index.js';

/**
 * Revocation list in Redis. Every entry is its own key with a TTL equal to the
 * longest time the thing it revokes could still be presented, so the list
 * cleans itself up and never grows beyond the live token population:
 *
 *   auth:revoked:rt:<tenant>:<sha256>   refresh token       TTL = refresh lifetime
 *   auth:revoked:sid:<tenant>:<session> session (access JWT) TTL = access lifetime
 *   auth:min-rtv:<tenant>:<user>        lowest valid refresh_token_version
 *                                       for access JWTs      TTL = access lifetime
 *
 * Postgres stays authoritative for refresh tokens. Redis is what lets
 * already-issued access JWTs be rejected before they expire and gives refresh
 * a fast negative path. If Redis is down the checks fail open (and log), the
 * same graceful degradation the permission cache uses.
 */
const ACCESS_TTL_SECONDS = parseDurationSeconds(config.jwt.accessExpiry, 60 * 60);
const REFRESH_TTL_SECONDS = parseDurationSeconds(config.jwt.refreshExpiry, 7 * 24 * 60 * 60);

export const refreshTokenKey = (tenant: string, tokenHash: string) => `auth:revoked:rt:${tenant}:${tokenHash}`;
export const sessionKey = (tenant: string, sessionId: string) => `auth:revoked:sid:${tenant}:${sessionId}`;
export const minVersionKey = (tenant: string, userId: string) => `auth:min-rtv:${tenant}:${userId}`;

export class TokenRevocationService {
  readonly accessTtlSeconds = ACCESS_TTL_SECONDS;
  readonly refreshTtlSeconds = REFRESH_TTL_SECONDS;

  private async mark(key: string, value: string, ttl: number): Promise<void> {
    try {
      await redis.setex(key, ttl, value);
    } catch (error) {
      logger.warn({ err: error, key }, 'Failed to write token revocation entry');
    }
  }

  private async read(key: string): Promise<string | null> {
    try {
      return (await redis.get(key)) ?? null;
    } catch (error) {
      logger.warn({ err: error, key }, 'Failed to read token revocation entry');
      return null;
    }
  }

  async revokeRefreshToken(tenant: string, tokenHash: string): Promise<void> {
    await this.mark(refreshTokenKey(tenant, tokenHash), '1', this.refreshTtlSeconds);
  }

  async isRefreshTokenRevoked(tenant: string, tokenHash: string): Promise<boolean> {
    return (await this.read(refreshTokenKey(tenant, tokenHash))) !== null;
  }

  /** Reject access tokens of this session until they would have expired anyway. */
  async revokeSession(tenant: string, sessionId: string): Promise<void> {
    await this.mark(sessionKey(tenant, sessionId), '1', this.accessTtlSeconds);
  }

  /** Reject access tokens issued before `version` for this user. */
  async setMinimumVersion(tenant: string, userId: string, version: number): Promise<void> {
    await this.mark(minVersionKey(tenant, userId), String(version), this.accessTtlSeconds);
  }

  /** True when the access token's session or user version has been revoked. */
  async isAccessTokenRevoked(payload: Pick<JwtPayload, 'tenantSlug' | 'userId' | 'sid' | 'rtv'>): Promise<boolean> {
    const [sessionRevoked, minVersion] = await Promise.all([
      payload.sid ? this.read(sessionKey(payload.tenantSlug, payload.sid)) : Promise.resolve(null),
      typeof payload.rtv === 'number' ? this.read(minVersionKey(payload.tenantSlug, payload.userId)) : Promise.resolve(null),
    ]);
    if (sessionRevoked !== null) return true;
    if (minVersion !== null && typeof payload.rtv === 'number' && payload.rtv < parseInt(minVersion, 10)) return true;
    return false;
  }
}

export const tokenRevocation = new TokenRevocationService();
