import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';

/**
 * Knowledge base feedback and version history against a real PostgreSQL database.
 *
 * Runs only when KB_DB_TEST_URL points at a database migrated with `npm run migrate`
 * (it creates and drops its own tenant); skipped otherwise. Requests go through the real
 * routes, authentication, permissions, validation and services.
 */
const DB_URL = process.env.KB_DB_TEST_URL;
if (DB_URL) process.env.DATABASE_URL = DB_URL;

describe.skipIf(!DB_URL)('knowledge base feedback and history on PostgreSQL', () => {
  const slug = `kbdb${Date.now().toString(36)}`;
  const schema = `tenant_${slug}`;
  const MISSING_ID = '99999999-9999-4999-8999-999999999999';
  let app: FastifyInstance;
  let pool: typeof import('../../src/config/database.js')['pool'];
  let tenantService: typeof import('../../src/services/tenant.js')['tenantService'];
  let admin: { id: string; token: string };
  let readers: Array<{ id: string; token: string }>;

  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;

  const call = async (
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    who: { token: string },
    payload?: object
  ) => {
    const res = await app.inject({
      method,
      url,
      payload,
      headers: { authorization: `Bearer ${who.token}` },
    });
    return { status: res.statusCode, body: res.json() };
  };

  const createArticle = async (title: string, status = 'published') => {
    const res = await call('POST', '/v1/kb', admin, { title, content: 'First text', status });
    expect(res.status).toBe(201);
    return res.body.id as string;
  };

  /** The counts on the article next to the counts of the stored votes. */
  const counts = async (articleId: string) => {
    const [article] = await q(
      `SELECT helpful_count, not_helpful_count FROM ${schema}.kb_articles WHERE id = $1`,
      [articleId]
    );
    const [votes] = await q(
      `SELECT COUNT(*) FILTER (WHERE is_helpful)::int AS helpful_count,
              COUNT(*) FILTER (WHERE NOT is_helpful)::int AS not_helpful_count
         FROM ${schema}.kb_article_feedback WHERE article_id = $1`,
      [articleId]
    );
    expect(article).toEqual(votes);
    return [article.helpful_count, article.not_helpful_count];
  };

  beforeAll(async () => {
    pool = (await import('../../src/config/database.js')).pool;
    tenantService = (await import('../../src/services/tenant.js')).tenantService;
    const { userService } = await import('../../src/services/users.js');

    await tenantService.create({
      name: 'KB DB test',
      slug,
      adminEmail: `admin@${slug}.test`,
      adminName: 'Ada Admin',
      adminPassword: 'Str0ng!Passw0rd#2026',
    });

    app = Fastify();
    await app.register((await import('../../src/plugins/errorHandler.js')).default);
    await app.register(jwt, { secret: 'kb-db-test-secret' });
    await app.register((await import('../../src/middleware/validation.js')).validationPlugin);
    await app.register((await import('../../src/routes/knowledge.js')).default, { prefix: '/v1/kb' });
    await app.ready();

    const sign = (userId: string, roles: string[]) => ({
      id: userId,
      token: app.jwt.sign({ userId, tenantSlug: slug, roles } as never),
    });
    const [adminRow] = await q(`SELECT id FROM ${schema}.users LIMIT 1`);
    admin = sign(adminRow.id, ['admin']);

    // Users with the default requester role, whose only KB permission is kb:read
    readers = [];
    for (let i = 0; i < 6; i++) {
      const user = await userService.create(
        slug,
        { email: `reader${i}@${slug}.test`, name: `Reader ${i}` },
        admin.id
      );
      readers.push(sign(user.id, ['requester']));
    }
  });

  afterAll(async () => {
    await app?.close();
    if (!pool) return;
    await tenantService.delete(slug).catch(() => undefined);
    await pool.end();
  });

  it('stores the vote and comment for the signed-in user', async () => {
    const id = await createArticle('Vote storage article');

    const res = await call('POST', `/v1/kb/${id}/feedback`, readers[0], {
      isHelpful: true,
      comment: 'Solved my problem',
    });

    expect(res.status).toBe(200);
    const stored = await q(`SELECT user_id, is_helpful, comment FROM ${schema}.kb_article_feedback WHERE article_id = $1`, [id]);
    expect(stored).toEqual([{ user_id: readers[0].id, is_helpful: true, comment: 'Solved my problem' }]);
    expect(await counts(id)).toEqual([1, 0]);
  });

  it('replaces a second vote from the same user and keeps the counts equal to the votes', async () => {
    const id = await createArticle('Vote replacement article');
    await call('POST', `/v1/kb/${id}/feedback`, readers[0], { isHelpful: true, comment: 'Good' });
    await call('POST', `/v1/kb/${id}/feedback`, readers[1], { isHelpful: true });
    // read once so the article is cached before the vote changes
    await call('GET', `/v1/kb/${id}`, readers[0]);

    const res = await call('POST', `/v1/kb/${id}/feedback`, readers[0], { isHelpful: false });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ is_helpful: false, comment: null, helpful_count: 1, not_helpful_count: 1 });
    expect(await counts(id)).toEqual([1, 1]);
    const article = await call('GET', `/v1/kb/${id}`, readers[0]);
    expect(article.status).toBe(200);
    expect(article.body).toMatchObject({ helpful_count: 1, not_helpful_count: 1 });
    const list = await call('GET', '/v1/kb', readers[0]);
    expect(list.status).toBe(200);
    expect(list.body.data.find((a: { id: string }) => a.id === id)).toMatchObject({
      helpful_count: 1,
      not_helpful_count: 1,
      author: { id: admin.id },
    });
  });

  it('keeps the counts right when votes arrive at the same time', async () => {
    const id = await createArticle('Concurrent votes article');

    const results = await Promise.all(
      [...readers, ...readers].map((reader, i) =>
        call('POST', `/v1/kb/${id}/feedback`, reader, { isHelpful: i % 6 < 4 })
      )
    );

    expect(results.map((r) => r.status)).toEqual(Array(12).fill(200));
    expect(await counts(id)).toEqual([4, 2]);
  });

  it('returns 404 for a missing article and 400 for an unpublished one', async () => {
    const draft = await createArticle('Unpublished draft article', 'draft');

    expect((await call('POST', `/v1/kb/${MISSING_ID}/feedback`, readers[0], { isHelpful: true })).status).toBe(404);
    expect((await call('POST', `/v1/kb/${draft}/feedback`, readers[0], { isHelpful: true })).status).toBe(400);
    expect(await counts(draft)).toEqual([0, 0]);
  });

  it('records create and update history with version, user, action and changed fields', async () => {
    const id = await createArticle('History article', 'draft');
    const first = await call('GET', `/v1/kb/${id}/history`, readers[0]);
    expect(first.status).toBe(200);
    expect(first.body).toHaveLength(1);
    expect(first.body[0]).toMatchObject({
      article_id: id,
      version: 1,
      action: 'created',
      changed_by: admin.id,
      changed_by_name: 'Ada Admin',
    });
    // content is stored as sanitized HTML, and the snapshot holds what was stored
    const firstContent = first.body[0].content_snapshot;
    expect(firstContent).toContain('First text');
    expect(first.body[0].changes.title).toEqual({ old: null, new: 'History article' });
    expect(Object.keys(first.body[0].changes).sort()).toEqual(['content', 'status', 'title', 'type', 'visibility']);

    // title is unchanged, so only content, status and tags are changes
    const updated = await call('PUT', `/v1/kb/${id}`, admin, {
      title: 'History article',
      content: 'Second text',
      status: 'published',
      tags: ['vpn'],
    });
    expect(updated.status).toBe(200);
    expect(updated.body.version).toBe(2);

    const history = await call('GET', `/v1/kb/${id}/history`, readers[0]);
    expect(history.body.map((e: { version: number }) => e.version)).toEqual([2, 1]);
    expect(history.body[0]).toMatchObject({ action: 'updated', changed_by: admin.id });
    const secondContent = history.body[0].content_snapshot;
    expect(secondContent).toBe(updated.body.content);
    expect(secondContent).toContain('Second text');
    expect(history.body[0].changes).toEqual({
      content: { old: firstContent, new: secondContent },
      status: { old: 'draft', new: 'published' },
      tags: { old: [], new: ['vpn'] },
    });
  });

  it('gives concurrent updates consecutive versions, each compared with the one it replaced', async () => {
    const id = await createArticle('Concurrent edits article');
    const titles = Array.from({ length: 8 }, (_, i) => `Concurrent title ${i}`);

    const results = await Promise.all(titles.map((title) => call('PUT', `/v1/kb/${id}`, admin, { title })));

    expect(results.map((r) => r.status)).toEqual(Array(8).fill(200));
    const { body } = await call('GET', `/v1/kb/${id}/history`, admin);
    expect(body.map((e: { version: number }) => e.version)).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1]);
    for (let i = 0; i < 8; i++) {
      expect(body[i].changes.title.old).toBe(body[i + 1].changes.title.new);
    }
    const times = body.map((e: { created_at: string }) => Date.parse(e.created_at));
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });

  it('writes no history for a rejected update, and 404s history of a missing article', async () => {
    const before = await q(`SELECT COUNT(*)::int AS n FROM ${schema}.kb_article_history`);

    expect((await call('PUT', `/v1/kb/${MISSING_ID}`, admin, { title: 'Nothing here' })).status).toBe(404);
    expect((await call('GET', `/v1/kb/${MISSING_ID}/history`, admin)).status).toBe(404);
    expect(await q(`SELECT COUNT(*)::int AS n FROM ${schema}.kb_article_history`)).toEqual(before);
  });

  it('does not let a requester edit articles', async () => {
    const id = await createArticle('Permission check article');

    expect((await call('PUT', `/v1/kb/${id}`, readers[0], { title: 'Not allowed' })).status).toBe(403);
  });
});
