import { lookup } from 'node:dns/promises';
import https from 'node:https';
import http from 'node:http';
import { isIP } from 'node:net';
import * as oidc from 'openid-client';
import ipaddr from 'ipaddr.js';
import { SAML, ValidateInResponseTo, type CacheProvider } from '@node-saml/node-saml';
import { redis } from '../../config/redis.js';
import { UnauthorizedError, BadRequestError } from '../../utils/errors.js';
import { callbackUrl, endpoint, entityId, trustedPrivateOrigin } from './configuration.js';
import type { SSOProvider, OIDCConfig, SAMLConfig } from './types.js';

export interface Identity { subject: string; issuer: string; email: string; name: string; managerEmail?: string }

// Pin the resolved IP at connection time, retain TLS verification against the issuer hostname,
// and validate each endpoint discovered by OIDC (including the signing-key endpoint).
export const idpFetch: oidc.CustomFetch = async (resource, options) => {
  const url = endpoint(resource);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addresses.length || (!trustedPrivateOrigin(url) && addresses.some(({ address }) => ipaddr.process(address).range() !== 'unicast'))) {
    throw new BadRequestError('This identity provider network is unavailable.');
  }
  return new Promise<Response>((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    const request = transport.request({
      hostname: addresses[0].address, port: url.port || undefined, servername: isIP(host) ? undefined : host,
      method: options.method, path: url.pathname + url.search, headers: { ...options.headers, host: url.host, 'accept-encoding': 'identity' },
      signal: options.signal || AbortSignal.timeout(10000),
    }, response => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 2_000_000) request.destroy(new Error('Identity provider response too large'));
        else chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => {
        const headers = new Headers();
        for (let i = 0; i < response.rawHeaders.length; i += 2) headers.append(response.rawHeaders[i], response.rawHeaders[i + 1]);
        const status = response.statusCode || 502;
        if (status < 200 || status > 599) { reject(new Error('Invalid identity provider response status')); return; }
        const body = [204,205,304].includes(status) ? null : Uint8Array.from(Buffer.concat(chunks));
        resolve(new Response(body, { status, headers }));
      });
    });
    request.on('error', reject);
    request.end(options.body == null ? undefined : options.body.toString());
  });
};

async function oidcClient(provider: SSOProvider) {
  const cfg = provider.configuration as OIDCConfig;
  const issuer = endpoint(cfg.issuer);
  const allowLoopback = issuer.protocol === 'http:' && trustedPrivateOrigin(issuer);
  const extensions = [oidc.enableNonRepudiationChecks];
  if (allowLoopback) extensions.push(oidc.allowInsecureRequests);
  const discovered = await oidc.discovery(issuer, cfg.clientID, cfg.clientSecret, oidc.ClientSecretBasic(cfg.clientSecret),
    { execute: extensions, [oidc.customFetch]: idpFetch, timeout: 10 });
  const metadata = discovered.serverMetadata();
  endpoint(metadata.authorization_endpoint || '');
  const methods = metadata.token_endpoint_auth_methods_supported;
  if (methods && !methods.includes('client_secret_basic') && methods.includes('client_secret_post')) {
    const config = new oidc.Configuration(metadata, cfg.clientID, cfg.clientSecret, oidc.ClientSecretPost(cfg.clientSecret));
    config[oidc.customFetch] = idpFetch;
    config.timeout = 10;
    extensions.forEach(extension => extension(config));
    return config;
  }
  return discovered;
}

export async function oidcStart(tenant: string, provider: SSOProvider, state: string, verifier: string, nonce: string) {
  const config = await oidcClient(provider);
  return oidc.buildAuthorizationUrl(config, { scope: 'openid profile email', redirect_uri: callbackUrl(tenant, provider.id),
    response_type: 'code', state, nonce, code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    code_challenge_method: 'S256' }).href;
}
export async function oidcFinish(tenant: string, provider: SSOProvider, query: URLSearchParams, state: string, verifier: string, nonce: string): Promise<Identity> {
  const config = await oidcClient(provider);
  const url = new URL(callbackUrl(tenant, provider.id));
  url.search = query.toString();
  const tokens = await oidc.authorizationCodeGrant(config, url, { expectedState: state, expectedNonce: nonce, pkceCodeVerifier: verifier, idTokenExpected: true });
  const claims = tokens.claims();
  if (!claims?.sub) throw new UnauthorizedError('The identity provider did not identify the user.');
  const profile = claims.email_verified === true && claims.email ? claims : await oidc.fetchUserInfo(config, tokens.access_token, claims.sub);
  if (profile.email_verified !== true || typeof profile.email !== 'string') throw new UnauthorizedError('A verified email address is required.');
  const attribute = (provider.configuration as OIDCConfig).managerAttribute;
  const manager = attribute ? claims[attribute] ?? profile[attribute] : undefined;
  return { subject: claims.sub, issuer: claims.iss, email: profile.email, name: typeof profile.name === 'string' ? profile.name : profile.email,
    ...(typeof manager === 'string' ? { managerEmail: manager } : {}) };
}

export function samlClient(tenant: string, provider: SSOProvider, state: string) {
  const cfg = provider.configuration as SAMLConfig;
  const prefix = 'sso:req:' + state + ':';
  const cacheProvider: CacheProvider = {
    async saveAsync(key, value) { return await redis.set(prefix + key, value, 'EX', 600, 'NX') ? { createdAt: Date.now(), value } : null; },
    getAsync(key) { return redis.get(prefix + key); },
    removeAsync(key) { return key ? redis.getdel(prefix + key) : Promise.resolve(null); },
  };
  return new SAML({ issuer: entityId(tenant, provider.id), callbackUrl: callbackUrl(tenant, provider.id),
    entryPoint: endpoint(cfg.entryPoint).href, idpCert: cfg.cert, idpIssuer: cfg.idpIssuer,
    audience: entityId(tenant, provider.id), validateInResponseTo: ValidateInResponseTo.always, cacheProvider,
    wantAssertionsSigned: true, wantAuthnResponseSigned: false, requestIdExpirationPeriodMs: 600000, maxAssertionAgeMs: 300000,
    acceptedClockSkewMs: 30000, signatureAlgorithm: 'sha256', digestAlgorithm: 'sha256',
    ...(cfg.privateKey ? { privateKey: cfg.privateKey } : {}), ...(cfg.decryptionPvk ? { decryptionPvk: cfg.decryptionPvk } : {}),
  });
}

export async function samlFinish(tenant: string, provider: SSOProvider, state: string, response: string): Promise<Identity> {
  const cfg = provider.configuration as SAMLConfig;
  const { profile, loggedOut } = await samlClient(tenant, provider, state).validatePostResponseAsync({ SAMLResponse: response });
  if (!profile || loggedOut || !profile.nameID || !cfg.idpIssuer || profile.issuer !== cfg.idpIssuer) throw new UnauthorizedError('Invalid identity provider assertion.');
  type Confirmation = { $?: { Method?: string }; SubjectConfirmationData?: Array<{ $?: Record<string, string> }> };
  const signed = profile.getAssertion?.() as { Assertion?: { Subject?: Array<{ SubjectConfirmation?: Confirmation[] }> } } | undefined;
  const confirmations = signed?.Assertion?.Subject?.[0]?.SubjectConfirmation;
  const confirmation = confirmations?.[0], details = confirmation?.SubjectConfirmationData?.[0]?.$;
  if (confirmations?.length !== 1 || confirmation?.$?.Method !== 'urn:oasis:names:tc:SAML:2.0:cm:bearer' ||
      !details || !details.NotOnOrAfter || details.Recipient !== callbackUrl(tenant, provider.id) || !details.InResponseTo || details.InResponseTo !== profile.inResponseTo) {
    throw new UnauthorizedError('The signed assertion was not issued for this login.');
  }
  const attribute = cfg.emailAttribute || provider.attributeMappings?.email || 'email';
  const attributes = profile.attributes as Record<string, unknown> | undefined;
  const email = attributes?.[attribute] ?? (attribute === 'email' ? profile.email : undefined);
  if (typeof email !== 'string') throw new UnauthorizedError('Email attribute missing from signed assertion.');
  const manager = cfg.managerAttribute ? attributes?.[cfg.managerAttribute] : undefined;
  return { subject: profile.nameID, issuer: profile.issuer, email, name: typeof attributes?.displayName === 'string' ? attributes.displayName : email,
    ...(typeof manager === 'string' ? { managerEmail: manager } : {}) };
}
