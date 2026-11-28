import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';

/**
 * Knowledge base feedback and version history against a real PostgreSQL database.
 *
 * Runs only when KB_DB_TEST_URL points at a database migrated with
 * `npm run migrate` (it creates and drops its own tenant); skipped otherwise.
 * Covers what mocked unit tests cannot: the history written by the same
 * statement as the article, one vote per user, and counts under concurrency.
 */
const DB_URL = process.env.KB_DB_TEST_URL;
if (DB_URL) process.env.DATABASE_URL = DB_URL;

const MISSING_ID = '99999999-9999-4999-8999-999999999999';
// Content is stored as the sanitized HTML of the submitted markdown.
const FIRST_BODY = '<p>First body</p>\n';

describe.skipIf(!DB_URL)('knowledge base feedback and history on PostgreSQL', () => {
  const slug = `kbdb${Date.now().toString(36)}`;
  const schema = `tenant_${slug}`;
  let app: FastifyInstance;
  let pool: typeof import('../../src/config/database.js')['pool'];
  let tenantService: typeof import('../../src/services/tenant.js')['tenantService'];
  let admin: { id: string; token: string };
  let readers: Array<{ id: string; token: string }>;
  let outsider: { id: string; token: string };

  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;

  const call = (method: 'GET' | 'POST' | 'PUT', url: string, who: { token: string }, payload?: object) =>
    app.inject({ method, url: `/v1/kb${url}`, headers: { authorization: `Bearer ${who.token}` }, payload });

  const createArticle = async (title: string, extra: object = {}) => {
    const res = await call('POST', '', admin, { title, content: 'First body', status: 'published', ...extra });
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string; version: number };
  };

  /** Stored counts on the article next to the counts of the stored votes. */
  const counts = async (articleId: string) => {
    const [row] = await q(
      `SELECT a.helpful_count, a.not_helpful_count,
              (SELECT COUNT(*)::int FROM ${schema}.kb_article_feedback f WHERE f.article_id = a.id AND f.is_helpful) AS yes,
              (SELECT COUNT(*)::int FROM ${schema}.kb_article_feedback f WHERE f.article_id = a.id AND NOT f.is_helpful) AS no
         FROM ${schema}.kb_articles a WHERE a.id = $1`,
      [articleId]
    );
    expect([row.helpful_count, row.not_helpful_count]).toEqual([row.yes, row.no]);
    return [row.helpful_count, row.not_helpful_count];
  };

  beforeAll(async () => {
    pool = (await import('../../src/config/database.js')).pool;
    tenantService = (await import('../../src/services/tenant.js')).tenantService;
    await tenantService.create({
      name: 'KB DB test',
      slug,
      adminEmail: `admin@${slug}.test`,
      adminName: 'Admin',
      adminPassword: 'Str0ng!Passw0rd#2026',
    });

    app = Fastify({ logger: false });
    await app.register(jwt, { secret: 'kb-db-test-secret-at-least-32-characters' });
    await app.register((await import('../../src/plugins/errorHandler.js')).default);
    await app.register((await import('../../src/middleware/validation.js')).validationPlugin);
    await app.register((await import('../../src/routes/knowledge.js')).default, { prefix: '/v1/kb' });
    await app.ready();

    const sign = (id: string, roles: string[]) => ({
      id,
      token: app.jwt.sign({ userId: id, tenantId: 't', tenantSlug: slug, email: 'x@y.test', roles }),
    });
    const addUser = async (name: string, role?: string) => {
      const [user] = await q(
        `INSERT INTO ${schema}.users (email, name, status) VALUES ($1, $2, 'active') RETURNING id`,
        [`${name}@${slug}.test`, name]
      );
      if (role) {
        await q(
          `INSERT INTO ${schema}.user_roles (user_id, role_id) SELECT $1, id FROM ${schema}.roles WHERE name = $2`,
          [user.id, role]
        );
      }
      return sign(user.id, role ? [role] : []);
    };

    admin = sign((await q(`SELECT id FROM ${schema}.users LIMIT 1`))[0].id, ['admin']);
    readers = [];
    for (let i = 0; i < 6; i++) readers.push(await addUser(`reader${i}`, 'requester'));
    outsider = await addUser('outsider');
  });

  afterAll(async () => {
    await app?.close();
    if (tenantService) await tenantService.delete(slug).catch(() => undefined);
    await pool?.end();
  });

  it('stores a vote and comment for the signed-in user', async () => {
    const article = await createArticle('Stores a vote');

    const res = await call('POST', `/${article.id}/feedback`, readers[0], { isHelpful: true, comment: 'Solved it' });

    expect(res.statusCode).toBe(200);
    expect(await q(
      `SELECT user_id, is_helpful, comment FROM ${schema}.kb_article_feedback WHERE article_id = $1`,
      [article.id]
    )).toEqual([{ user_id: readers[0].id, is_helpful: true, comment: 'Solved it' }]);
    expect(await counts(article.id)).toEqual([1, 0]);
  });

  it('replaces a second vote from the same user and refreshes the cached article', async () => {
    const article = await createArticle('Replaces a vote');
    await call('POST', `/${article.id}/feedback`, readers[0], { isHelpful: true, comment: 'Solved it' });
    await call('POST', `/${article.id}/feedback`, readers[1], { isHelpful: true });
    expect((await call('GET', `/${article.id}`, readers[0])).json()).toMatchObject({ helpful_count: 2 });

    const res = await call('POST', `/${article.id}/feedback`, readers[0], { isHelpful: false });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ is_helpful: false, comment: null, helpful_count: 1, not_helpful_count: 1 });
    expect(await q(
      `SELECT is_helpful, comment FROM ${schema}.kb_article_feedback WHERE article_id = $1 AND user_id = $2`,
      [article.id, readers[0].id]
    )).toEqual([{ is_helpful: false, comment: null }]);
    expect(await counts(article.id)).toEqual([1, 1]);
    expect((await call('GET', `/${article.id}`, readers[0])).json())
      .toMatchObject({ helpful_count: 1, not_helpful_count: 1 });
  });

  it('keeps counts equal to the votes under concurrent voting', async () => {
    const article = await createArticle('Concurrent votes');

    const results = await Promise.all(
      [0, 1, 2].flatMap((round) =>
        readers.map((reader, i) =>
          call('POST', `/${article.id}/feedback`, reader, { isHelpful: (i + round) % 2 === 0 })
        )
      )
    );

    expect(results.map((r) => r.statusCode)).toEqual(results.map(() => 200));
    const [yes, no] = await counts(article.id);
    expect(yes + no).toBe(readers.length);
  });

  it('returns 404 for a missing article and 400 for one that is not published', async () => {
    expect((await call('POST', `/${MISSING_ID}/feedback`, readers[0], { isHelpful: true })).statusCode).toBe(404);

    for (const status of ['draft', 'archived']) {
      const article = await createArticle(`Unpublished ${status}`, { status });
      expect((await call('POST', `/${article.id}/feedback`, readers[0], { isHelpful: true })).statusCode).toBe(400);
      expect(await counts(article.id)).toEqual([0, 0]);
    }
  });

  it('requires kb:read for feedback and history', async () => {
    const article = await createArticle('Permission check');

    expect((await call('POST', `/${article.id}/feedback`, outsider, { isHelpful: true })).statusCode).toBe(403);
    expect((await call('GET', `/${article.id}/history`, outsider)).statusCode).toBe(403);
  });

  it('records create and update entries and returns them newest first', async () => {
    const article = await createArticle('Original title', { tags: ['vpn'] });
    expect(article.version).toBe(1);
    // Cache the history before the update: it must not be served stale afterwards.
    expect((await call('GET', `/${article.id}/history`, readers[0])).json()).toHaveLength(1);

    const editor = admin;
    const updated = await call('PUT', `/${article.id}`, editor, {
      title: 'Changed title',
      content: 'First body', // unchanged: must not be listed
      tags: ['vpn', 'remote'],
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().version).toBe(2);

    const res = await call('GET', `/${article.id}/history`, readers[0]);
    expect(res.statusCode).toBe(200);
    const [latest, first] = res.json();
    expect(res.json()).toHaveLength(2);
    expect(latest).toMatchObject({
      article_id: article.id,
      version: 2,
      action: 'update',
      changed_by: editor.id,
      changed_by_name: 'Admin',
      content_snapshot: FIRST_BODY,
    });
    expect(latest.changes).toEqual({
      title: { old: 'Original title', new: 'Changed title' },
      tags: { old: ['vpn'], new: ['vpn', 'remote'] },
    });
    expect(first).toMatchObject({ version: 1, action: 'create', changed_by: admin.id });
    expect(first.changes.title).toEqual({ old: null, new: 'Original title' });
    expect(first.changes.content).toEqual({ old: null, new: FIRST_BODY });
    expect(first.changes).not.toHaveProperty('reviewer_id');
  });

  it('attributes an update to the user who made it', async () => {
    const article = await createArticle('Edited by another user');

    // Agents may update articles; give one reader that role.
    const [agent] = await q(`SELECT id FROM ${schema}.roles WHERE name = 'agent'`);
    await q(`INSERT INTO ${schema}.user_roles (user_id, role_id) VALUES ($1, $2)`, [readers[5].id, agent.id]);
    const { redis } = await import('../../src/config/redis.js');
    await redis.flushdb();

    expect((await call('PUT', `/${article.id}`, readers[5], { content: 'Second body' })).statusCode).toBe(200);

    const [latest] = (await call('GET', `/${article.id}/history`, readers[0])).json();
    expect(latest).toMatchObject({ changed_by: readers[5].id, changed_by_name: 'reader5' });
    expect(latest.changes).toEqual({ content: { old: FIRST_BODY, new: '<p>Second body</p>\n' } });
    expect(latest.content_snapshot).toBe('<p>Second body</p>\n');
  });

  it('gives concurrent updates distinct versions with a consistent chain of changes', async () => {
    const article = await createArticle('Concurrent updates');

    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => call('PUT', `/${article.id}`, admin, { summary: `Summary ${i}` }))
    );

    expect(results.map((r) => r.statusCode)).toEqual(results.map(() => 200));
    const entries = (await call('GET', `/${article.id}/history`, admin)).json();
    expect(entries.map((e: { version: number }) => e.version)).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1]);
    // Each update's old value is the previous update's new value.
    for (let i = 0; i < 7; i++) {
      expect(entries[i].changes.summary.old).toBe(entries[i + 1].changes.summary.new);
    }
  });

  it('writes no history for a failed update and 404s history of a missing article', async () => {
    expect((await call('PUT', `/${MISSING_ID}`, admin, { title: 'Nobody home' })).statusCode).toBe(404);
    expect(await q(`SELECT 1 FROM ${schema}.kb_article_history WHERE article_id = $1`, [MISSING_ID])).toEqual([]);
    expect((await call('GET', `/${MISSING_ID}/history`, admin)).statusCode).toBe(404);
  });
});
