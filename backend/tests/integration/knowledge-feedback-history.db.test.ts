import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';

/**
 * Knowledge base feedback and version history against a real PostgreSQL database.
 *
 * Runs only when KB_DB_TEST_URL points at a database migrated with
 * `npm run migrate` (it creates and drops its own tenant); skipped otherwise.
 * Requests go through the real routes, permission checks and services.
 */
const DB_URL = process.env.KB_DB_TEST_URL;
if (DB_URL) process.env.DATABASE_URL = DB_URL;

type Services = {
  pool: typeof import('../../src/config/database.js')['pool'];
  tenantService: typeof import('../../src/services/tenant.js')['tenantService'];
  knowledgeService: typeof import('../../src/services/knowledge.js')['knowledgeService'];
};

type HistoryEntry = {
  article_id: string;
  version: number;
  changed_by: string;
  changed_by_name: string;
  action: string;
  content_snapshot: string;
  changes: Record<string, { old: unknown; new: unknown }>;
};

describe.skipIf(!DB_URL)('knowledge base feedback and history on PostgreSQL', () => {
  const slug = `kbdb${Date.now().toString(36)}`;
  const schema = `tenant_${slug}`;
  const missing = '00000000-0000-4000-8000-000000000000';
  let s: Services;
  let app: FastifyInstance;
  let adminId: string;
  let readerIds: string[];
  let admin: { authorization: string };
  let readers: { authorization: string }[];

  const q = async (sql: string, params: unknown[] = []) => (await s.pool.query(sql, params)).rows;

  beforeAll(async () => {
    s = {
      pool: (await import('../../src/config/database.js')).pool,
      tenantService: (await import('../../src/services/tenant.js')).tenantService,
      knowledgeService: (await import('../../src/services/knowledge.js')).knowledgeService,
    };
    await s.tenantService.create({
      name: 'KB DB test',
      slug,
      adminEmail: `admin@${slug}.test`,
      adminName: 'Ada Admin',
      adminPassword: 'Str0ng!Passw0rd#2026',
    });
    adminId = (await q(`SELECT id FROM ${schema}.users LIMIT 1`))[0].id;

    // Users holding only the requester role: kb:read and nothing else in the KB
    readerIds = [];
    for (let i = 0; i < 8; i++) {
      const [user] = await q(
        `INSERT INTO ${schema}.users (email, name, status) VALUES ($1, $2, 'active') RETURNING id`,
        [`reader${i}@${slug}.test`, `Reader ${i}`]
      );
      await q(
        `INSERT INTO ${schema}.user_roles (user_id, role_id)
         SELECT $1, id FROM ${schema}.roles WHERE name = 'requester'`,
        [user.id]
      );
      readerIds.push(user.id);
    }

    const { createTestApp, generateTestToken, createAuthHeader } = await import('../helpers.js');
    const { validationPlugin } = await import('../../src/middleware/validation.js');
    const knowledgeRoutes = (await import('../../src/routes/knowledge.js')).default;
    app = await createTestApp();
    await app.register(validationPlugin);
    await app.register(knowledgeRoutes, { prefix: '/v1/kb' });
    await app.ready();

    const header = (userId: string, role: string) =>
      createAuthHeader(
        generateTestToken(app, { userId, email: 'x@example.test', tenantSlug: slug, roles: [role] })
      );
    admin = header(adminId, 'admin');
    readers = readerIds.map((id) => header(id, 'requester'));
  });

  afterAll(async () => {
    await app?.close();
    if (!s) return;
    await s.tenantService.delete(slug).catch(() => undefined);
    await s.pool.end();
  });

  const create = async (title: string, extra: Record<string, unknown> = {}) => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/kb',
      headers: admin,
      payload: { title, content: 'First draft', ...extra },
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as { id: string; version: number };
  };
  const update = (id: string, payload: Record<string, unknown>) =>
    app.inject({ method: 'PUT', url: `/v1/kb/${id}`, headers: admin, payload });
  const read = async (id: string) => {
    const res = await app.inject({ method: 'GET', url: `/v1/kb/${id}`, headers: admin });
    expect(res.statusCode, res.body).toBe(200);
    return res.json();
  };
  const history = async (id: string, headers = readers[0]) => {
    const res = await app.inject({ method: 'GET', url: `/v1/kb/${id}/history`, headers });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as HistoryEntry[];
  };
  const vote = (id: string, headers: { authorization: string }, payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: `/v1/kb/${id}/feedback`, headers, payload });
  const stored = async (id: string) =>
    (
      await q(
        `SELECT a.helpful_count, a.not_helpful_count,
           (SELECT COUNT(*)::int FROM ${schema}.kb_article_feedback f WHERE f.article_id = a.id AND f.is_helpful) AS yes,
           (SELECT COUNT(*)::int FROM ${schema}.kb_article_feedback f WHERE f.article_id = a.id AND NOT f.is_helpful) AS no
         FROM ${schema}.kb_articles a WHERE a.id = $1`,
        [id]
      )
    )[0] as { helpful_count: number; not_helpful_count: number; yes: number; no: number };

  it('reads and lists an article together with its author', async () => {
    const article = await create('Readable article');

    expect((await read(article.id)).author).toMatchObject({ id: adminId, name: 'Ada Admin', avatar: null });
    const list = await app.inject({ method: 'GET', url: '/v1/kb', headers: admin });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json().data[0].author).toMatchObject({ id: adminId, avatar: null });
  });

  it('writes a history entry for a new article', async () => {
    const article = await create('Created article', { tags: ['vpn'] });

    const entries = await history(article.id);

    expect(article.version).toBe(1);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      article_id: article.id,
      version: 1,
      action: 'created',
      changed_by: adminId,
      changed_by_name: 'Ada Admin',
      content_snapshot: '<p>First draft</p>\n',
    });
    expect(entries[0].changes).toEqual({
      title: { old: null, new: 'Created article' },
      content: { old: null, new: '<p>First draft</p>\n' },
      type: { old: null, new: 'how_to' },
      status: { old: null, new: 'draft' },
      visibility: { old: null, new: 'internal' },
      tags: { old: null, new: ['vpn'] },
    });
  });

  it('increments the version on update and records only what changed, newest first', async () => {
    const article = await create('Updated article', { tags: ['a'] });
    // The history is cached; the update must invalidate it
    expect(await history(article.id)).toHaveLength(1);

    const res = await update(article.id, {
      title: 'Updated article',
      content: 'Second draft',
      tags: ['a', 'b'],
      status: 'published',
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().version).toBe(2);
    expect((await update(article.id, { summary: 'Short' })).json().version).toBe(3);

    const entries = await history(article.id);
    expect(entries.map((e) => [e.version, e.action])).toEqual([
      [3, 'updated'],
      [2, 'updated'],
      [1, 'created'],
    ]);
    expect(entries[0].changes).toEqual({ summary: { old: null, new: 'Short' } });
    expect(entries[1]).toMatchObject({ changed_by: adminId, content_snapshot: '<p>Second draft</p>\n' });
    expect(entries[1].changes).toEqual({
      content: { old: '<p>First draft</p>\n', new: '<p>Second draft</p>\n' },
      status: { old: 'draft', new: 'published' },
      tags: { old: ['a'], new: ['a', 'b'] },
    });
    expect((await read(article.id)).version).toBe(3);
  });

  it('records an update that changes no value with an empty change set', async () => {
    const article = await create('Unchanged article');

    expect((await update(article.id, { title: 'Unchanged article' })).json().version).toBe(2);

    expect((await history(article.id))[0].changes).toEqual({});
  });

  it('keeps each history to its own article', async () => {
    const first = await create('Own history one');
    const second = await create('Own history two');
    await update(first.id, { summary: 'only the first' });

    expect((await history(second.id)).map((e) => e.article_id)).toEqual([second.id]);
  });

  it('gives concurrent updates consecutive versions with a consistent chain of changes', async () => {
    const article = await create('Concurrent edits');

    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => update(article.id, { summary: `edit ${i}` }))
    );

    expect(results.map((r) => r.statusCode)).toEqual(Array(10).fill(200));
    const entries = (await history(article.id)).reverse();
    expect(entries.map((e) => e.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    for (let i = 2; i < entries.length; i++) {
      expect(entries[i].changes.summary.old).toBe(entries[i - 1].changes.summary.new);
    }
  });

  it('does not change the article when the history entry cannot be written', async () => {
    const article = await create('Atomic edit');

    await expect(
      s.knowledgeService.updateArticle(slug, article.id, { title: 'Half saved' }, 'not-a-uuid')
    ).rejects.toThrow();

    const [row] = await q(`SELECT title, version FROM ${schema}.kb_articles WHERE id = $1`, [article.id]);
    expect(row).toEqual({ title: 'Atomic edit', version: 1 });
  });

  it('writes no history for an update of a missing article', async () => {
    expect((await update(missing, { summary: 'x' })).statusCode).toBe(404);

    expect(await q(`SELECT 1 FROM ${schema}.kb_article_history WHERE article_id = $1`, [missing])).toEqual([]);
  });

  it('stores one vote per user, replaces it, and keeps the counters equal to the votes', async () => {
    const article = await create('Voted article', { status: 'published' });
    // The article is cached; voting must invalidate it
    expect((await read(article.id)).helpful_count).toBe(0);

    const first = await vote(article.id, readers[0], { isHelpful: true, comment: 'Great' });
    expect(first.statusCode, first.body).toBe(200);
    expect(await stored(article.id)).toEqual({ helpful_count: 1, not_helpful_count: 0, yes: 1, no: 0 });
    expect((await read(article.id)).helpful_count).toBe(1);

    const second = await vote(article.id, readers[0], { isHelpful: false });
    expect(second.statusCode, second.body).toBe(200);
    expect(second.json()).toMatchObject({ helpful_count: 0, not_helpful_count: 1 });
    expect(await stored(article.id)).toEqual({ helpful_count: 0, not_helpful_count: 1, yes: 0, no: 1 });
    expect(
      await q(`SELECT user_id, is_helpful, comment FROM ${schema}.kb_article_feedback WHERE article_id = $1`, [article.id])
    ).toEqual([{ user_id: readerIds[0], is_helpful: false, comment: null }]);

    await vote(article.id, readers[1], { isHelpful: true });
    expect(await stored(article.id)).toEqual({ helpful_count: 1, not_helpful_count: 1, yes: 1, no: 1 });
    // Voting is not an edit
    expect(await history(article.id)).toHaveLength(1);
    expect((await read(article.id)).version).toBe(1);
  });

  it('keeps the counters equal to the votes under concurrent voting', async () => {
    const article = await create('Busy article', { status: 'published' });

    const results = await Promise.all(
      readers.flatMap((reader, i) => [
        vote(article.id, reader, { isHelpful: i % 2 === 0 }),
        vote(article.id, reader, { isHelpful: i % 2 === 0 }),
      ])
    );

    expect(results.map((r) => r.statusCode)).toEqual(Array(16).fill(200));
    expect(await stored(article.id)).toEqual({ helpful_count: 4, not_helpful_count: 4, yes: 4, no: 4 });
  });

  it('answers 404 for missing articles and 400 for unpublished ones, storing nothing', async () => {
    const draft = await create('Still a draft');

    expect((await vote(missing, readers[0], { isHelpful: true })).statusCode).toBe(404);
    expect((await vote('nope', readers[0], { isHelpful: true })).statusCode).toBe(404);
    expect((await vote(draft.id, readers[0], { isHelpful: true })).statusCode).toBe(400);
    await update(draft.id, { status: 'archived' });
    expect((await vote(draft.id, readers[0], { isHelpful: true })).statusCode).toBe(400);

    expect(await stored(draft.id)).toEqual({ helpful_count: 0, not_helpful_count: 0, yes: 0, no: 0 });
    expect(
      (await app.inject({ method: 'GET', url: `/v1/kb/${missing}/history`, headers: readers[0] })).statusCode
    ).toBe(404);
  });

  it('does not let a user with only kb:read edit an article', async () => {
    const article = await create('Read only');

    const res = await app.inject({
      method: 'PUT',
      url: `/v1/kb/${article.id}`,
      headers: readers[0],
      payload: { title: 'Not allowed' },
    });

    expect(res.statusCode).toBe(403);
  });
});
