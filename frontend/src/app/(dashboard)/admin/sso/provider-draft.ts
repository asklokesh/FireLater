import { mergeDraftFields } from '@/lib/edit-draft';
import type { Provider, Protocol } from '@/lib/sso';

export const formLabels = {
  name: 'Display name',
  enabled: 'Enable sign-in',
  autoCreateUsers: 'Create accounts',
  issuer: 'Issuer URL',
  clientID: 'Client ID',
  clientSecret: 'Client secret',
  idpIssuer: 'Identity provider issuer',
  entryPoint: 'Sign-in URL',
  emailAttribute: 'Email attribute',
  managerAttribute: 'Manager email attribute',
  cert: 'Signing certificate',
} as const;
export const credentialField = (type: Protocol) => (type === 'oidc' ? 'clientSecret' : 'cert');
const protocolKeys = (type: Protocol) =>
  type === 'oidc'
    ? ['issuer', 'clientID', 'clientSecret', 'managerAttribute']
    : ['idpIssuer', 'entryPoint', 'emailAttribute', 'cert', 'managerAttribute'];
export type ProviderValues = Record<string, string | boolean>;
export function providerValues(
  type: Protocol,
  name: string,
  enabled: boolean,
  autoCreateUsers: boolean,
  fields: Record<string, string>,
): ProviderValues {
  return {
    name: name.trim(),
    enabled,
    autoCreateUsers,
    ...Object.fromEntries(
      protocolKeys(type).map((key) => {
        const value = fields[key] ?? '';
        if (key === 'clientSecret') return [key, value];
        if (key === 'emailAttribute') return [key, value.trim() || 'email'];
        return [key, value.trim()];
      }),
    ),
  };
}
export function providerSnapshot(provider: Provider) {
  return providerValues(
    provider.providerType,
    provider.name,
    provider.enabled,
    provider.autoCreateUsers,
    provider.configuration,
  );
}
export function providerUpdate(type: Protocol, draft: ProviderValues, base?: Provider) {
  const original = base && providerSnapshot(base);
  const changed = (key: string) => !original || original[key] !== draft[key];
  const config = Object.fromEntries(
    protocolKeys(type)
      // An emptied manager attribute is sent, so the mapping can be switched off.
      .filter((key) => changed(key) && (draft[key] || (original && key === 'managerAttribute')))
      .map((key) => [key, draft[key]]),
  );
  const payload: Record<string, unknown> = Object.fromEntries(
    ['name', 'enabled', 'autoCreateUsers'].filter(changed).map((key) => [key, draft[key]]),
  );
  if (Object.keys(config).length) payload.configuration = config;
  return payload;
}
export function rebaseProvider(base: Provider, local: ProviderValues, remote: Provider) {
  const merged = mergeDraftFields(providerSnapshot(base), local, providerSnapshot(remote));
  const hidden = credentialField(base.providerType);
  // The server deliberately withholds credentials, so a replacement needs an explicit decision after any conflict.
  if (local[hidden]) merged.conflicts.push(hidden);
  return merged;
}
