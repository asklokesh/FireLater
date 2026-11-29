import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';

/**
 * KB feedback and version history against a real PostgreSQL database.
 *
 * Runs only when KB_DB_TEST_URL points at a database migrated with
 * `npm run migrate` (it registers and drops its own tenant); skipped otherwise.
 * Drives the real routes, starting from tenant registration, and covers what the
 * mocked unit tests cannot: the stored rows, the counts, and concurrent writes.
 */
const DB_URL = process.env.KB_DB_TEST_URL;
if (DB_URL) process.env.DATABASE_URL = DB_URL;

type Deps = {
  pool: typeof import('../../src/config/database.js')['pool'];
  tenantService: typeof import('../../src/services/tenant.js')['tenantService'];
  knowledgeService: typeof import('../../src/services/knowledge.js')['knowledgeService'];
};

describe.skipIf(!DB_URL)('knowledge base feedback and history on PostgreSQL', () => {
  const slug = `kbdb${Date.now().toString(36)}`;
  const schema = `tenant_${slug}`;
  const password = 'Sup3r-Secret-Passw0rd!';
  const missingId = '00000000-0000-4000-8000-000000000000';
  let app: FastifyInstance;
  let d: Deps;
  let admin: { token: string; id: string };

  const q = async (sql: string, params: unknown[] = []) => (await d.pool.query(sql, params)).rows;

  const call = async (token: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => {
    const res = await app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
    return { status: res.statusCode, body: res.json() };
  };

  const createArticle = async (title: string, extra: object = {}) => {
    const res = await call(admin.token, 'POST', '/v1/kb', { title, content: 'First content', ...extra });
    expect(res.status).toBe(201);
    return res.body as { id: string; version: number };
  };

  const addUser = async (name: string, role?: string) => {
    const email = `${name}@example.com`;
    const registered = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      headers: { 'x-tenant-slug': slug },
      payload: { email, name, password },
    });
    expect(registered.statusCode).toBe(201);
    const id = registered.json().user.id as string;
    if (role) {
      await q(
        `INSERT INTO ${schema}.user_roles (user_id, role_id)
         SELECT $1, id FROM ${schema}.roles WHERE name = $2`,
        [id, role]
      );
    }
    // Log in again so the token and the permission cache include the role
    const login = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { tenant: slug, email, password },
    });
    expect(login.statusCode).toBe(200);
    return { id, token: login.json().accessToken as string };
  };

  const counts = async (articleId: string) =>
    (
      await q(
        `SELECT a.helpful_count, a.not_helpful_count,
                (SELECT COUNT(*)::int FROM ${schema}.kb_article_feedback f
                  WHERE f.article_id = a.id AND f.is_helpful) AS stored_helpful,
                (SELECT COUNT(*)::int FROM ${schema}.kb_article_feedback f
                  WHERE f.article_id = a.id AND NOT f.is_helpful) AS stored_not_helpful
           FROM ${schema}.kb_articles a WHERE a.id = $1`,
        [articleId]
      )
    )[0];

  beforeAll(async () => {
    const { default: Fastify } = await import('fastify');
    const { default: jwt } = await import('@fastify/jwt');
    const { default: cookie } = await import('@fastify/cookie');
    const { validationPlugin } = await import('../../src/middleware/validation.js');
    const { registerAuditHooks } = await import('../../src/middleware/auditHooks.js');
    const { default: errorHandlerPlugin } = await import('../../src/plugins/errorHandler.js');
    const { default: authRoutes } = await import('../../src/routes/auth.js');
    const { default: knowledgeRoutes } = await import('../../src/routes/knowledge.js');
    d = {
      pool: (await import('../../src/config/database.js')).pool,
      tenantService: (await import('../../src/services/tenant.js')).tenantService,
      knowledgeService: (await import('../../src/services/knowledge.js')).knowledgeService,
    };

    app = Fastify({ logger: false });
    await app.register(cookie, { secret: 'test-cookie-secret' });
    await app.register(jwt, { secret: 'test-jwt-secret-for-testing-only-at-least-32-chars' });
    await app.register(errorHandlerPlugin);
    await app.register(validationPlugin);
    registerAuditHooks(app);
    await app.register(authRoutes, { prefix: '/v1/auth' });
    await app.register(knowledgeRoutes, { prefix: '/v1/kb' });
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      payload: {
        tenantName: 'KB DB Test',
        tenantSlug: slug,
        adminEmail: 'admin@example.com',
        adminName: 'Ada Admin',
        adminPassword: password,
      },
    });
    expect(res.statusCode).toBe(201);
    admin = { token: res.json().accessToken, id: res.json().user.id };
  });

  afterAll(async () => {
    await app?.close();
    if (d) {
      await d.tenantService.delete(slug).catch(() => undefined);
      await d.pool.end();
    }
  });

  it('records the creation of an article', async () => {
    const article = await createArticle('Reset your password', { tags: ['auth'] });

    const res = await call(admin.token, 'GET', `/v1/kb/${article.id}/history`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({
      article_id: article.id,
      version: 1,
      action: 'created',
      changed_by: admin.id,
      changed_by_name: 'Ada Admin',
      // content is stored sanitized (markdown rendered to HTML)
      content_snapshot: '<p>First content</p>\n',
    });
    expect(res.body[0].changes.title).toEqual({ old: null, new: 'Reset your password' });
    expect(res.body[0].changes.tags).toEqual({ old: null, new: ['auth'] });
    expect(res.body[0].changes).not.toHaveProperty('summary');
  });

  it('increments the version and records who changed which fields, newest first', async () => {
    const article = await createArticle('Connect to the VPN');
    const editor = await addUser('edith', 'agent');

    const first = await call(editor.token, 'PUT', `/v1/kb/${article.id}`, {
      content: 'Second content',
      // unchanged value: must not be listed as a change
      title: 'Connect to the VPN',
    });
    const second = await call(admin.token, 'PUT', `/v1/kb/${article.id}`, { status: 'published' });
    expect(first.body.version).toBe(2);
    expect(second.body.version).toBe(3);

    const { body } = await call(admin.token, 'GET', `/v1/kb/${article.id}/history`);

    expect(body.map((e: { version: number }) => e.version)).toEqual([3, 2, 1]);
    expect(body[0]).toMatchObject({ action: 'updated', changed_by: admin.id });
    expect(body[0].changes).toEqual({ status: { old: 'draft', new: 'published' } });
    expect(body[1]).toMatchObject({
      action: 'updated',
      changed_by: editor.id,
      changed_by_name: 'edith',
      content_snapshot: '<p>Second content</p>\n',
    });
    expect(body[1].changes).toEqual({
      content: { old: '<p>First content</p>\n', new: '<p>Second content</p>\n' },
    });
  });

  it('lists articles with their author on a fresh install', async () => {
    const res = await call(admin.token, 'GET', '/v1/kb');

    expect(res.status).toBe(200);
    expect(res.body.data[0].author).toMatchObject({ id: admin.id, name: 'Ada Admin', avatar: null });
  });

  it('keeps one history entry per edit when edits arrive at the same time', async () => {
    const article = await createArticle('Printer troubleshooting');
    const summaries = Array.from({ length: 8 }, (_, i) => `summary ${i}`);

    await Promise.all(
      summaries.map((summary) => d.knowledgeService.updateArticle(slug, article.id, { summary }, admin.id))
    );

    const history = await d.knowledgeService.getArticleHistory(slug, article.id);
    expect(history.map((e) => e.version)).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1]);
    // each entry's old value is what the entry before it wrote
    const oldestFirst = history.slice(0, -1).reverse();
    oldestFirst.forEach((entry, i) => {
      expect(entry.changes.summary.old ?? null).toBe(i === 0 ? null : oldestFirst[i - 1].changes.summary.new);
    });
  });

  it('writes no history for an update of an article that does not exist', async () => {
    const res = await call(admin.token, 'PUT', `/v1/kb/${missingId}`, { summary: 'nobody' });

    expect(res.status).toBe(404);
    const rows = await q(`SELECT 1 FROM ${schema}.kb_article_history WHERE article_id = $1`, [missingId]);
    expect(rows).toEqual([]);
  });

  it('stores one vote per user, replaces it, and keeps the counts equal to the votes', async () => {
    const article = await createArticle('Request a new laptop', { status: 'published' });
    const reader = await addUser('rita', 'requester');
    const url = `/v1/kb/${article.id}/feedback`;
    // fill the article cache so a stale count would show
    await call(reader.token, 'GET', `/v1/kb/${article.id}`);

    const first = await call(reader.token, 'POST', url, { isHelpful: true, comment: 'Clear steps' });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      user_id: reader.id,
      is_helpful: true,
      comment: 'Clear steps',
      helpful_count: 1,
      not_helpful_count: 0,
    });

    const second = await call(reader.token, 'POST', url, { isHelpful: false });
    expect(second.status).toBe(200);
    const rows = await q(
      `SELECT user_id, is_helpful, comment FROM ${schema}.kb_article_feedback WHERE article_id = $1`,
      [article.id]
    );
    expect(rows).toEqual([{ user_id: reader.id, is_helpful: false, comment: null }]);
    expect(await counts(article.id)).toEqual({
      helpful_count: 0, not_helpful_count: 1, stored_helpful: 0, stored_not_helpful: 1,
    });

    await call(admin.token, 'POST', url, { isHelpful: true });
    const shown = await call(reader.token, 'GET', `/v1/kb/${article.id}`);
    expect(shown.body).toMatchObject({ helpful_count: 1, not_helpful_count: 1, version: 1 });
  });

  it('keeps the counts right when many users vote at the same time', async () => {
    const article = await createArticle('Set up email on mobile', { status: 'published' });
    const users = await q(
      `INSERT INTO ${schema}.users (email, name, status)
       SELECT 'voter' || n || '@example.com', 'Voter ' || n, 'active' FROM generate_series(1, 8) n
       RETURNING id`
    );

    const vote = (userId: string, isHelpful: boolean) =>
      d.knowledgeService.submitFeedback(slug, article.id, { userId, isHelpful });

    // Hold the article row so that every vote is in flight before any can finish.
    // 8 votes plus this connection stay within the default pool of 20.
    const blocker = await d.pool.connect();
    await blocker.query('BEGIN');
    await blocker.query(`SELECT 1 FROM ${schema}.kb_articles WHERE id = $1 FOR UPDATE`, [article.id]);
    const votes = Promise.all(users.map((u, i) => vote(u.id, i % 4 === 0)));
    await new Promise((resolve) => setTimeout(resolve, 500));
    await blocker.query('COMMIT');
    blocker.release();
    await votes;

    expect(await counts(article.id)).toEqual({
      helpful_count: 2, not_helpful_count: 6, stored_helpful: 2, stored_not_helpful: 6,
    });

    // every user changes their vote twice at once: still one vote each
    await Promise.all([...users, ...users].map((u, i) => vote(u.id, i % 3 === 0)));

    const result = await counts(article.id);
    expect(result.stored_helpful + result.stored_not_helpful).toBe(8);
    expect(result.helpful_count).toBe(result.stored_helpful);
    expect(result.not_helpful_count).toBe(result.stored_not_helpful);
  });

  it('rejects feedback on missing and unpublished articles without storing it', async () => {
    const draft = await createArticle('Draft only article');
    const archived = await createArticle('Archived article', { status: 'archived' });
    const vote = { isHelpful: true };

    expect((await call(admin.token, 'POST', `/v1/kb/${missingId}/feedback`, vote)).status).toBe(404);
    expect((await call(admin.token, 'POST', `/v1/kb/${draft.id}/feedback`, vote)).status).toBe(400);
    expect((await call(admin.token, 'POST', `/v1/kb/${archived.id}/feedback`, vote)).status).toBe(400);
    expect((await call(admin.token, 'GET', `/v1/kb/${missingId}/history`)).status).toBe(404);

    const rows = await q(
      `SELECT 1 FROM ${schema}.kb_article_feedback WHERE article_id = ANY($1)`,
      [[draft.id, archived.id]]
    );
    expect(rows).toEqual([]);
  });

  it('requires kb:read for feedback and history', async () => {
    const article = await createArticle('Permission check article', { status: 'published' });
    const nobody = await addUser('noah');

    expect((await call(nobody.token, 'POST', `/v1/kb/${article.id}/feedback`, { isHelpful: true })).status).toBe(403);
    expect((await call(nobody.token, 'GET', `/v1/kb/${article.id}/history`)).status).toBe(403);
  });
});
