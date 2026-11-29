import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';

/**
 * Knowledge base feedback and version history against a real PostgreSQL database,
 * through the real auth and knowledge routes.
 *
 * Runs only when AUDIT_DB_TEST_URL points at a database migrated with
 * `npm run migrate` (it creates and drops its own tenant); skipped otherwise.
 */
const DB_URL = process.env.AUDIT_DB_TEST_URL;
if (DB_URL) process.env.DATABASE_URL = DB_URL;

// Background queues need a real Redis and play no part here.
vi.mock('bullmq', () => {
  class Stub { on() { return this; } add = vi.fn(); getJob = vi.fn(); close = vi.fn(); }
  return { Queue: Stub, Worker: Stub, QueueEvents: Stub, QueueScheduler: Stub, FlowProducer: Stub };
});

describe.skipIf(!DB_URL)('knowledge base feedback and history on PostgreSQL', () => {
  const slug = `kbdb${Date.now().toString(36)}`;
  const schema = `tenant_${slug}`;
  const password = 'Str0ng!Passw0rd#2026';
  const MISSING = '4f1b3b3e-8f52-4c53-9d0e-0d5c3b1f0a11';

  let app: FastifyInstance;
  let pool: typeof import('../../src/config/database.js')['pool'];
  let tenantService: typeof import('../../src/services/tenant.js')['tenantService'];
  const admin = { id: '', token: '' };
  const reader = { id: '', token: '' };

  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;

  const call = async (method: 'GET' | 'POST' | 'PUT', url: string, token: string, payload?: object) => {
    const res = await app.inject({
      method,
      url,
      payload,
      headers: { authorization: `Bearer ${token}` },
    });
    return { status: res.statusCode, body: res.json() };
  };

  const createArticle = async (title: string, status: 'draft' | 'published' | 'archived') => {
    const res = await call('POST', '/v1/kb', admin.token, { title, content: 'First text', status });
    expect(res.status).toBe(201);
    return res.body as { id: string; version: number };
  };

  const vote = (articleId: string, token: string, payload: object) =>
    call('POST', `/v1/kb/${articleId}/feedback`, token, payload);

  const counts = async (articleId: string) =>
    (await q(`SELECT helpful_count, not_helpful_count FROM ${schema}.kb_articles WHERE id = $1`, [articleId]))[0];

  const votes = (articleId: string) =>
    q(
      `SELECT user_id, is_helpful, comment FROM ${schema}.kb_article_feedback
       WHERE article_id = $1 ORDER BY created_at`,
      [articleId]
    );

  beforeAll(async () => {
    pool = (await import('../../src/config/database.js')).pool;
    tenantService = (await import('../../src/services/tenant.js')).tenantService;

    app = Fastify();
    await app.register((await import('@fastify/cookie')).default);
    await app.register((await import('@fastify/jwt')).default, { secret: process.env.JWT_SECRET! });
    await app.register((await import('../../src/plugins/errorHandler.js')).errorHandlerPlugin);
    await app.register((await import('../../src/middleware/validation.js')).validationPlugin);
    await app.register((await import('../../src/routes/auth.js')).default, { prefix: '/v1/auth' });
    await app.register((await import('../../src/routes/knowledge.js')).default, { prefix: '/v1/kb' });
    await app.ready();

    // The first tenant and its admin, then a second user, through the product's own sign-up
    const tenant = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      payload: {
        tenantName: 'KB DB test',
        tenantSlug: slug,
        adminEmail: `admin@${slug}.example.com`,
        adminName: 'Ada Admin',
        adminPassword: password,
      },
    });
    expect(tenant.statusCode, tenant.body).toBe(201);
    admin.token = tenant.json().accessToken;
    admin.id = tenant.json().user.id;

    const email = `reader@${slug}.example.com`;
    const user = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      headers: { 'x-tenant-slug': slug },
      payload: { email, password, name: 'Rae Reader' },
    });
    expect(user.statusCode, user.body).toBe(201);
    reader.id = user.json().user.id;
    // The requester role holds kb:read only
    await q(
      `INSERT INTO ${schema}.user_roles (user_id, role_id)
       SELECT $1, id FROM ${schema}.roles WHERE name = 'requester'`,
      [reader.id]
    );
    const login = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { tenant: slug, email, password },
    });
    expect(login.statusCode, login.body).toBe(200);
    reader.token = login.json().accessToken;
  });

  afterAll(async () => {
    await app?.close();
    if (pool) {
      await tenantService.delete(slug).catch(() => {});
      await pool.end();
    }
  });

  it('reads and lists an article with its author', async () => {
    const article = await createArticle('Readable article', 'published');

    const one = await call('GET', `/v1/kb/${article.id}`, reader.token);
    expect(one.status).toBe(200);
    expect(one.body.author).toMatchObject({ id: admin.id, name: 'Ada Admin', avatar: null });

    const list = await call('GET', '/v1/kb', reader.token);
    expect(list.status).toBe(200);
    const listed = list.body.data.find((a: { id: string }) => a.id === article.id);
    expect(listed.author).toMatchObject({ id: admin.id, avatar: null });
  });

  it('stores the vote and comment for the signed-in user', async () => {
    const article = await createArticle('Vote is stored', 'published');
    const res = await vote(article.id, reader.token, { isHelpful: true, comment: 'Solved it' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      article_id: article.id,
      user_id: reader.id,
      is_helpful: true,
      comment: 'Solved it',
      helpful_count: 1,
      not_helpful_count: 0,
    });
    expect(await votes(article.id)).toEqual([{ user_id: reader.id, is_helpful: true, comment: 'Solved it' }]);
  });

  it('replaces a second vote and keeps the counts equal to the stored votes', async () => {
    const article = await createArticle('Vote is replaced', 'published');
    await vote(article.id, reader.token, { isHelpful: true, comment: 'Good' });
    // Read once so the article is cached before the next votes
    await call('GET', `/v1/kb/${article.id}`, reader.token);
    await vote(article.id, admin.token, { isHelpful: true });
    const second = await vote(article.id, reader.token, { isHelpful: false });

    expect(second.status).toBe(200);
    expect(await counts(article.id)).toEqual({ helpful_count: 1, not_helpful_count: 1 });
    expect(await votes(article.id)).toHaveLength(2);
    expect((await votes(article.id)).find((v) => v.user_id === reader.id)).toEqual({
      user_id: reader.id,
      is_helpful: false,
      comment: null,
    });
    const read = await call('GET', `/v1/kb/${article.id}`, reader.token);
    expect(read.body).toMatchObject({ helpful_count: 1, not_helpful_count: 1 });
  });

  it('keeps the counts right when votes arrive at the same time', async () => {
    const article = await createArticle('Votes at once', 'published');
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        vote(article.id, i % 2 ? admin.token : reader.token, { isHelpful: i % 2 === 1 })
      )
    );

    expect(results.map((r) => r.status)).toEqual(Array(12).fill(200));
    expect(await votes(article.id)).toHaveLength(2);
    expect(await counts(article.id)).toEqual({ helpful_count: 1, not_helpful_count: 1 });
  });

  it('returns 404 for a missing article and 400 for an unpublished one, storing nothing', async () => {
    expect((await vote(MISSING, reader.token, { isHelpful: true })).status).toBe(404);

    for (const status of ['draft', 'archived'] as const) {
      const article = await createArticle(`Unpublished ${status}`, status);
      expect((await vote(article.id, reader.token, { isHelpful: true })).status).toBe(400);
      expect(await votes(article.id)).toEqual([]);
      expect(await counts(article.id)).toEqual({ helpful_count: 0, not_helpful_count: 0 });
    }
  });

  it('records history for create and update, increments the version and lists newest first', async () => {
    const article = await createArticle('History start', 'draft');
    expect(article.version).toBe(1);

    const first = await call('PUT', `/v1/kb/${article.id}`, admin.token, {
      title: 'History renamed',
      status: 'draft', // unchanged: must not be listed as a change
      tags: ['vpn'],
    });
    expect(first.status).toBe(200);
    expect(first.body.version).toBe(2);
    const second = await call('PUT', `/v1/kb/${article.id}`, admin.token, { status: 'published' });
    expect(second.body.version).toBe(3);

    const res = await call('GET', `/v1/kb/${article.id}/history`, reader.token);
    expect(res.status).toBe(200);
    expect(res.body.map((e: { version: number; action: string }) => [e.version, e.action])).toEqual([
      [3, 'updated'],
      [2, 'updated'],
      [1, 'created'],
    ]);
    for (const entry of res.body) {
      expect(entry).toMatchObject({
        article_id: article.id,
        changed_by: admin.id,
        changed_by_name: 'Ada Admin',
      });
    }
    const [published, renamed, created] = res.body;
    expect(published.changes).toEqual({ status: { from: 'draft', to: 'published' } });
    expect(renamed.changes).toEqual({
      title: { from: 'History start', to: 'History renamed' },
      tags: { from: [], to: ['vpn'] },
    });
    expect(created.changes.title).toEqual({ from: null, to: 'History start' });
    expect(created.changes).not.toHaveProperty('summary');
    expect(created.content_snapshot).toContain('First text');
  });

  it('chains concurrent updates into consecutive versions', async () => {
    const article = await createArticle('Concurrent 0', 'draft');
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        call('PUT', `/v1/kb/${article.id}`, admin.token, { title: `Concurrent ${i + 1}` })
      )
    );
    expect(results.map((r) => r.status)).toEqual(Array(8).fill(200));

    const { body } = await call('GET', `/v1/kb/${article.id}/history`, admin.token);
    expect(body.map((e: { version: number }) => e.version)).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1]);
    // Each entry starts from the title the previous version ended with
    for (let i = 0; i < body.length - 1; i++) {
      expect(body[i].changes.title.from).toBe(body[i + 1].changes.title.to);
    }
  });

  it('writes no history for a rejected update and returns 404 for a missing article', async () => {
    const before = await q(`SELECT COUNT(*)::int AS n FROM ${schema}.kb_article_history`);
    expect((await call('PUT', `/v1/kb/${MISSING}`, admin.token, { title: 'Nobody here' })).status).toBe(404);
    expect(await q(`SELECT COUNT(*)::int AS n FROM ${schema}.kb_article_history`)).toEqual(before);
    expect((await call('GET', `/v1/kb/${MISSING}/history`, admin.token)).status).toBe(404);
  });
});
