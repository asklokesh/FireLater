import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';

/**
 * KB feedback and version history against a real PostgreSQL database.
 *
 * Runs only when KB_DB_TEST_URL points at a database migrated with
 * `npm run migrate` (it creates and drops its own tenant); skipped otherwise.
 * Requests go through the real routes, validation and services; only
 * authentication is replaced (the user id comes from a test header).
 */
const DB_URL = process.env.KB_DB_TEST_URL;
if (DB_URL) process.env.DATABASE_URL = DB_URL;

vi.mock('../../src/middleware/auth.js', () => ({
  requirePermission: () => async (request: { headers: Record<string, unknown>; user?: unknown }) => {
    request.user = { userId: request.headers['x-test-user'], tenantSlug: request.headers['x-test-tenant'], roles: [] };
  },
}));

describe.skipIf(!DB_URL)('knowledge base feedback and history on PostgreSQL', () => {
  const slug = `kbdb${Date.now().toString(36)}`;
  const schema = `tenant_${slug}`;
  let app: FastifyInstance;
  let pool: typeof import('../../src/config/database.js')['pool'];
  let tenantService: typeof import('../../src/services/tenant.js')['tenantService'];
  let author: string;
  let reader: string;

  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, user = author) =>
    app.inject({ method, url, payload, headers: { 'x-test-user': user, 'x-test-tenant': slug } });

  const createArticle = async (title: string, extra: object = {}) => {
    const res = await call('POST', '/v1/kb', { title, content: 'First text', ...extra });
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string; version: number };
  };
  const history = async (id: string) => {
    const res = await call('GET', `/v1/kb/${id}/history`);
    expect(res.statusCode).toBe(200);
    return res.json() as Array<Record<string, any>>;
  };
  const counts = async (id: string) =>
    (await q(`SELECT helpful_count, not_helpful_count FROM ${schema}.kb_articles WHERE id = $1`, [id]))[0];
  const votes = (id: string) =>
    q(`SELECT user_id, is_helpful, comment FROM ${schema}.kb_article_feedback WHERE article_id = $1`, [id]);

  beforeAll(async () => {
    pool = (await import('../../src/config/database.js')).pool;
    tenantService = (await import('../../src/services/tenant.js')).tenantService;
    const { validationPlugin } = await import('../../src/middleware/validation.js');
    const { errorHandlerPlugin } = await import('../../src/plugins/errorHandler.js');
    const knowledgeRoutes = (await import('../../src/routes/knowledge.js')).default;

    await tenantService.create({
      name: 'KB DB test',
      slug,
      adminEmail: `admin@${slug}.test`,
      adminName: 'Ada Author',
      adminPassword: 'Str0ng!Passw0rd#2026',
    });
    author = (await q(`SELECT id FROM ${schema}.users LIMIT 1`))[0].id;
    reader = (
      await q(
        `INSERT INTO ${schema}.users (email, name, password_hash, status) VALUES ($1, 'Rae Reader', 'x', 'active') RETURNING id`,
        [`reader@${slug}.test`]
      )
    )[0].id;

    app = Fastify();
    await app.register(errorHandlerPlugin);
    await app.register(validationPlugin);
    await app.register(knowledgeRoutes, { prefix: '/v1/kb' });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await tenantService?.delete(slug).catch(() => undefined);
    await pool?.end();
  });

  it('create and update write history, newest first, and update increments version', async () => {
    const article = await createArticle('History article', { tags: ['vpn'] });
    expect(article.version).toBe(1);
    // read once so the cached history has to be invalidated by the update
    expect(await history(article.id)).toHaveLength(1);

    const res = await call(
      'PUT',
      `/v1/kb/${article.id}`,
      { title: 'History article', content: 'Second text', tags: ['vpn', 'remote'] },
      reader
    );
    expect(res.statusCode).toBe(200);
    expect(res.json().version).toBe(2);

    const [updated, created] = await history(article.id);
    expect(created).toMatchObject({ version: 1, action: 'created', changed_by: author, changed_by_name: 'Ada Author' });
    expect(created.changes.title).toEqual({ old: null, new: 'History article' });
    expect(created.changes).not.toHaveProperty('summary');
    expect(created.content_snapshot).toContain('First text');
    expect(updated).toMatchObject({ version: 2, action: 'updated', changed_by: reader, changed_by_name: 'Rae Reader' });
    // the title was sent unchanged, so it is not a changed field
    expect(Object.keys(updated.changes).sort()).toEqual(['content', 'tags']);
    expect(updated.changes.tags).toEqual({ old: ['vpn'], new: ['vpn', 'remote'] });
    expect(updated.changes.content.old).toContain('First text');
    expect(updated.content_snapshot).toContain('Second text');
  });

  it('concurrent edits each get their own version and record the value they replaced', async () => {
    const article = await createArticle('Concurrent edits');

    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => call('PUT', `/v1/kb/${article.id}`, { summary: `edit ${i}` }))
    );
    expect(results.map((r) => r.statusCode)).toEqual(Array(10).fill(200));

    const entries = (await history(article.id)).reverse();
    expect(entries.map((e) => e.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    for (let i = 2; i < entries.length; i++) {
      expect(entries[i].changes.summary.old).toBe(entries[i - 1].changes.summary.new);
    }
  });

  it('a failed history insert rolls the article change back', async () => {
    const article = await createArticle('Atomic update');
    const noSuchUser = 'not-a-uuid';

    const res = await call('PUT', `/v1/kb/${article.id}`, { summary: 'must not stick' }, noSuchUser);

    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    const [row] = await q(`SELECT summary, version FROM ${schema}.kb_articles WHERE id = $1`, [article.id]);
    expect(row).toEqual({ summary: null, version: 1 });
  });

  it('one vote per user: a second vote replaces the first and the counts follow', async () => {
    const article = await createArticle('Voted article', { status: 'published' });
    const url = `/v1/kb/${article.id}/feedback`;

    expect((await call('POST', url, { isHelpful: true, comment: 'Great' })).statusCode).toBe(200);
    expect((await call('POST', url, { isHelpful: true }, reader)).statusCode).toBe(200);
    expect(await counts(article.id)).toEqual({ helpful_count: 2, not_helpful_count: 0 });

    const second = await call('POST', url, { isHelpful: false, comment: 'Changed my mind' });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ helpful_count: 1, not_helpful_count: 1 });
    expect(await counts(article.id)).toEqual({ helpful_count: 1, not_helpful_count: 1 });
    const stored = await votes(article.id);
    expect(stored).toHaveLength(2);
    expect(stored.find((v) => v.user_id === author)).toEqual({
      user_id: author, is_helpful: false, comment: 'Changed my mind',
    });
  });

  it('counts equal the stored votes when many users vote at once', async () => {
    const article = await createArticle('Busy article', { status: 'published' });
    const users = (
      await q(
        `INSERT INTO ${schema}.users (email, name, password_hash, status)
         SELECT 'voter' || g || '@${slug}.test', 'Voter ' || g, 'x', 'active' FROM generate_series(1, 12) g
         RETURNING id`
      )
    ).map((r) => r.id as string);

    const results = await Promise.all(
      [...users, ...users].map((user) =>
        call('POST', `/v1/kb/${article.id}/feedback`, { isHelpful: users.indexOf(user) < 7 }, user)
      )
    );

    expect(results.every((r) => r.statusCode === 200)).toBe(true);
    expect(await votes(article.id)).toHaveLength(12);
    expect(await counts(article.id)).toEqual({ helpful_count: 7, not_helpful_count: 5 });
  });

  it('the article list and the article page can be read, with the author', async () => {
    await q(`UPDATE ${schema}.users SET avatar_url = 'https://img.test/ada.png' WHERE id = $1`, [author]);
    const article = await createArticle('Readable article', { status: 'published' });
    const expectedAuthor = { id: author, name: 'Ada Author', avatar: 'https://img.test/ada.png' };

    const list = await call('GET', '/v1/kb?page=1&limit=20');
    expect(list.statusCode).toBe(200);
    expect(list.json().data.find((a: { id: string }) => a.id === article.id).author).toMatchObject(expectedAuthor);

    const single = await call('GET', `/v1/kb/${article.id}`);
    expect(single.statusCode).toBe(200);
    expect(single.json()).toMatchObject({ status: 'published', author: expectedAuthor });
  });

  it('rejects unpublished articles with 400 and missing ones with 404', async () => {
    const draft = await createArticle('Draft article');
    const missing = '00000000-0000-4000-8000-000000000000';

    expect((await call('POST', `/v1/kb/${draft.id}/feedback`, { isHelpful: true })).statusCode).toBe(400);
    expect(await votes(draft.id)).toEqual([]);
    expect(await counts(draft.id)).toEqual({ helpful_count: 0, not_helpful_count: 0 });
    expect((await call('POST', `/v1/kb/${missing}/feedback`, { isHelpful: true })).statusCode).toBe(404);
    expect((await call('GET', `/v1/kb/${missing}/history`)).statusCode).toBe(404);
  });
});
