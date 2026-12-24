import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import pg from 'pg';

/**
 * Article suggestions, deflections, ticket links and the knowledge report
 * against a real PostgreSQL and Redis: the repository's own migrations on an
 * empty database, a freshly created tenant and the real routes.
 *
 * Runs only with throwaway servers (CI shares these with the on-call suite):
 *
 *   ONCALL_IT_DATABASE_URL=postgres://postgres@127.0.0.1:<port>/postgres
 *   ONCALL_IT_REDIS_URL=redis://127.0.0.1:<port>
 */
const env = vi.hoisted(() => {
  const adminUrl = process.env.ONCALL_IT_DATABASE_URL;
  const redisUrl = process.env.ONCALL_IT_REDIS_URL;
  const database = `kbassist_it_${process.pid}_${Date.now()}`;
  if (adminUrl && redisUrl) {
    const url = new URL(adminUrl);
    url.pathname = `/${database}`;
    process.env.DATABASE_URL = url.toString();
    process.env.REDIS_URL = redisUrl;
    process.env.LOG_LEVEL = 'fatal';
    process.env.APP_BASE_URL = 'https://desk.example.test';
  }
  return { adminUrl, database, enabled: Boolean(adminUrl && redisUrl) };
});

vi.unmock('../../src/config/redis.js');

const BACKEND = path.resolve(__dirname, '../..');

describe.skipIf(!env.enabled)('knowledge assistance (PostgreSQL + Redis)', () => {
  let pool: pg.Pool;
  let app: import('fastify').FastifyInstance;
  type Actor = { id: string; headers: { authorization: string } };
  let admin: Actor, agent: Actor, requester: Actor;

  const migrate = () =>
    execFileSync('npx', ['tsx', 'src/migrations/run.ts'], {
      cwd: BACKEND,
      env: { ...process.env, JWT_SECRET: 'integration-test-secret-at-least-32-characters' },
      stdio: 'pipe',
    });
  const adminDb = async (sql: string) => {
    const client = new pg.Client({ connectionString: env.adminUrl });
    await client.connect();
    try {
      await client.query(sql);
    } finally {
      await client.end();
    }
  };

  async function call(actor: Actor, method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) {
    const response = await app.inject({ method, url, payload, headers: actor.headers });
    return { status: response.statusCode, body: response.body ? response.json() : null };
  }
  async function article(title: string, extra: Record<string, unknown> = {}) {
    const response = await call(admin, 'POST', '/v1/kb', {
      title, content: 'Restart the print spooler and clear the waiting jobs.', status: 'published', visibility: 'public', ...extra,
    });
    expect(response.status).toBe(201);
    return response.body as { id: string; status: string };
  }
  async function issue(title: string) {
    const response = await call(requester, 'POST', '/v1/issues', { title, description: 'It stopped this morning.' });
    expect(response.status).toBe(201);
    return response.body as { id: string };
  }
  const suggest = async (actor: Actor, title: string) =>
    (await call(actor, 'GET', '/v1/kb/suggest?source=issue_form&title=' + encodeURIComponent(title))).body.data as { id: string; title: string }[];
  const linkedTo = async (kind: 'issue' | 'problem', id: string) =>
    ((await call(agent, 'GET', `/v1/kb/${kind}/${id}`)).body.data as { id: string }[]).map(row => row.id);

  beforeAll(async () => {
    await adminDb(`CREATE DATABASE ${env.database}`);
    migrate();
    pool = (await import('../../src/config/database.js')).pool;
    const { tenantService } = await import('../../src/services/tenant.js');
    await tenantService.create({ name: 'Acme', slug: 'acme', adminEmail: 'admin@acme.test', adminName: 'Admin', adminPassword: 'Passw0rd!Passw0rd' });
    const tenantId = (await pool.query(`SELECT id FROM public.tenants WHERE slug = 'acme'`)).rows[0].id;

    const Fastify = (await import('fastify')).default;
    const jwt = (await import('@fastify/jwt')).default;
    app = Fastify();
    await app.register(jwt, { secret: 'integration-test-secret-at-least-32-characters' });
    await app.register((await import('../../src/plugins/errorHandler.js')).default);
    await app.register((await import('../../src/middleware/validation.js')).validationPlugin);
    await app.register((await import('../../src/routes/knowledge.js')).default, { prefix: '/v1/kb' });
    await app.register((await import('../../src/routes/issues.js')).default, { prefix: '/v1/issues' });
    await app.ready();

    async function actor(role: string): Promise<Actor> {
      const email = `${role}-it@acme.test`;
      const id = (await pool.query(
        `INSERT INTO tenant_acme.users (email, name, password_hash, status) VALUES ($1, $2, 'x', 'active') RETURNING id`,
        [email, role]
      )).rows[0].id;
      await pool.query(`INSERT INTO tenant_acme.user_roles (user_id, role_id) SELECT $1, id FROM tenant_acme.roles WHERE name = $2`, [id, role]);
      const token = app.jwt.sign({ userId: id, tenantId, tenantSlug: 'acme', email, roles: [role] });
      return { id, headers: { authorization: 'Bearer ' + token } };
    }
    admin = await actor('admin');
    agent = await actor('agent');
    requester = await actor('requester');
  }, 180_000);

  afterAll(async () => {
    if (!env.enabled) return;
    await app?.close();
    await pool?.end();
    (await import('../../src/config/redis.js')).redis.disconnect();
    await adminDb(`DROP DATABASE IF EXISTS ${env.database} WITH (FORCE)`);
  });

  it('suggests at most five published articles, only from three words, and only readable ones', async () => {
    const best = await article('Clear a stuck printer queue');
    for (let i = 0; i < 6; i++) await article(`Printer maintenance guide ${i}`);
    const hidden = [
      await article('Printer queue draft', { status: 'draft' }),
      await article('Printer queue archived', { status: 'archived' }),
      await article('Printer queue restricted', { visibility: 'restricted' }),
      await article('Printer queue internal', { visibility: 'internal' }),
    ];
    const bodyOnly = await article('Weekly notes', { content: 'When the plotter cartridge jams, open the tray.' });

    expect(await suggest(requester, 'printer queue')).toEqual([]);
    const found = await suggest(requester, 'printer queue is stuck');
    expect(found).toHaveLength(5);
    expect(found[0].id).toBe(best.id);
    expect((await suggest(requester, 'the plotter cartridge')).map(row => row.id)).toContain(bodyOnly.id);

    for (const query of ['printer queue draft', 'printer queue archived', 'printer queue restricted', 'printer queue internal']) {
      const ids = (await suggest(requester, query)).map(row => row.id);
      expect(ids.filter(id => hidden.some(item => item.id === id)), query).toEqual([]);
    }
    expect((await suggest(agent, 'printer queue internal')).map(row => row.id)).toContain(hidden[3].id);
    expect((await suggest(agent, 'printer queue restricted')).map(row => row.id)).not.toContain(hidden[2].id);
  });

  it('records a deflection with article, user and search text and creates no issue', async () => {
    const target = await article('Reset a forgotten password');
    const before = (await pool.query('SELECT COUNT(*) FROM tenant_acme.issues')).rows[0].count;
    const response = await call(requester, 'POST', `/v1/kb/${target.id}/deflect`, { searchText: 'forgot my password', source: 'portal' });
    expect(response.status).toBe(201);
    expect((await pool.query('SELECT article_id, user_id, search_text FROM tenant_acme.kb_deflections WHERE id = $1', [response.body.id])).rows[0])
      .toEqual({ article_id: target.id, user_id: requester.id, search_text: 'forgot my password' });
    expect((await pool.query('SELECT COUNT(*) FROM tenant_acme.issues')).rows[0].count).toBe(before);

    const draft = await article('Password draft notes', { status: 'draft' });
    expect((await call(requester, 'POST', `/v1/kb/${draft.id}/deflect`, { searchText: 'x', source: 'portal' })).status).toBe(404);
  });

  it('links one article to many tickets without duplicates and removes links', async () => {
    const shared = await article('Shared fix for many tickets');
    const one = await issue('First ticket for the shared fix');
    const two = await issue('Second ticket for the shared fix');
    const problem = (await pool.query(
      `INSERT INTO tenant_acme.problems (problem_number, title) VALUES ('PRB-IT1', 'Root cause') RETURNING id`
    )).rows[0];

    for (const target of [{ issueId: one.id }, { issueId: two.id }, { problemId: problem.id }, { issueId: one.id }]) {
      expect((await call(agent, 'POST', `/v1/kb/${shared.id}/link`, target)).status).toBe(200);
    }
    expect(await linkedTo('issue', one.id)).toEqual([shared.id]);
    expect(await linkedTo('issue', two.id)).toEqual([shared.id]);
    expect(await linkedTo('problem', problem.id)).toEqual([shared.id]);

    expect((await call(requester, 'DELETE', `/v1/kb/${shared.id}/link/issue/${two.id}`)).status).toBe(403);
    expect((await call(agent, 'DELETE', `/v1/kb/${shared.id}/link/issue/${two.id}`)).status).toBe(204);
    expect(await linkedTo('issue', two.id)).toEqual([]);
    expect(await linkedTo('issue', one.id)).toEqual([shared.id]);
  });

  it('link and reply adds a public comment, and refuses an article the reporter cannot open', async () => {
    const open = await article('Restart the mail client');
    const internal = await article('Mail server console steps', { visibility: 'internal' });
    const ticket = await issue('Mail client keeps closing');

    expect((await call(agent, 'POST', `/v1/kb/${internal.id}/link-and-reply`, { issueId: ticket.id })).status).toBe(409);
    expect(await linkedTo('issue', ticket.id)).toEqual([]);
    expect((await call(agent, 'POST', `/v1/kb/${open.id}/link-and-reply`, { issueId: ticket.id })).status).toBe(200);

    const comments = (await pool.query('SELECT content, is_internal FROM tenant_acme.issue_comments WHERE issue_id = $1', [ticket.id])).rows;
    expect(comments).toHaveLength(1);
    expect(comments[0].is_internal).toBe(false);
    expect(comments[0].content).toContain('Restart the mail client');
    expect(comments[0].content).toContain(`https://desk.example.test/knowledge-base/${open.id}`);
    expect(await linkedTo('issue', ticket.id)).toEqual([open.id]);
  });

  it('links a draft made from an issue, even when another article has the same title', async () => {
    const ticket = await issue('Projector will not start');
    const first = await article('Projector will not start', { status: 'draft', relatedIssueId: ticket.id });
    const second = await article('Projector will not start', { status: 'draft', relatedIssueId: ticket.id });
    const rows = (await call(admin, 'GET', `/v1/kb/issue/${ticket.id}`)).body.data as { id: string }[];
    expect(rows.map(row => row.id).sort()).toEqual([first.id, second.id].sort());
  });

  it('reports deflections and searches with no results for a date range', async () => {
    for (const query of ['holographic badge reader', 'holographic badge reader offline']) await suggest(requester, query);
    const today = new Date().toISOString().slice(0, 10);
    const report = (await call(admin, 'GET', `/v1/kb/report?from=${today}&to=${today}`)).body;
    const queries = report.zeroResultSearches.queries.map((row: { query: string }) => row.query);
    expect(queries).toContain('holographic badge reader offline');
    expect(queries).not.toContain('holographic badge reader');
    expect(report.deflections.total).toBe(1);
    expect(report.mostLinked.length).toBeGreaterThan(0);

    const past = (await call(admin, 'GET', '/v1/kb/report?from=2020-01-01&to=2020-01-31')).body;
    expect([past.deflections.total, past.zeroResultSearches.total]).toEqual([0, 0]);
    expect((await call(requester, 'GET', '/v1/kb/report')).status).toBe(403);
  });

  it('keeps every existing article link when migrating, and can run twice', async () => {
    const column = await article('Legacy single link');
    const table = await article('Legacy table link');
    const ticket = await issue('Ticket with legacy links');
    // Put the tenant back the way it was before migration 060.
    await pool.query(`ALTER TABLE tenant_acme.kb_issue_links DROP COLUMN linked_by, DROP COLUMN created_at;
      ALTER TABLE tenant_acme.kb_problem_links DROP COLUMN linked_by, DROP COLUMN created_at;
      DROP TABLE tenant_acme.kb_deflections, tenant_acme.kb_search_misses`);
    await pool.query('UPDATE tenant_acme.kb_articles SET related_issue_id = $2 WHERE id = $1', [column.id, ticket.id]);
    await pool.query('INSERT INTO tenant_acme.kb_issue_links (article_id, issue_id) VALUES ($1, $2)', [table.id, ticket.id]);

    for (let run = 0; run < 2; run++) {
      await pool.query(`DELETE FROM public.migrations WHERE name = '060_knowledge_assist'`);
      migrate();
      const rows = (await pool.query('SELECT article_id FROM tenant_acme.kb_issue_links WHERE issue_id = $1', [ticket.id])).rows;
      expect(rows.map(row => row.article_id).sort()).toEqual([column.id, table.id].sort());
    }
  }, 60_000);

  it('answers within 500 ms at the 95th percentile with 10,000 articles', async () => {
    await pool.query(`
      WITH words AS (SELECT string_to_array('printer queue vpn password email laptop monitor network server account access
        software update screen dock battery phone meeting calendar drive folder browser certificate slow crash freeze timeout driver', ' ') AS w)
      INSERT INTO tenant_acme.kb_articles (article_number, title, slug, content, summary, status, visibility)
      SELECT 'PERF' || g, w[1 + g % 29] || ' ' || w[1 + (g / 29) % 29] || ' ' || w[1 + (g * 7) % 29], 'perf-' || g,
        repeat('How to work through the ' || w[1 + (g * 3) % 29] || ' problem ' || md5(g::text) || '. ', 40),
        'Steps for ' || w[1 + (g * 5) % 29], 'published', 'public'
      FROM generate_series(1, 10000) g, words`);
    await pool.query('ANALYZE tenant_acme.kb_articles');

    const queries = ['printer queue is stuck', 'vpn keeps timing out', 'cannot access my account', 'laptop battery drains fast',
      'it does not work', 'zyzzy plover xyzzy', 'shared drive folder access'];
    expect(await suggest(requester, queries[0])).toHaveLength(5);
    const times: number[] = [];
    for (let i = 0; i < 100; i++) {
      const started = performance.now();
      await suggest(requester, queries[i % queries.length]);
      times.push(performance.now() - started);
    }
    times.sort((a, b) => a - b);
    expect(times[94]).toBeLessThan(500);
  }, 120_000);
});
