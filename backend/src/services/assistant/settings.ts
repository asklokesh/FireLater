import { pool } from '../../config/database.js';
import { config } from '../../config/index.js';
import { encrypt, decrypt } from '../../utils/encryption.js';
import { BadRequestError, ConflictError, ServiceUnavailableError } from '../../utils/errors.js';
import type { JwtPayload } from '../../types/index.js';

export const providers = ['openai', 'anthropic', 'openrouter'] as const;
export type Provider = typeof providers[number];
export type Owner = Pick<JwtPayload, 'tenantId' | 'userId'>;
const defaults: Record<Provider, string> = {
  openai: 'gpt-4.1-mini',
  anthropic: 'claude-sonnet-4-6',
  openrouter: 'openai/gpt-4.1-mini',
};
interface SavedCredential { model: string; ciphertext: string }
interface PreferenceRow { active_provider: Provider | null; providers: Partial<Record<Provider, SavedCredential>> }
export interface Credential { provider: Provider; model: string; apiKey: string }

async function read(owner: Owner): Promise<PreferenceRow> {
  const result = await pool.query<PreferenceRow>(
    'SELECT active_provider, providers FROM public.assistant_preferences WHERE tenant_id = $1 AND user_id = $2',
    [owner.tenantId, owner.userId]
  );
  return result.rows[0] ?? { active_provider: null, providers: {} };
}

function present(row: PreferenceRow) {
  return {
    activeProvider: row.active_provider,
    providers: providers.map(provider => ({
      provider, model: row.providers[provider]?.model ?? defaults[provider], configured: Boolean(row.providers[provider]),
    })),
  };
}
export async function getSettings(owner: Owner) { return present(await read(owner)); }

export async function saveSettings(owner: Owner, provider: Provider, model: string, apiKey?: string) {
  // A single row update serializes simultaneous provider switches and credential rotations.
  const identity = [owner.tenantId, owner.userId, provider, model];
  if (apiKey && !config.encryption.key) {
    throw new ServiceUnavailableError('Configure ENCRYPTION_KEY on the server to save provider keys.');
  }
  const result = apiKey
    ? await pool.query<PreferenceRow>(`
        INSERT INTO public.assistant_preferences (tenant_id, user_id, active_provider, providers)
        VALUES ($1, $2, $3, jsonb_build_object($3::text, jsonb_build_object('model', $4::text, 'ciphertext', $5::text)))
        ON CONFLICT (tenant_id, user_id) DO UPDATE SET
          providers = assistant_preferences.providers || EXCLUDED.providers,
          active_provider = EXCLUDED.active_provider, updated_at = now()
        RETURNING active_provider, providers`, [...identity, encrypt(apiKey)])
    : await pool.query<PreferenceRow>(`
        UPDATE public.assistant_preferences SET active_provider = $3,
          providers = jsonb_set(providers, ARRAY[$3::text, 'model'], to_jsonb($4::text)), updated_at = now()
        WHERE tenant_id = $1 AND user_id = $2 AND providers ? $3
        RETURNING active_provider, providers`, identity);
  if (!result.rows[0]) throw new BadRequestError('Enter an API key to connect this provider.');
  return present(result.rows[0]);
}

export async function removeSettings(owner: Owner, provider: Provider) {
  const result = await pool.query<PreferenceRow>(`
    UPDATE public.assistant_preferences SET providers = providers - $3::text,
      active_provider = CASE WHEN active_provider = $3 THEN NULL ELSE active_provider END, updated_at = now()
    WHERE tenant_id = $1 AND user_id = $2 RETURNING active_provider, providers`, [owner.tenantId, owner.userId, provider]);
  return present(result.rows[0] ?? { active_provider: null, providers: {} });
}

export async function getCredential(owner: Owner): Promise<Credential> {
  const { active_provider: provider, providers: saved } = await read(owner);
  const entry = provider && saved[provider];
  if (!entry || !provider) throw new ConflictError('Connect an AI provider to start a conversation.');
  const apiKey = decrypt(entry.ciphertext);
  if (!apiKey || apiKey === entry.ciphertext) throw new ServiceUnavailableError('The saved key could not be decrypted. Reconnect the provider.');
  return { provider, model: entry.model, apiKey };
}
