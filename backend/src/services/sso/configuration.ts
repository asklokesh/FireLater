import { X509Certificate } from 'node:crypto';
import { z } from 'zod';
import { BadRequestError } from '../../utils/errors.js';
import { encrypt, decrypt } from '../../utils/encryption.js';
import type { SSOProvider } from './types.js';

const text = z.string().trim().min(1).max(2048);
// The claim or attribute that carries the manager's email address.
const managerAttribute = z.string().trim().max(2048).optional();
export const oidcFields = z.object({ issuer: text, clientID: text, clientSecret: z.string().min(1).max(8192), managerAttribute }).strict();
export const samlFields = z.object({
  entryPoint: text, idpIssuer: text, emailAttribute: text.default('email'), cert: z.string().max(32768).min(1),
  managerAttribute,
}).strict();

const common = { name: z.string().trim().min(1).max(100), enabled: z.boolean().optional(), autoCreateUsers: z.boolean().optional() };
export const createProviderSchema = z.discriminatedUnion('providerType', [
  z.object({ ...common, providerType: z.literal('oidc'), configuration: oidcFields }).strict(),
  z.object({ ...common, providerType: z.literal('saml'), configuration: samlFields }).strict(),
]);
export const updateProviderSchema = z.object({ ...common, name: common.name.optional(),
  expectedRevision: z.string().min(1).max(64).optional(),
  configuration: z.union([oidcFields.partial(), samlFields.partial()]).optional(),
}).strict().refine(value => Object.keys(value).some(key => key !== 'expectedRevision'));

const secretFields = ['clientSecret', 'cert', 'privateKey', 'decryptionPvk'];
export function storeConfiguration(configuration: Record<string, unknown>) {
  const result = { ...configuration };
  for (const key of secretFields) {
    if (typeof result[key] === 'string' && result[key]) result[key] = { sealed: encrypt(result[key]) };
  }
  return result;
}
export function readConfiguration(configuration: Record<string, unknown>) {
  const result = { ...configuration };
  for (const key of secretFields) {
    const value = result[key];
    if (value && typeof value === 'object' && 'sealed' in value && typeof value.sealed === 'string') {
      const plain = decrypt(value.sealed);
      if (!plain || plain === value.sealed) throw new Error('Unable to open identity provider credentials');
      result[key] = plain;
    }
  }
  return result;
}
export const webOrigin = () => new URL(process.env.APP_BASE_URL || 'http://localhost:3000').origin;
export const apiOrigin = () => new URL(process.env.API_URL || 'http://localhost:3001').origin;
export const callbackUrl = (tenant: string, id: string) => apiOrigin() + '/v1/sso/callback/' + tenant + '/' + id;
export const entityId = (tenant: string, id: string) => apiOrigin() + '/v1/sso/metadata/' + tenant + '/' + id;
export function presentProvider(tenant: string, provider: SSOProvider) {
  const config = provider.configuration;
  const oidc = 'clientID' in config;
  return {
    id: provider.id, revision: provider.revision, name: provider.name, providerType: provider.providerType, enabled: provider.enabled, autoCreateUsers: provider.autoCreateUsers,
    configuration: {
      ...(oidc ? { issuer: config.issuer, clientID: config.clientID }
        : { idpIssuer: config.idpIssuer || '', entryPoint: config.entryPoint, emailAttribute: config.emailAttribute || provider.attributeMappings?.email || 'email' }),
      ...(config.managerAttribute ? { managerAttribute: config.managerAttribute } : {}),
    },
    hasSecret: Boolean(oidc ? config.clientSecret : config.cert),
    callbackUrl: callbackUrl(tenant, provider.id), entityId: entityId(tenant, provider.id),
    metadataUrl: oidc ? null : entityId(tenant, provider.id),
  };
}
export function trustedPrivateOrigin(url: URL) {
  return (process.env.SSO_TRUSTED_IDP_ORIGINS || '').split(',').map(x => x.trim()).includes(url.origin);
}
export function endpoint(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { throw new BadRequestError('Enter a valid identity provider URL.'); }
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if (url.username || url.password || url.hash || !(url.protocol === 'https:' || (url.protocol === 'http:' && local && trustedPrivateOrigin(url)))) {
    throw new BadRequestError('Identity provider URLs must use HTTPS.');
  }
  return url;
}
export function checkedConfiguration(type: 'saml'|'oidc', input: unknown) {
  if (type === 'oidc') {
    const value = oidcFields.parse(input);
    const issuer = endpoint(value.issuer);
    if (issuer.search) throw new BadRequestError('The issuer URL cannot contain query parameters.');
    return value;
  }
  const value = samlFields.parse(input);
  endpoint(value.entryPoint);
  try { new X509Certificate(value.cert); } catch { throw new BadRequestError('Enter the identity provider signing certificate in PEM format.'); }
  return value;
}
