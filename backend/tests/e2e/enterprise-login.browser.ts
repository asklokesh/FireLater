import { expect, test } from '@playwright/test';
import Fastify from 'fastify';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { register } from './workspace';

test('configure an issuer and sign into a fresh browser with a signed corporate identity', async ({
  page,
  browser,
  playwright,
}) => {
  const port = Number(process.env.FIXTURE_IDP_PORT);
  test.skip(!port, 'Run through scripts/test-local.py to allocate a trusted loopback identity provider.');
  const issuer = 'http://127.0.0.1:' + port;
  const service = Fastify();
  const api = await playwright.request.newContext({ baseURL: process.env.API_BASE_URL });
  const visitor = await browser.newContext({ baseURL: process.env.WEB_BASE_URL });
  const clientId = 'firelater-browser';
  const secret = randomUUID();
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = { ...publicKey.export({ format: 'jwk' }), use: 'sig', alg: 'RS256', kid: 'test-key' };
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const grants = new Map<string, { nonce: string; challenge: string }>();
  service.get('/.well-known/openid-configuration', () => ({
    issuer,
    authorization_endpoint: issuer + '/authorize',
    token_endpoint: issuer + '/token',
    jwks_uri: issuer + '/keys',
    response_types_supported: ['code'],
    id_token_signing_alg_values_supported: ['RS256'],
    subject_types_supported: ['public'],
    token_endpoint_auth_methods_supported: ['client_secret_basic'],
  }));
  service.get('/keys', () => ({ keys: [key] }));
  service.get('/authorize', (req, reply) => {
    const q = req.query as Record<string, string>,
      callback = new URL(q.redirect_uri);
    if (
      callback.origin !== process.env.API_BASE_URL ||
      q.client_id !== clientId ||
      q.code_challenge_method !== 'S256'
    )
      return reply.code(400).send();
    const code = randomUUID();
    grants.set(code, { nonce: q.nonce, challenge: q.code_challenge });
    callback.searchParams.set('state', q.state);
    callback.searchParams.set('code', code);
    return reply.redirect(callback.toString());
  });
  service.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string' },
    (_req, body, done) => done(null, new URLSearchParams(String(body))),
  );
  service.post('/token', (req, reply) => {
    const q = req.body as URLSearchParams,
      code = q.get('code') || '',
      grant = grants.get(code);
    grants.delete(code);
    // OAuth client authentication form-encodes each credential before constructing Basic auth.
    const basic = /^Basic ([A-Za-z0-9+/=]+)$/i.exec(req.headers.authorization || '');
    const credentials = basic
      ? Buffer.from(basic[1], 'base64')
          .toString('utf8')
          .split(':')
          .map((value) => new URLSearchParams('v=' + value).get('v'))
      : [];
    if (
      !grant ||
      credentials.length !== 2 ||
      credentials[0] !== clientId ||
      credentials[1] !== secret ||
      createHash('sha256')
        .update(q.get('code_verifier') || '')
        .digest('base64url') !== grant.challenge
    )
      return reply.code(400).send({ error: 'invalid_grant' });
    const now = Math.floor(Date.now() / 1000);
    const jwt =
      encode({ kid: key.kid, alg: 'RS256' }) +
      '.' +
      encode({
        iss: issuer,
        aud: clientId,
        sub: 'browser-test-member',
        iat: now,
        exp: now + 120,
        nonce: grant.nonce,
        email: 'staff@example.test',
        email_verified: true,
        name: 'Duty engineer',
      });
    return {
      access_token: randomUUID(),
      token_type: 'Bearer',
      id_token: jwt + '.' + sign('sha256', Buffer.from(jwt), privateKey).toString('base64url'),
    };
  });
  try {
    await service.listen({ port, host: '127.0.0.1' });
    const account = await register(api);
    await page.goto('/login');
    await page.getByLabel('Organization', { exact: true }).fill(account.slug);
    await page.getByLabel('Email address').fill(account.email);
    await page.getByLabel('Password', { exact: true }).fill(account.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto('/admin/sso');
    await page.getByRole('button', { name: 'Add provider' }).click();
    await page.getByLabel('Display name').fill('Company SSO');
    await page.getByLabel('Issuer URL').fill(issuer);
    await page.getByLabel('Client ID').fill(clientId);
    await page.getByLabel('Client secret').fill(secret);
    await page.getByLabel('Create accounts for new users').check();
    await page.getByRole('button', { name: 'Save provider' }).click();
    await expect(page.getByRole('heading', { name: 'Company SSO' })).toBeVisible();

    const staff = await visitor.newPage();
    await staff.goto('/login');
    await staff.getByLabel('Organization', { exact: true }).fill(account.slug);
    await staff.getByRole('button', { name: 'Enterprise sign-in' }).click();
    const exchange = staff.waitForResponse(
      (r) => r.url().endsWith('/v1/sso/session') && r.request().method() === 'POST',
    );
    await staff.getByRole('link', { name: 'Continue with Company SSO' }).click();
    const session = await (await exchange).json();
    expect(session.user).toMatchObject({ email: 'staff@example.test', roles: ['requester'] });
    // A new SSO account has only the requester role, so it opens the portal, without workspace tools.
    await expect(staff).toHaveURL(/\/portal$/);
    await expect(staff.getByRole('heading', { name: 'How can we help?' })).toBeVisible();
    await expect(staff.getByRole('navigation', { name: 'Portal' })).toBeVisible();
    await expect(staff.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
    await expect(staff.getByRole('button', { name: 'Open workspace assistant' })).toHaveCount(0);
    const cookies = await visitor.cookies();
    expect(cookies.find((c) => c.name === 'refreshToken')?.httpOnly).toBe(true);

    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.getByLabel('Replace client secret')).toBeEmpty();
    await page.getByLabel('Enable sign-in').uncheck();
    await page.getByRole('button', { name: 'Save provider' }).click();
    await expect(page.getByText('OpenID Connect · Disabled')).toBeVisible();
    await page.getByRole('button', { name: 'Remove Company SSO' }).click();
    await page.getByRole('button', { name: 'Remove provider', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'No identity providers yet' })).toBeVisible();
  } finally {
    await Promise.all([service.close(), visitor.close(), api.dispose()]);
  }
});
