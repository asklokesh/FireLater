import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';

/**
 * Knowledge base feedback and version history against a real PostgreSQL database.
 *
 * Runs only when KB_DB_TEST_URL points at a database migrated with
 * `npm run migrate` (it creates and drops its own tenant); skipped otherwise.
 */
const DB_URL = process.env.KB_DB_TEST_URL;
if (DB_URL) process.env.DATABASE_URL = DB_URL;

describe.skipIf(!DB_URL)('knowledge base feedback and history on PostgreSQL', () => {
  const slug = `kbdb${Date.now().toString(36)}`;
  const schema = `tenant_${slug}`;
  const missing = '99999999-9999-4999-8999-999999999999';
  let app: FastifyInstance;
  let pool: typeof import('../../src/config/database.js')['pool'];
  let tenantService: typeof import('../../src/services/tenant.js')['tenantService'];
  let admin: string;
  let reader: string;
  let outsider: string;
  let articleCount = 0;

  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;

  const call = (method: 'GET' | 'POST' | 'PUT', url: string, userId = admin, payload?: object) =>
    app.inject({
      method,
      url,
      payload,
      headers: {
        authorization: `Bearer ${app.jwt.sign({ userId, tenantSlug: slug, roles: userId === admin ? ['admin'] : [] })}`,
      },
    });

  const createArticle = async (status = 'published') => {
    articleCount += 1;
    const res = await call('POST', '/v1/kb', admin, {
      title: `Article number ${articleCount}`, content: 'First text', status, tags: ['vpn'],
    });
    expect(res.statusCode).toBe(201);
    return res.json().id as string;
  };

  const vote = (articleId: string, userId: string, isHelpful: boolean, comment?: string) =>
    call('POST', `/v1/kb/${articleId}/feedback`, userId, { isHelpful, comment });

  /** The counts on the article next to the counts of the stored votes */
  const counts = async (articleId: string) =>
    (
      await q(
        `SELECT a.helpful_count AS helpful, a.not_helpful_count AS not_helpful,
           (SELECT COUNT(*)::int FROM ${schema}.kb_article_feedback f WHERE f.article_id = a.id AND f.is_helpful) AS stored_helpful,
           (SELECT COUNT(*)::int FROM ${schema}.kb_article_feedback f WHERE f.article_id = a.id AND NOT f.is_helpful) AS stored_not_helpful
         FROM ${schema}.kb_articles a WHERE a.id = $1`,
        [articleId]
      )
    )[0];

  /** Content is stored as the sanitized HTML of the submitted markdown */
  const html = (text: string) => `<p>${text}</p>\n`;

  const createUser = async (name: string, role?: string) => {
    const [user] = await q(
      `INSERT INTO ${schema}.users (email, name, password_hash, status) VALUES ($1, $2, 'x', 'active') RETURNING id`,
      [`${name}@${slug}.test`, name]
    );
    if (role) {
      await q(
        `INSERT INTO ${schema}.user_roles (user_id, role_id) SELECT $1, id FROM ${schema}.roles WHERE name = $2`,
        [user.id, role]
      );
    }
    return user.id as string;
  };

  beforeAll(async () => {
    pool = (await import('../../src/config/database.js')).pool;
    tenantService = (await import('../../src/services/tenant.js')).tenantService;
    await tenantService.create({
      name: 'KB DB test',
      slug,
      adminEmail: `admin@${slug}.test`,
      adminName: 'Ada Admin',
      adminPassword: 'Str0ng!Passw0rd#2026',
    });
    admin = (await q(`SELECT id FROM ${schema}.users LIMIT 1`))[0].id;
    reader = await createUser('reader', 'requester');
    outsider = await createUser('outsider');

    app = Fastify({ logger: false });
    await app.register(jwt, { secret: 'test-jwt-secret-for-testing-only-at-least-32-chars' });
    await app.register((await import('../../src/plugins/errorHandler.js')).default);
    await app.register((await import('../../src/middleware/validation.js')).validationPlugin);
    await app.register((await import('../../src/routes/knowledge.js')).default, { prefix: '/v1/kb' });
    await app.ready();
  }, 60000);

  afterAll(async () => {
    await app?.close();
    if (tenantService) await tenantService.delete(slug);
    await pool?.end();
  });

  it('lists and reads an article with its author', async () => {
    const id = await createArticle();

    const read = await call('GET', `/v1/kb/${id}`, reader);
    const list = await call('GET', '/v1/kb', reader);

    expect(read.statusCode).toBe(200);
    expect(read.json().author).toMatchObject({ name: 'Ada Admin', avatar: null });
    expect(list.statusCode).toBe(200);
    expect(list.json().data[0].author).toMatchObject({ name: 'Ada Admin', avatar: null });
  });

  it('stores the vote and comment of the signed-in user', async () => {
    const id = await createArticle();

    const res = await vote(id, reader, true, 'Solved it');

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ helpful_count: 1, not_helpful_count: 0 });
    expect(await q(`SELECT user_id, is_helpful, comment FROM ${schema}.kb_article_feedback WHERE article_id = $1`, [id]))
      .toEqual([{ user_id: reader, is_helpful: true, comment: 'Solved it' }]);
  });

  it('replaces a second vote and keeps the counts equal to the stored votes', async () => {
    const id = await createArticle();
    await vote(id, reader, true, 'first');
    await vote(id, admin, true);

    const res = await vote(id, reader, false, 'second');

    expect(res.statusCode).toBe(200);
    expect(await counts(id)).toEqual({ helpful: 1, not_helpful: 1, stored_helpful: 1, stored_not_helpful: 1 });
    expect(await q(`SELECT is_helpful, comment FROM ${schema}.kb_article_feedback WHERE article_id = $1 AND user_id = $2`, [id, reader]))
      .toEqual([{ is_helpful: false, comment: 'second' }]);
    // the article read after voting shows the new counts, not a cached copy
    expect((await call('GET', `/v1/kb/${id}`)).json()).toMatchObject({ helpful_count: 1, not_helpful_count: 1 });
  });

  it('keeps the counts right when two users vote at the same time', async () => {
    const id = await createArticle();
    // Hold the article row so that both votes are in flight together before either can finish
    const blocker = await pool.connect();
    await blocker.query('BEGIN');
    await blocker.query(`SELECT id FROM ${schema}.kb_articles WHERE id = $1 FOR UPDATE`, [id]);

    const pending = Promise.all([vote(id, reader, true), vote(id, admin, false)]);
    try {
      await vi.waitFor(async () => {
        const [{ waiting }] = await q(
          `SELECT COUNT(*)::int AS waiting FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'`
        );
        expect(waiting).toBe(2);
      }, { timeout: 5000 });
    } finally {
      await blocker.query('COMMIT');
      blocker.release();
    }

    expect((await pending).map((r) => r.statusCode)).toEqual([200, 200]);
    expect(await counts(id)).toEqual({ helpful: 1, not_helpful: 1, stored_helpful: 1, stored_not_helpful: 1 });
  });

  it('answers 404 for a missing article and 400 for an unpublished one', async () => {
    expect((await vote(missing, reader, true)).statusCode).toBe(404);
    expect((await vote('not-a-uuid', reader, true)).statusCode).toBe(404);
    for (const status of ['draft', 'archived']) {
      const id = await createArticle(status);
      expect((await vote(id, reader, true)).statusCode).toBe(400);
      expect(await counts(id)).toEqual({ helpful: 0, not_helpful: 0, stored_helpful: 0, stored_not_helpful: 0 });
    }
  });

  it('requires kb:read for feedback and history', async () => {
    const id = await createArticle();

    expect((await vote(id, outsider, true)).statusCode).toBe(403);
    expect((await call('GET', `/v1/kb/${id}/history`, outsider)).statusCode).toBe(403);
    expect((await call('GET', `/v1/kb/${id}/history`, reader)).statusCode).toBe(200);
  });

  it('records creation and each update, newest first', async () => {
    const id = await createArticle('draft');
    const editor = await createUser('editor', 'agent');
    // read once so that a stale cached history would show up below
    expect((await call('GET', `/v1/kb/${id}/history`)).json()).toHaveLength(1);

    const first = await call('PUT', `/v1/kb/${id}`, editor, { content: 'Second text', status: 'published' });
    expect(first.json().version).toBe(2);
    // title is sent but unchanged, so only the tags are reported
    const second = await call('PUT', `/v1/kb/${id}`, admin, {
      title: `Article number ${articleCount}`, tags: ['vpn', 'remote'],
    });
    expect(second.json().version).toBe(3);

    const res = await call('GET', `/v1/kb/${id}/history`);

    expect(res.statusCode).toBe(200);
    const [v3, v2, v1] = res.json();
    expect(res.json()).toHaveLength(3);
    expect(v3).toMatchObject({
      article_id: id, version: 3, action: 'updated', changed_by: admin, changed_by_name: 'Ada Admin',
      content_snapshot: html('Second text'),
    });
    expect(v3.changes).toEqual({ tags: { from: ['vpn'], to: ['vpn', 'remote'] } });
    expect(v2).toMatchObject({ version: 2, action: 'updated', changed_by: editor, changed_by_name: 'editor' });
    expect(v2.changes).toEqual({
      content: { from: html('First text'), to: html('Second text') },
      status: { from: 'draft', to: 'published' },
    });
    expect(v1).toMatchObject({ version: 1, action: 'created', changed_by: admin, content_snapshot: html('First text') });
    expect(Object.keys(v1.changes).sort()).toEqual(['content', 'status', 'tags', 'title', 'type', 'visibility']);
    expect(v1.changes.content).toEqual({ from: null, to: html('First text') });
  });

  it('gives concurrent updates their own versions, each starting from the one before', async () => {
    const id = await createArticle();

    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => call('PUT', `/v1/kb/${id}`, admin, { content: `Edit ${i}` }))
    );

    expect(results.map((r) => r.statusCode)).toEqual(Array(8).fill(200));
    const history = (await call('GET', `/v1/kb/${id}/history`)).json();
    expect(history.map((h: { version: number }) => h.version)).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1]);
    for (let i = 0; i < 8; i++) {
      expect(history[i].changes.content.from).toBe(history[i + 1].content_snapshot);
      expect(history[i].changes.content.to).toBe(history[i].content_snapshot);
    }
  });

  it('writes no history for an update of a missing article, and answers 404 for its history', async () => {
    expect((await call('PUT', `/v1/kb/${missing}`, admin, { content: 'x' })).statusCode).toBe(404);
    expect(await q(`SELECT id FROM ${schema}.kb_article_history WHERE article_id = $1`, [missing])).toEqual([]);
    expect((await call('GET', `/v1/kb/${missing}/history`)).statusCode).toBe(404);
  });
});
