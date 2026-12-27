/**
 * Protections that exist only on the running server (src/index.ts): security
 * headers, cross-origin rules and request limits. CSRF is in csrf.e2e.ts.
 */
import { expect, test } from './workspace';

test('every answer carries the hardening headers', async ({ request }) => {
  const headers = (await request.get('/health')).headers();
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['x-frame-options']).toBe('SAMEORIGIN');
  expect(headers['strict-transport-security']).toContain('max-age=');
  expect(headers).not.toHaveProperty('x-powered-by');
});

test('a foreign web origin is not allowed to read responses', async ({ request }) => {
  const response = await request.get('/health', { headers: { origin: 'https://attacker.example' } });
  expect(response.headers()['access-control-allow-origin']).not.toBe('https://attacker.example');
  expect(response.headers()['access-control-allow-origin']).not.toBe('*');
});

test('sign-in attempts are counted against a request limit', async ({ request, operator }) => {
  const attempt = () =>
    request.post('/v1/auth/login', {
      data: { tenant: operator.slug, email: operator.email, password: 'not-the-password' },
    });
  const first = await attempt();
  const second = await attempt();
  expect(first.status()).toBe(401);
  expect(Number(first.headers()['x-ratelimit-limit'])).toBeGreaterThan(0);
  expect(Number(second.headers()['x-ratelimit-remaining'])).toBeLessThan(
    Number(first.headers()['x-ratelimit-remaining'])
  );
});
