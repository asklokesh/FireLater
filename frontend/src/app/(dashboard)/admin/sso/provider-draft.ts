import type { Translator } from '@/i18n/types';
import { mergeDraftFields } from '@/lib/edit-draft';
import type { Provider, Protocol } from '@/lib/sso';

export const makeFormLabels = (t: Translator) => ({
  name: t('displayName'),
  enabled: t('enableSignIn'),
  autoCreateUsers: t('createAccounts'),
  issuer: t('issuerUrl'),
  clientID: t('clientId'),
  clientSecret: t('clientSecret'),
  idpIssuer: t('identityProviderIssuer'),
  entryPoint: t('signInUrl'),
  emailAttribute: t('emailAttribute'),
  cert: t('signingCertificate'),
});
export const credentialField = (type: Protocol) => (type === 'oidc' ? 'clientSecret' : 'cert');
const protocolKeys = (type: Protocol) =>
  type === 'oidc'
    ? ['issuer', 'clientID', 'clientSecret']
    : ['idpIssuer', 'entryPoint', 'emailAttribute', 'cert'];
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
      .filter((key) => changed(key) && draft[key])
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
