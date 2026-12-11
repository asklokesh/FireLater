import { Pool } from 'pg';
import { logger } from '../utils/logger.js';

/**
 * Migration 042: AI assistant provider settings
 *
 * One row per user: which LLM provider and model the assistant uses and the
 * user's own API key, encrypted with the tenant-derived key. api_key_last4 is
 * stored separately so the settings screen never has to decrypt the key.
 *
 * No foreign keys: tenant creation clones tenant_template with
 * LIKE ... INCLUDING ALL, which copies indexes and checks but not references.
 */
export async function migration042AiChat(pool: Pool): Promise<void> {
  const schemasResult = await pool.query(
    `SELECT nspname FROM pg_namespace WHERE nspname LIKE 'tenant\\_%'`
  );
  const schemas: string[] = schemasResult.rows.map((r: { nspname: string }) => r.nspname);
  if (!schemas.includes('tenant_template')) {
    schemas.push('tenant_template');
  }

  for (const schema of schemas) {
    // tenantService.getSchemaName() only emits letters, digits and underscores.
    if (!/^tenant_[A-Za-z0-9_]+$/.test(schema)) {
      throw new Error(`Unexpected tenant schema name: ${schema}`);
    }
    const q = `"${schema}"`;

    logger.info({ schema }, 'Applying AI assistant migration');

    await pool.query(`
      CREATE TABLE IF NOT EXISTS ${q}.ai_provider_settings (
        user_id UUID PRIMARY KEY,
        provider VARCHAR(20) NOT NULL CHECK (provider IN ('anthropic', 'openai', 'openrouter')),
        model VARCHAR(200) NOT NULL,
        api_key_encrypted TEXT NOT NULL,
        api_key_last4 VARCHAR(4) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
  }

  logger.info('Migration 042: AI assistant settings applied across all tenant schemas');
}
