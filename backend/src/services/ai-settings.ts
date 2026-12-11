import { pool } from '../config/database.js';
import { config } from '../config/index.js';
import { tenantService } from './tenant.js';
import { EncryptionService } from '../lib/encryption.js';
import { AppError, BadRequestError } from '../utils/errors.js';
import type { AiProvider, SaveAiSettingsInput } from '../schemas/ai.js';

export const DEFAULT_MODELS: Record<AiProvider, string> = {
  anthropic: 'claude-sonnet-5-5',
  openai: 'gpt-5',
  openrouter: 'openrouter/auto',
};

/** What the client is allowed to see: never the key itself. */
export interface AiSettingsView {
  configured: boolean;
  provider: AiProvider | null;
  model: string | null;
  apiKeyMasked: string | null;
  updatedAt: string | null;
  defaultModels: Record<AiProvider, string>;
}

export interface AiCredentials {
  provider: AiProvider;
  model: string;
  apiKey: string;
}

interface SettingsRow {
  provider: AiProvider;
  model: string;
  api_key_encrypted: string;
  api_key_last4: string;
  updated_at: Date;
}

let cipher: EncryptionService | undefined;

function encryption(): EncryptionService {
  if (!cipher) {
    const secret = process.env.ENCRYPTION_MASTER_SECRET || config.encryption.key;
    // The built-in development secret is public: refuse to protect real keys with it.
    if (!secret && config.isProd) {
      throw new AppError(503, 'Service Unavailable', 'API key storage is not configured', undefined, {
        userMessage: 'API key storage is not configured. Ask your administrator to set ENCRYPTION_KEY.',
      });
    }
    cipher = new EncryptionService(secret);
  }
  return cipher;
}

function table(tenantSlug: string): string {
  return `${tenantService.getSchemaName(tenantSlug)}.ai_provider_settings`;
}

async function findRow(tenantSlug: string, userId: string): Promise<SettingsRow | undefined> {
  const result = await pool.query(
    `SELECT provider, model, api_key_encrypted, api_key_last4, updated_at
       FROM ${table(tenantSlug)} WHERE user_id = $1`,
    [userId]
  );
  return result.rows[0];
}

function toView(row: SettingsRow | undefined): AiSettingsView {
  return {
    configured: !!row,
    provider: row?.provider ?? null,
    model: row?.model ?? null,
    apiKeyMasked: row ? `••••••••${row.api_key_last4}` : null,
    updatedAt: row ? new Date(row.updated_at).toISOString() : null,
    defaultModels: DEFAULT_MODELS,
  };
}

export const aiSettingsService = {
  async get(tenantSlug: string, userId: string): Promise<AiSettingsView> {
    return toView(await findRow(tenantSlug, userId));
  },

  async save(tenantSlug: string, userId: string, input: SaveAiSettingsInput): Promise<AiSettingsView> {
    const existing = await findRow(tenantSlug, userId);

    // A key only works with the provider that issued it, so changing provider needs a new one
    // (and the stored key is never sent to a different company).
    if (!input.apiKey && (!existing || existing.provider !== input.provider)) {
      throw new BadRequestError('An API key is required for this provider');
    }

    const model = input.model || (existing?.provider === input.provider ? existing.model : DEFAULT_MODELS[input.provider]);
    const encrypted = input.apiKey
      ? encryption().encrypt(input.apiKey, tenantSlug)
      : existing!.api_key_encrypted;
    const last4 = input.apiKey ? input.apiKey.slice(-4) : existing!.api_key_last4;

    const result = await pool.query(
      `INSERT INTO ${table(tenantSlug)} (user_id, provider, model, api_key_encrypted, api_key_last4)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (user_id) DO UPDATE SET
         provider = EXCLUDED.provider,
         model = EXCLUDED.model,
         api_key_encrypted = EXCLUDED.api_key_encrypted,
         api_key_last4 = EXCLUDED."api_key_last4",
         updated_at = NOW()
       RETURNING provider, model, api_key_encrypted, api_key_last4, updated_at`,
      [userId, input.provider, model, encrypted, last4]
    );
    return toView(result.rows[0]);
  },

  async remove(tenantSlug: string, userId: string): Promise<void> {
    await pool.query(`DELETE FROM ${table(tenantSlug)} WHERE user_id = $1`, [userId]);
  },

  /** Decrypted credentials for a model call. Server side only. */
  async getCredentials(tenantSlug: string, userId: string): Promise<AiCredentials> {
    const row = await findRow(tenantSlug, userId);
    if (!row) {
      throw new BadRequestError('The AI assistant is not set up yet. Add your API key in AI settings.');
    }
    const service = encryption();
    try {
      return { provider: row.provider, model: row.model, apiKey: service.decrypt(row.api_key_encrypted, tenantSlug) };
    } catch {
      throw new BadRequestError('Your stored API key can no longer be read. Save it again in AI settings.');
    }
  },
};
