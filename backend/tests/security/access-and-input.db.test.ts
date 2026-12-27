/**
 * Security checks against the real route table, grouped by OWASP Top 10 (2021)
 * category. Transport protections that live in src/index.ts (security headers,
 * CSRF) are checked over real HTTP in tests/e2e/security-transport.e2e.ts.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { servicesAvailable, startStack, type Stack } from '../helpers/stack.js';
import { createFactories, PASSWORD, type Actor, type Method } from '../helpers/factories.js';

vi.unmock('../../src/config/redis.js');

/**
 * Routes that are meant to answer a caller with no access token. Anything else
 * that does not refuse such a caller fails the test below.
 */
const PUBLIC_ROUTES = [
  /^\/v1\/auth\/(login|register|refresh|forgot-password|reset-password|verify-email|resend-verification)$/,
  // Identity-provider redirects and callbacks: the signed assertion is the credential.
  /^\/v1\/sso\/(discover|providers\/public|login|callback|metadata|exchange|mobile)(\/|$)/,
  // Inbound mail is authenticated by the provider's signature.
  /^\/v1\/email\/webhook\//,
  // Static catalogues of event names and integration types.
  /^\/v1\/integrations\/(types|webhooks\/events)$/,
  // What the login page needs before anybody has signed in.
  /^\/v1\/sso\/options\/:tenantSlug$/,
];

describe.skipIf(!servicesAvailable)('security (PostgreSQL + Redis)', () => {
  let stack: Stack;
  let make: ReturnType<typeof createFactories>;
  let admin: Actor, agent: Actor, alice: Actor, bob: Actor;
  const schema = 'tenant_acme';

  beforeAll(async () => {
    stack = await startStack('security');
    make = createFactories(stack);
    ({ admin } = await make.tenant('acme'));
    agent = await make.user(admin, 'agent');
    alice = await make.user(admin, 'requester', 'alice');
    bob = await make.user(admin, 'requester', 'bob');
  }, 180_000);

  afterAll(async () => {
    await stack?.close();
  }, 60_000);

  const withToken = (token: string) =>
    stack.app.inject({ method: 'GET', url: '/v1/issues', headers: { authorization: `Bearer ${token}` } });

  describe('A01 broken access control', () => {
    it('refuses a caller without a token on every route that is not deliberately public', async () => {
      const id = '00000000-0000-4000-8000-000000000000';
      const open: string[] = [];
      let checked = 0;
      for (const { method, url } of stack.routes) {
        if (method === 'HEAD' || method === 'OPTIONS') continue;
        if (!url.startsWith('/v1/') || PUBLIC_ROUTES.some((pattern) => pattern.test(url))) continue;
        const response = await stack.app.inject({
          method: method as Method,
          url: url.replace(':entity', 'issues').replace(/:[A-Za-z]+/g, id).replace(/\*/g, id),
          payload: method === 'GET' ? undefined : {},
        });
        checked++;
        // 400 is allowed: input validation may answer before the permission check, and reveals nothing.
        if (![400, 401, 403].includes(response.statusCode)) open.push(`${method} ${url} -> ${response.statusCode}`);
      }
      expect(checked).toBeGreaterThan(300);
      expect(open).toEqual([]);
    }, 60_000);

    it('keeps administration away from agents and requesters', async () => {
      const attempts: Array<[Method, string, object?]> = [
        ['GET', '/audit/logs'],
        ['POST', '/users', { email: 'x@acme.test', name: 'X', password: PASSWORD }],
        ['DELETE', `/users/${agent.id}`],
        ['POST', '/roles', { name: 'root', displayName: 'Root' }],
        ['PUT', '/settings', {}],
        ['GET', '/integrations/api-keys'],
      ];
      for (const actor of [agent, alice]) {
        for (const [method, url, payload] of attempts) {
          const response = await make.api(actor, method, url, payload);
          expect([403, 404], `${actor.email} ${method} ${url}: ${response.body}`).toContain(response.statusCode);
        }
      }
    });

    it("does not let one requester read or comment on another's ticket", async () => {
      const issue = await make.issue(alice, { title: 'My payslip is wrong' });
      expect((await make.api(alice, 'GET', `/issues/${issue.id}`)).statusCode).toBe(200);
      for (const [method, url, payload] of [
        ['GET', `/issues/${issue.id}`, undefined],
        ['GET', `/issues/${issue.id}/comments`, undefined],
        ['POST', `/issues/${issue.id}/comments`, { content: 'snooping' }],
      ] as const) {
        const response = await make.api(bob, method, url, payload);
        expect([403, 404], `${method} ${url}`).toContain(response.statusCode);
        expect(response.body).not.toContain('payslip');
      }
    });

    it('ignores server-owned fields a requester adds to a new ticket', async () => {
      const issue = await make.issue(alice, { status: 'closed', reporterId: bob.id, reporter_id: bob.id });
      expect(issue.status).toBe('new');
      expect(issue.reporter_id).toBe(alice.id);
    });
  });

  describe('A07 authentication failures', () => {
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const claims = () => ({ userId: admin.id, tenantSlug: 'acme', tenantId: 't', email: admin.email, roles: ['admin'] });

    it('rejects an unsigned token, a token signed with another key and an expired token', async () => {
      const unsigned = `${encode({ alg: 'none', typ: 'JWT' })}.${encode(claims())}.`;
      const [header, , signature] = admin.token.split('.');
      const tampered = `${header}.${encode(claims())}.${signature}`;
      const expired = stack.app.jwt.sign(claims() as never, { expiresIn: 1, clockTimestamp: Date.now() - 3_600_000 });
      for (const token of [unsigned, tampered, expired, 'not-a-token']) {
        expect((await withToken(token)).statusCode).toBe(401);
      }
      expect((await withToken(admin.token)).statusCode).toBe(200);
    });

    it('answers a wrong password and an unknown account the same way', async () => {
      const attempt = (email: string) =>
        make.api(null, 'POST', '/auth/login', { tenant: 'acme', email, password: 'WrongPassw0rd!' });
      const wrongPassword = await attempt(admin.email);
      const unknownAccount = await attempt('nobody@acme.test');
      expect(wrongPassword.statusCode).toBe(401);
      expect(unknownAccount.statusCode).toBe(401);
      expect(wrongPassword.json().message).toMatch(/^Invalid email or password/);
      expect(unknownAccount.json().message).toMatch(/^Invalid email or password/);
    });

    // KNOWN DEFECT, recorded in docs/TESTING.md: only a real account is told how many attempts
    // remain, which reveals that it exists. Vitest fails this once the messages match.
    it.fails('does not reveal through the message whether an account exists', async () => {
      const attempt = async (email: string) =>
        (await make.api(null, 'POST', '/auth/login', { tenant: 'acme', email, password: 'WrongPassw0rd!' })).json()
          .message;
      expect(await attempt(bob.email)).toBe(await attempt('ghost@acme.test'));
    });

    it('stops honouring an access token after logout', async () => {
      const session = await make.login('acme', agent.email);
      expect((await withToken(session.token)).statusCode).toBe(200);
      await make.ok(session, 'POST', '/auth/logout', {});
      expect((await withToken(session.token)).statusCode).toBe(401);
    });
  });

  describe('A02 sensitive data exposure', () => {
    it('never returns password hashes', async () => {
      for (const url of ['/users', `/users/${agent.id}`, '/auth/me']) {
        const response = await make.api(admin, 'GET', url);
        expect(response.statusCode).toBe(200);
        expect(response.body).not.toMatch(/password_hash|passwordHash|\$2[aby]\$/);
      }
    });
  });

  describe('A03 injection', () => {
    const payloads = [
      "' OR '1'='1",
      `'; DROP TABLE ${schema}.issues; --`,
      "1) UNION SELECT password_hash FROM users --",
      '\\\\%_',
    ];

    it('treats SQL in search, filter and sort parameters as data', async () => {
      await make.issue(admin, { title: 'A record that must survive' });
      const count = async () =>
        Number((await stack.sql<{ n: string }>(`SELECT count(*) AS n FROM ${schema}.issues`))[0].n);
      const before = await count();
      for (const payload of payloads) {
        const encoded = encodeURIComponent(payload);
        for (const url of [`/issues?search=${encoded}`, `/issues?sort=${encoded}&order=asc`, `/users?search=${encoded}`]) {
          const response = await make.api(admin, 'GET', url);
          expect([200, 400], `${url}: ${response.body}`).toContain(response.statusCode);
          expect(response.body).not.toMatch(/\$2[aby]\$|syntax error/);
        }
      }
      expect(await count()).toBe(before);
    });

    it('stores markup as harmless text or removes it', async () => {
      const issue = await make.issue(admin, {
        title: 'Rendering <script>alert(1)</script> check',
        description: 'Before <img src=x onerror="alert(2)"> after',
      });
      await make.ok(admin, 'POST', `/issues/${issue.id}/comments`, {
        content: 'hello <script>alert(3)</script><a href="javascript:alert(4)">link</a>',
      });
      const stored = JSON.stringify([
        await make.ok(admin, 'GET', `/issues/${issue.id}`),
        await make.ok(admin, 'GET', `/issues/${issue.id}/comments`),
      ]);
      expect(stored).not.toMatch(/<script|onerror=|href=\\?"javascript:/i);
    });

    it('rejects malformed input before it reaches the database', async () => {
      for (const [url, payload] of [
        ['/issues', { title: 'x' }],
        ['/issues', { title: 'Long enough title', priority: 'urgent!!' }],
        ['/issues', { title: 'A'.repeat(501) }],
      ] as const) {
        expect((await make.api(admin, 'POST', url, payload)).statusCode).toBe(400);
      }
      expect((await make.api(admin, 'GET', "/issues/1' OR '1'='1")).statusCode).toBe(400);
    });
  });

  describe('A10 server-side request forgery', () => {
    it.each([
      'http://127.0.0.1:5432/',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.1/hook',
      'file:///etc/passwd',
    ])('refuses to register a webhook pointing at %s', async (url) => {
      expect((await registerWebhook(url)).statusCode).toBe(400);
    });

    const registerWebhook = (url: string) =>
      make.api(admin, 'POST', '/integrations/webhooks', { name: 'internal probe', url, events: ['issue.created'] });

    it.each(['http://127.0.0.1:5432/', 'http://[::1]/hook', 'http://169.254.169.254/'])(
      'never opens a connection to %s when delivering',
      async (url) => {
        const { requestPublicWebhook } = await import('../../src/utils/public-webhook.js');
        await expect(requestPublicWebhook(url, { method: 'POST', body: '{}' })).rejects.toThrow('public address');
      }
    );

    // KNOWN DEFECT, recorded in docs/TESTING.md: registration misses bracketed IPv6 literals.
    // Delivery still refuses them (above). Vitest fails this once registration refuses them too.
    it.fails('refuses to register a webhook pointing at an IPv6 loopback literal', async () => {
      expect((await registerWebhook('http://[::1]/hook')).statusCode).toBe(400);
    });
  });
});
