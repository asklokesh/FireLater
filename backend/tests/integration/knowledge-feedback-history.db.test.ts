import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';

/**
 * KB article feedback and version history against a real PostgreSQL database,
 * through the real routes.
 *
 * Runs only when KB_DB_TEST_URL points at a database migrated with
 * `npm run migrate` (it registers and drops its own tenant); skipped otherwise.
 */
const DB_URL = process.env.KB_DB_TEST_URL;
if (DB_URL) process.env.DATABASE_URL = DB_URL;

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

describe.skipIf(!DB_URL)('KB feedback and history on PostgreSQL', () => {
  const slug = `kbdb${Date.now().toString(36)}`;
  const schema = `tenant_${slug}`;
  const password = 'Str0ng!Passw0rd#2026';
  const MISSING_ID = '4f1b3b3e-8f52-4c53-9d0e-0d5c3b1f0a11';
  let app: FastifyInstance;
  let pool: typeof import('../../src/config/database.js')['pool'];
  let tenantService: typeof import('../../src/services/tenant.js')['tenantService'];
  let admin: { token: string; id: string };
  let requester: { token: string; id: string };

  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;

  async function call(method: Method, url: string, token: string, payload?: object) {
    const res = await app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
    return { status: res.statusCode, body: res.body ? res.json() : undefined };
  }

  async function createArticle(title: string, extra: object = {}) {
    const res = await call('POST', '/v1/kb', admin.token, { title, content: 'First text', ...extra });
    expect(res.status).toBe(201);
    return res.body as { id: string; version: number };
  }

  const vote = (id: string, token: string, payload: object) =>
    call('POST', `/v1/kb/${id}/feedback`, token, payload);

  const storedCounts = async (id: string) =>
    (
      await q(
        `SELECT a.helpful_count, a.not_helpful_count,
                COUNT(f.id) FILTER (WHERE f.is_helpful)::int AS helpful_votes,
                COUNT(f.id) FILTER (WHERE NOT f.is_helpful)::int AS not_helpful_votes
           FROM ${schema}.kb_articles a
           LEFT JOIN ${schema}.kb_article_feedback f ON f.article_id = a.id
          WHERE a.id = $1 GROUP BY a.id`,
        [id]
      )
    )[0];

  beforeAll(async () => {
    const Fastify = (await import('fastify')).default;
    const jwt = (await import('@fastify/jwt')).default;
    pool = (await import('../../src/config/database.js')).pool;
    tenantService = (await import('../../src/services/tenant.js')).tenantService;

    app = Fastify();
    await app.register((await import('@fastify/cookie')).default);
    await app.register(jwt, { secret: process.env.JWT_SECRET! });
    await app.register((await import('../../src/plugins/errorHandler.js')).default);
    await app.register((await import('../../src/middleware/validation.js')).validationPlugin);
    (await import('../../src/middleware/auditHooks.js')).registerAuditHooks(app);
    await app.register((await import('../../src/routes/auth.js')).default, { prefix: '/v1/auth' });
    await app.register((await import('../../src/routes/knowledge.js')).default, { prefix: '/v1/kb' });
    await app.ready();

    // First tenant and first account, through the product's own registration route
    const registered = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      payload: {
        tenantName: 'KB DB test',
        tenantSlug: slug,
        adminEmail: `admin@${slug}.test`,
        adminName: 'Ada Admin',
        adminPassword: password,
      },
    });
    expect(registered.statusCode).toBe(201);
    admin = {
      token: registered.json().accessToken,
      id: (await q(`SELECT id FROM ${schema}.users WHERE email = $1`, [`admin@${slug}.test`]))[0].id,
    };

    // A second account that holds only the requester role (kb:read)
    const second = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      headers: { 'x-tenant-slug': slug },
      payload: { email: `req@${slug}.test`, password, name: 'Remy Requester' },
    });
    expect(second.statusCode).toBe(201);
    const requesterId = second.json().user.id as string;
    await q(
      `INSERT INTO ${schema}.user_roles (user_id, role_id)
       SELECT $1, id FROM ${schema}.roles WHERE name = 'requester'`,
      [requesterId]
    );
    const login = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: { 'x-tenant-slug': slug },
      payload: { email: `req@${slug}.test`, password },
    });
    expect(login.statusCode).toBe(200);
    requester = { token: login.json().accessToken, id: requesterId };
  });

  afterAll(async () => {
    await app?.close();
    if (!pool) return;
    await tenantService.delete(slug).catch(() => undefined);
    await pool.end();
  });

  it('loads an article and the article list for the page that shows the vote buttons', async () => {
    const article = await createArticle('Read me first', { status: 'published' });

    const one = await call('GET', `/v1/kb/${article.id}`, requester.token);
    const list = await call('GET', '/v1/kb', requester.token);

    expect(one.status).toBe(200);
    expect(one.body.author).toMatchObject({ id: admin.id, name: 'Ada Admin' });
    expect(list.status).toBe(200);
    expect(list.body.data[0].author).toMatchObject({ id: admin.id });
  });

  it('stores the vote and comment for the signed-in user', async () => {
    const article = await createArticle('Reset your password', { status: 'published' });

    const res = await vote(article.id, requester.token, { isHelpful: true, comment: 'Solved it' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ helpful_count: 1, not_helpful_count: 0 });
    expect(
      await q(`SELECT user_id, is_helpful, comment FROM ${schema}.kb_article_feedback WHERE article_id = $1`, [article.id])
    ).toEqual([{ user_id: requester.id, is_helpful: true, comment: 'Solved it' }]);
  });

  it('replaces a second vote and keeps the counts equal to the stored votes', async () => {
    const article = await createArticle('Connect to the VPN', { status: 'published' });
    await vote(article.id, requester.token, { isHelpful: true, comment: 'Good' });
    await vote(article.id, admin.token, { isHelpful: true });
    // fill the article cache, which must not keep the old counts
    await call('GET', `/v1/kb/${article.id}`, requester.token);

    const res = await vote(article.id, requester.token, { isHelpful: false });

    expect(res.status).toBe(200);
    expect(await storedCounts(article.id)).toEqual({
      helpful_count: 1,
      not_helpful_count: 1,
      helpful_votes: 1,
      not_helpful_votes: 1,
    });
    expect(
      await q(
        `SELECT is_helpful, comment FROM ${schema}.kb_article_feedback WHERE article_id = $1 AND user_id = $2`,
        [article.id, requester.id]
      )
    ).toEqual([{ is_helpful: false, comment: null }]);
    const shown = await call('GET', `/v1/kb/${article.id}`, requester.token);
    expect(shown.body).toMatchObject({ helpful_count: 1, not_helpful_count: 1 });
  });

  it('keeps the counts right when many users vote at the same time', async () => {
    const article = await createArticle('Set up a printer', { status: 'published' });
    const users = await q(
      `INSERT INTO ${schema}.users (email, name, status)
       SELECT 'voter' || n || '@example.test', 'Voter ' || n, 'active' FROM generate_series(1, 20) n
       RETURNING id`
    );
    const { knowledgeService } = await import('../../src/services/knowledge.js');

    // every user votes twice at once, ending in no particular order
    await Promise.all(
      users.flatMap((u, i) => [
        knowledgeService.submitFeedback(slug, article.id, u.id, { isHelpful: i % 2 === 0 }),
        knowledgeService.submitFeedback(slug, article.id, u.id, { isHelpful: i % 3 === 0 }),
      ])
    );

    const counts = await storedCounts(article.id);
    expect(counts.helpful_votes + counts.not_helpful_votes).toBe(20);
    expect(counts.helpful_count).toBe(counts.helpful_votes);
    expect(counts.not_helpful_count).toBe(counts.not_helpful_votes);
  });

  it('returns 404 for a missing article and 400 for one that is not published', async () => {
    const missing = await vote(MISSING_ID, requester.token, { isHelpful: true });
    expect(missing.status).toBe(404);

    for (const status of ['draft', 'archived']) {
      const article = await createArticle(`Article in ${status}`, { status });
      const res = await vote(article.id, requester.token, { isHelpful: true });
      expect(res.status).toBe(400);
      expect(await storedCounts(article.id)).toMatchObject({ helpful_count: 0, helpful_votes: 0 });
    }
  });

  it('rejects a malformed vote or article id with 400', async () => {
    const article = await createArticle('Validate the input', { status: 'published' });
    expect((await vote(article.id, requester.token, {})).status).toBe(400);
    expect((await vote(article.id, requester.token, { isHelpful: 'yes' })).status).toBe(400);
    expect((await vote(article.id, requester.token, { isHelpful: true, comment: 'x'.repeat(2001) })).status).toBe(400);
    expect((await vote('nope', requester.token, { isHelpful: true })).status).toBe(400);
    expect((await call('GET', '/v1/kb/nope/history', requester.token)).status).toBe(400);
  });

  it('records the creation and each update, newest first', async () => {
    const article = await createArticle('Order a laptop', { tags: ['hardware'] });

    const first = await call('PUT', `/v1/kb/${article.id}`, admin.token, { title: 'Order a new laptop' });
    expect(first.status).toBe(200);
    expect(first.body.version).toBe(2);
    const second = await call('PUT', `/v1/kb/${article.id}`, admin.token, {
      content: 'Second text',
      status: 'published',
      tags: ['hardware'], // unchanged, so not listed
    });
    expect(second.body.version).toBe(3);

    const res = await call('GET', `/v1/kb/${article.id}/history`, requester.token);

    expect(res.status).toBe(200);
    expect(res.body.map((e: any) => [e.version, e.action])).toEqual([
      [3, 'updated'],
      [2, 'updated'],
      [1, 'created'],
    ]);
    for (const entry of res.body) {
      expect(entry).toMatchObject({ article_id: article.id, changed_by: admin.id, changed_by_name: 'Ada Admin' });
    }
    const [latest, middle, created] = res.body;
    expect(Object.keys(latest.changes).sort()).toEqual(['content', 'status']);
    expect(latest.changes.status).toEqual({ old: 'draft', new: 'published' });
    expect(latest.changes.content.old).toContain('First text');
    expect(latest.changes.content.new).toContain('Second text');
    expect(latest.content_snapshot).toContain('Second text');
    expect(middle.changes).toEqual({ title: { old: 'Order a laptop', new: 'Order a new laptop' } });
    expect(middle.content_snapshot).toContain('First text');
    expect(Object.keys(created.changes).sort()).toEqual(['content', 'status', 'tags', 'title', 'type', 'visibility']);
    expect(created.changes.title).toEqual({ old: null, new: 'Order a laptop' });
    expect(created.content_snapshot).toContain('First text');
  });

  it('gives concurrent updates their own versions, each compared with the one it replaced', async () => {
    const article = await createArticle('Concurrent title 0');
    const { knowledgeService } = await import('../../src/services/knowledge.js');

    await Promise.all(
      Array.from({ length: 15 }, (_, i) =>
        knowledgeService.updateArticle(slug, article.id, { title: `Concurrent title ${i + 1}` }, admin.id)
      )
    );

    const history = (await knowledgeService.getArticleHistory(slug, article.id)) as any[];
    expect(history.map((e) => e.version)).toEqual(Array.from({ length: 16 }, (_, i) => 16 - i));
    for (let i = 0; i < history.length - 1; i++) {
      expect(history[i].changes.title.old).toBe(history[i + 1].changes.title.new);
      expect(history[i].created_at.getTime()).toBeGreaterThanOrEqual(history[i + 1].created_at.getTime());
    }
  });

  it('writes no history for a rejected update, and returns 404 for a missing article', async () => {
    const before = await q(`SELECT COUNT(*)::int AS n FROM ${schema}.kb_article_history`);

    expect((await call('PUT', `/v1/kb/${MISSING_ID}`, admin.token, { title: 'Nobody home' })).status).toBe(404);
    expect((await call('GET', `/v1/kb/${MISSING_ID}/history`, requester.token)).status).toBe(404);

    expect(await q(`SELECT COUNT(*)::int AS n FROM ${schema}.kb_article_history`)).toEqual(before);
  });

  it('needs kb:read for feedback and history', async () => {
    const article = await createArticle('Permission check', { status: 'published' });
    const outsider = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      headers: { 'x-tenant-slug': slug },
      payload: { email: `none@${slug}.test`, password, name: 'No Roles' },
    });
    const token = outsider.json().accessToken as string;

    expect((await vote(article.id, token, { isHelpful: true })).status).toBe(403);
    expect((await call('GET', `/v1/kb/${article.id}/history`, token)).status).toBe(403);
    expect((await app.inject({ method: 'GET', url: `/v1/kb/${article.id}/history` })).statusCode).toBe(401);
  });
});
