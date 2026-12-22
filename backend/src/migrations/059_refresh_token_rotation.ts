import type { MigrationDatabase } from './database.js';
import { logger } from '../utils/logger.js';

/**
 * Migration 059: refresh token rotation, versioning and session tracking
 *
 * - users.refresh_token_version: bumped to invalidate every session and
 *   access token of a user at once (password change, "revoke all").
 * - auth_sessions: one row per login (a refresh token family) with the
 *   IP address, User-Agent and optional device fingerprint it was issued to.
 * - refresh_tokens: session_id, generation (rotation counter) and rotated_at
 *   (set when a token is exchanged, so replaying it is detectable as reuse).
 *
 * No foreign keys: tenant creation clones tenant_template with
 * LIKE ... INCLUDING ALL, which copies indexes and checks but not references.
 */
export async function migration059RefreshTokenRotation(pool: MigrationDatabase): Promise<void> {
  const schemasResult = await pool.query(
    `SELECT nspname FROM pg_namespace WHERE nspname LIKE 'tenant\\_%'`
  );
  const schemas: string[] = schemasResult.rows.map((r: { nspname: string }) => r.nspname);
  if (!schemas.includes('tenant_template')) {
    schemas.push('tenant_template');
  }

  for (const schema of schemas) {
    if (!/^tenant_[A-Za-z0-9_]+$/.test(schema)) {
      throw new Error(`Unexpected tenant schema name: ${schema}`);
    }
    const q = `"${schema}"`;

    logger.info({ schema }, 'Applying refresh token rotation migration');

    await pool.query(`
      ALTER TABLE ${q}.users
        ADD COLUMN IF NOT EXISTS refresh_token_version INTEGER NOT NULL DEFAULT 0
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS ${q}.auth_sessions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL,
        token_version INTEGER NOT NULL DEFAULT 0,
        ip_address VARCHAR(64),
        user_agent TEXT,
        device_id VARCHAR(255),
        device_fingerprint VARCHAR(64),
        rotation_count INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL,
        revoked_at TIMESTAMPTZ,
        revoked_reason VARCHAR(50)
      )
    `);
    await pool.query(
      `CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON ${q}.auth_sessions(user_id, created_at DESC)`
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS idx_auth_sessions_active ON ${q}.auth_sessions(user_id) WHERE revoked_at IS NULL`
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON ${q}.auth_sessions(expires_at)`
    );

    await pool.query(`
      ALTER TABLE ${q}.refresh_tokens
        ADD COLUMN IF NOT EXISTS session_id UUID,
        ADD COLUMN IF NOT EXISTS generation INTEGER NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS rotated_at TIMESTAMPTZ
    `);
    await pool.query(
      `CREATE INDEX IF NOT EXISTS idx_refresh_tokens_session ON ${q}.refresh_tokens(session_id)`
    );
  }
}
