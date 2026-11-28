import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';

/**
 * Knowledge base feedback and version history against a real PostgreSQL database.
 *
 * Runs only when KB_DB_TEST_URL points at a database migrated with
 * `npm run migrate` (it creates and drops its own tenant); skipped otherwise.
 * Covers what mocked unit tests cannot: the history statements, one vote per
 * user, and the article counts under concurrent writes.
 */
const DB_URL = process.env.KB_DB_TEST_URL;
if (DB_URL) process.env.DATABASE_URL = DB_URL;

const MISSING_ID = '00000000-0000-4000-8000-000000000000';

describe.skipIf(!DB_URL)('knowledge base feedback and history on PostgreSQL', () => {
  const slug = `kbdb${Date.now().toString(36)}`;
  const schema = `tenant_${slug}`;
  let pool: typeof import('../../src/config/database.js')['pool'];
  let tenantService: typeof import('../../src/services/tenant.js')['tenantService'];
  let app: FastifyInstance;
  let adminId: string;
  const readers: string[] = [];

  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;

  const call = (method: 'GET' | 'POST' | 'PUT', url: string, userId: string, payload?: object, roles = ['admin']) =>
    app.inject({
      method,
      url,
      payload,
      headers: {
        authorization: `Bearer ${app.jwt.sign({ userId, tenantId: 't', tenantSlug: slug, email: 'x@kb.test', roles })}`,
      },
    });

  const createArticle = async (title: string, extra: object = {}) => {
    const res = await call('POST', '/v1/kb', adminId, { title, content: 'First text', ...extra });
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as { id: string; version: number };
  };

  const vote = (articleId: string, userId: string, body: object) =>
    call('POST', `/v1/kb/${articleId}/feedback`, userId, body);

  const counts = async (articleId: string) => {
    const [article] = await q(
      `SELECT helpful_count, not_helpful_count, version FROM ${schema}.kb_articles WHERE id = $1`,
      [articleId]
    );
    const [stored] = await q(
      `SELECT COUNT(*) FILTER (WHERE is_helpful)::int AS helpful,
              COUNT(*) FILTER (WHERE NOT is_helpful)::int AS not_helpful
       FROM ${schema}.kb_article_feedback WHERE article_id = $1`,
      [articleId]
    );
    return { article: [article.helpful_count, article.not_helpful_count], stored: [stored.helpful, stored.not_helpful] };
  };

  const history = async (articleId: string) => {
    const res = await call('GET', `/v1/kb/${articleId}/history`, adminId);
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as Array<Record<string, any>>;
  };

  beforeAll(async () => {
    pool = (await import('../../src/config/database.js')).pool;
    tenantService = (await import('../../src/services/tenant.js')).tenantService;
    const { validationPlugin } = await import('../../src/middleware/validation.js');
    const knowledgeRoutes = (await import('../../src/routes/knowledge.js')).default;

    await tenantService.create({
      name: 'KB DB test',
      slug,
      adminEmail: `admin@${slug}.test`,
      adminName: 'Kb Admin',
      adminPassword: 'Str0ng!Passw0rd#2026',
    });
    adminId = (await q(`SELECT id FROM ${schema}.users LIMIT 1`))[0].id;
    for (let i = 0; i < 8; i++) {
      const [user] = await q(
        `INSERT INTO ${schema}.users (email, name, password_hash, status)
         VALUES ($1, $2, 'x', 'active') RETURNING id`,
        [`reader${i}@${slug}.test`, `Reader ${i}`]
      );
      readers.push(user.id);
    }
    await q(
      `INSERT INTO ${schema}.user_roles (user_id, role_id)
       SELECT $1, id FROM ${schema}.roles WHERE name = 'requester'`,
      [readers[0]]
    );

    app = Fastify();
    await app.register(jwt, { secret: 'kb-db-test-secret' });
    await app.register(validationPlugin);
    await app.register(knowledgeRoutes, { prefix: '/v1/kb' });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    if (!pool) return;
    await tenantService.delete(slug).catch(() => undefined);
    await pool.end();
  });

  it('records a created entry with version, user, action and the set fields', async () => {
    const article = await createArticle('Reset a password', { tags: ['auth'] });

    const entries = await history(article.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      article_id: article.id,
      version: 1,
      action: 'created',
      changed_by: adminId,
      changed_by_name: 'Kb Admin',
    });
    expect(entries[0].content_snapshot).toContain('First text');
    expect(entries[0].changes.title).toEqual({ old: null, new: 'Reset a password' });
    expect(entries[0].changes.tags).toEqual({ old: null, new: ['auth'] });
    expect(entries[0].changes).not.toHaveProperty('summary');
    expect(entries[0].changes).not.toHaveProperty('keywords');
  });

  it('increments the version on update, records only changed fields and lists newest first', async () => {
    const article = await createArticle('Set up the VPN');
    expect(await history(article.id)).toHaveLength(1); // fills the cache

    const res = await call('PUT', `/v1/kb/${article.id}`, readers[1], {
      title: 'Set up the VPN',
      content: 'Second text',
      summary: 'Short',
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().version).toBe(2);
    await call('PUT', `/v1/kb/${article.id}`, adminId, { status: 'published' });

    const entries = await history(article.id);
    expect(entries.map((e) => [e.version, e.action])).toEqual([[3, 'updated'], [2, 'updated'], [1, 'created']]);
    expect(entries[0].changes).toEqual({ status: { old: 'draft', new: 'published' } });
    expect(Object.keys(entries[1].changes).sort()).toEqual(['content', 'summary']);
    expect(entries[1].changes.content.old).toContain('First text');
    expect(entries[1].changes.content.new).toContain('Second text');
    expect(entries[1].changed_by).toBe(readers[1]);
    expect(entries[1].changed_by_name).toBe('Reader 1');
    expect(entries[1].content_snapshot).toContain('Second text');
  });

  it('gives concurrent updates distinct versions, each diffed against the one before', async () => {
    const article = await createArticle('Concurrent editing');
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        call('PUT', `/v1/kb/${article.id}`, adminId, { summary: `edit ${i}` })
      )
    );
    expect(results.map((r) => r.statusCode)).toEqual(Array(8).fill(200));

    const entries = await history(article.id);
    expect(entries.map((e) => e.version)).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1]);
    for (let i = 0; i < 7; i++) {
      expect(entries[i].changes.summary.old).toBe(entries[i + 1].changes.summary.new);
    }
    expect((await counts(article.id)).article).toEqual([0, 0]);
  });

  it('writes nothing when the article is missing or the update is empty', async () => {
    const before = (await q(`SELECT COUNT(*)::int AS n FROM ${schema}.kb_article_history`))[0].n;
    expect((await call('PUT', `/v1/kb/${MISSING_ID}`, adminId, { summary: 'x' })).statusCode).toBeGreaterThanOrEqual(400);
    const article = await createArticle('Empty update');
    expect((await call('PUT', `/v1/kb/${article.id}`, adminId, {})).statusCode).toBeGreaterThanOrEqual(400);
    expect((await q(`SELECT COUNT(*)::int AS n FROM ${schema}.kb_article_history`))[0].n).toBe(before + 1);
    expect((await history(article.id))[0].version).toBe(1);
  });

  it('stores a vote for the signed-in requester and replaces it on a second vote', async () => {
    const article = await createArticle('Printer help', { status: 'published' });
    // fills the article cache, which the vote has to invalidate
    const cached = await call('GET', `/v1/kb/${article.id}`, adminId);
    expect(cached.json().helpful_count, cached.body).toBe(0);

    const first = await call(
      'POST', `/v1/kb/${article.id}/feedback`, readers[0],
      { isHelpful: true, comment: 'Worked' }, ['requester']
    );
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toMatchObject({ helpful_count: 1, not_helpful_count: 0 });
    expect((await call('GET', `/v1/kb/${article.id}`, adminId)).json().helpful_count).toBe(1);

    const second = await vote(article.id, readers[0], { isHelpful: false });
    expect(second.statusCode, second.body).toBe(200);
    expect(second.json()).toMatchObject({ helpful_count: 0, not_helpful_count: 1 });

    const rows = await q(
      `SELECT user_id, is_helpful, comment FROM ${schema}.kb_article_feedback WHERE article_id = $1`,
      [article.id]
    );
    expect(rows).toEqual([{ user_id: readers[0], is_helpful: false, comment: null }]);
    expect(await counts(article.id)).toEqual({ article: [0, 1], stored: [0, 1] });
    // a vote is not an edit
    expect(await history(article.id)).toHaveLength(1);
  });

  it('keeps the counts equal to the stored votes under concurrent voting', async () => {
    const article = await createArticle('Busy article', { status: 'published' });
    const results = await Promise.all(
      [...readers, ...readers].map((userId, i) => vote(article.id, userId, { isHelpful: i % 3 === 0 }))
    );
    expect(results.map((r) => r.statusCode)).toEqual(Array(16).fill(200));

    const after = await counts(article.id);
    expect(after.article).toEqual(after.stored);
    expect(after.stored[0] + after.stored[1]).toBe(8);
  });

  it('returns 404 for a missing article and 400 for one that is not published', async () => {
    expect((await vote(MISSING_ID, adminId, { isHelpful: true })).statusCode).toBe(404);
    expect((await call('GET', `/v1/kb/${MISSING_ID}/history`, adminId)).statusCode).toBe(404);

    for (const status of ['draft', 'archived']) {
      const article = await createArticle(`Hidden ${status}`, { status });
      expect((await vote(article.id, adminId, { isHelpful: true })).statusCode).toBe(400);
      expect(await counts(article.id)).toEqual({ article: [0, 0], stored: [0, 0] });
    }
  });

  it('serves the article list and the article with its author on a fresh schema', async () => {
    const article = await createArticle('Readable article', { status: 'published' });

    const one = await call('GET', `/v1/kb/${article.id}`, adminId);
    expect(one.statusCode, one.body).toBe(200);
    expect(one.json().author).toMatchObject({ id: adminId, name: 'Kb Admin', avatar: null });

    const list = await call('GET', '/v1/kb?status=published', adminId);
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json().data.find((a: { id: string }) => a.id === article.id).author.name).toBe('Kb Admin');
  });

  it('requires kb:read for both endpoints', async () => {
    const article = await createArticle('Locked down', { status: 'published' });
    // readers[2] has no role, so no permissions
    const post = await call('POST', `/v1/kb/${article.id}/feedback`, readers[2], { isHelpful: true }, []);
    const get = await call('GET', `/v1/kb/${article.id}/history`, readers[2], undefined, []);
    expect([post.statusCode, get.statusCode]).toEqual([403, 403]);
  });
});
