import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';

/**
 * Knowledge base feedback and version history against a real PostgreSQL database.
 *
 * Runs only when KB_DB_TEST_URL points at a database migrated with
 * `npm run migrate` (it registers and deletes its own tenant); skipped otherwise.
 * Requests go through the real auth and knowledge routes, so the tenant, its
 * first admin and every article are created by the product's own code.
 */
const DB_URL = process.env.KB_DB_TEST_URL;
if (DB_URL) process.env.DATABASE_URL = DB_URL;

const MISSING_ID = '00000000-0000-4000-8000-000000000000';

describe.skipIf(!DB_URL)('knowledge base feedback and history on PostgreSQL', () => {
  const slug = `kbdb${Date.now().toString(36)}`;
  const schema = `tenant_${slug}`;
  let app: FastifyInstance;
  let pool: typeof import('../../src/config/database.js')['pool'];
  let tenantService: typeof import('../../src/services/tenant.js')['tenantService'];
  let admin: { id: string; token: string };
  let readers: Array<{ id: string; token: string }>;

  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;

  const call = async (method: 'GET' | 'POST' | 'PUT', url: string, token: string, payload?: object) => {
    const res = await app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
    return { status: res.statusCode, body: res.json() };
  };

  const createArticle = async (title: string, extra: object = {}) => {
    const res = await call('POST', '/v1/kb', admin.token, { title, content: 'First text', ...extra });
    expect(res.status).toBe(201);
    return res.body;
  };

  const vote = (articleId: string, token: string, payload: object) =>
    call('POST', `/v1/kb/${articleId}/feedback`, token, payload);

  const history = async (articleId: string) => {
    const res = await call('GET', `/v1/kb/${articleId}/history`, admin.token);
    expect(res.status).toBe(200);
    return res.body;
  };

  /** The counts on the article next to the counts of the stored votes. */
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
    pool = (await import('../../src/config/database.js')).pool;
    tenantService = (await import('../../src/services/tenant.js')).tenantService;
    const { validationPlugin } = await import('../../src/middleware/validation.js');
    const errorHandlerPlugin = (await import('../../src/plugins/errorHandler.js')).default;

    app = Fastify({ logger: false });
    await app.register(jwt, { secret: 'kb-db-test-secret-at-least-32-characters' });
    await app.register(errorHandlerPlugin);
    await app.register(validationPlugin);
    await app.register((await import('../../src/routes/auth.js')).default, { prefix: '/v1/auth' });
    await app.register((await import('../../src/routes/knowledge.js')).default, { prefix: '/v1/kb' });
    await app.ready();

    const registered = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      payload: {
        tenantName: 'KB DB test',
        tenantSlug: slug,
        adminEmail: `admin@${slug}.test`,
        adminName: 'Ada Admin',
        adminPassword: 'Str0ng!Passw0rd#2026',
      },
    });
    expect(registered.statusCode).toBe(201);
    const [adminRow] = await q(`SELECT id FROM ${schema}.users LIMIT 1`);
    admin = { id: adminRow.id, token: registered.json().accessToken };

    // Users holding only the requester role (kb:read, no kb:update)
    readers = [];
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
      readers.push({
        id: user.id,
        token: app.jwt.sign({
          userId: user.id,
          tenantId: 'unused',
          tenantSlug: slug,
          email: `reader${i}@${slug}.test`,
          roles: ['requester'],
        }),
      });
    }
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await tenantService?.delete(slug).catch(() => undefined);
    await pool?.end();
  });

  it('creating an article writes a version 1 history entry', async () => {
    const article = await createArticle('Reset a password', { tags: ['password'] });

    const entries = await history(article.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      article_id: article.id,
      version: 1,
      action: 'created',
      changed_by: admin.id,
      changed_by_name: 'Ada Admin',
      content_snapshot: article.content, // as stored, after sanitization
    });
    expect(entries[0].changes.title).toEqual({ old: null, new: 'Reset a password' });
    expect(entries[0].changes.tags).toEqual({ old: null, new: ['password'] });
    // Fields that were not set are not listed
    expect(Object.keys(entries[0].changes).sort()).toEqual(
      ['content', 'status', 'tags', 'title', 'type', 'visibility']
    );
  });

  it('updating increments version and records only the fields that changed, newest first', async () => {
    const article = await createArticle('Connect to the VPN', { tags: ['vpn'] });
    await call('GET', `/v1/kb/${article.id}/history`, admin.token); // warm the cache

    const first = await call('PUT', `/v1/kb/${article.id}`, admin.token, {
      title: 'Connect to the VPN', // unchanged
      content: 'Second text',
      tags: ['vpn'], // unchanged
    });
    expect(first.status).toBe(200);
    expect(first.body.version).toBe(2);
    const second = await call('PUT', `/v1/kb/${article.id}`, admin.token, { summary: 'How to connect' });
    expect(second.body.version).toBe(3);

    const entries = await history(article.id);
    expect(entries.map((e: { version: number }) => e.version)).toEqual([3, 2, 1]);
    const stored = first.body.content;
    expect(stored).toContain('Second text');
    expect(entries[0]).toMatchObject({ action: 'updated', changed_by: admin.id, content_snapshot: stored });
    expect(entries[0].changes).toEqual({ summary: { old: null, new: 'How to connect' } });
    expect(entries[1].changes).toEqual({ content: { old: article.content, new: stored } });
  });

  it('a rejected update changes neither the version nor the history', async () => {
    const article = await createArticle('Map a network drive');

    const res = await call('PUT', `/v1/kb/${article.id}`, admin.token, { categoryId: MISSING_ID, title: 'x' });
    expect(res.status).toBe(400);
    const missing = await call('PUT', `/v1/kb/${MISSING_ID}`, admin.token, { title: 'Nothing here' });
    expect(missing.status).toBe(404);

    expect(await history(article.id)).toHaveLength(1);
    const [row] = await q(`SELECT version FROM ${schema}.kb_articles WHERE id = $1`, [article.id]);
    expect(row.version).toBe(1);
  });

  it('concurrent updates get consecutive versions with an unbroken record of changes', async () => {
    const article = await createArticle('Install the printer');

    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        call('PUT', `/v1/kb/${article.id}`, admin.token, { content: `Edit ${i}` })
      )
    );
    expect(results.map((r) => r.status)).toEqual(Array(8).fill(200));

    const entries = (await history(article.id)).reverse();
    expect(entries.map((e: { version: number }) => e.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    for (let i = 1; i < entries.length; i++) {
      expect(entries[i].changes.content.old).toBe(entries[i - 1].content_snapshot);
      expect(entries[i].changes.content.new).toBe(entries[i].content_snapshot);
    }
  });

  it('stores a vote and comment for the signed-in user, replaced by their next vote', async () => {
    const article = await createArticle('Request new hardware', { status: 'published' });
    const [reader] = readers;
    await call('GET', `/v1/kb/${article.id}`, reader.token); // warm the article cache
    const first = await vote(article.id, reader.token, { isHelpful: true, comment: 'Clear steps' });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      article_id: article.id,
      user_id: reader.id,
      is_helpful: true,
      comment: 'Clear steps',
      helpful_count: 1,
      not_helpful_count: 0,
    });
    expect(await counts(article.id)).toEqual({
      helpful_count: 1, not_helpful_count: 0, stored_helpful: 1, stored_not_helpful: 0,
    });
    // The article page refetches after a vote
    const shown = await call('GET', `/v1/kb/${article.id}`, reader.token);
    expect(shown.status).toBe(200);
    expect(shown.body).toMatchObject({ helpful_count: 1, not_helpful_count: 0 });

    const again = await vote(article.id, reader.token, { isHelpful: false });
    expect(again.status).toBe(200);
    const rows = await q(`SELECT * FROM ${schema}.kb_article_feedback WHERE article_id = $1`, [article.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ user_id: reader.id, is_helpful: false, comment: null });
    expect(await counts(article.id)).toEqual({
      helpful_count: 0, not_helpful_count: 1, stored_helpful: 0, stored_not_helpful: 1,
    });
    // A vote is not an edit
    expect(await history(article.id)).toHaveLength(1);
  });

  it('serves the article and list reads with the author avatar', async () => {
    await q(`UPDATE ${schema}.users SET avatar_url = 'https://example.test/ada.png' WHERE id = $1`, [admin.id]);
    const article = await createArticle('Share a calendar', { status: 'published' });
    const author = { id: admin.id, name: 'Ada Admin', avatar: 'https://example.test/ada.png' };

    const single = await call('GET', `/v1/kb/${article.id}`, readers[0].token);
    expect(single.status).toBe(200);
    expect(single.body.author).toMatchObject(author);

    const list = await call('GET', '/v1/kb?page=1&limit=20', readers[0].token);
    expect(list.status).toBe(200);
    expect(list.body.data.find((a: { id: string }) => a.id === article.id).author).toMatchObject(author);
  });

  it('counts equal the stored votes after concurrent and repeated votes', async () => {
    const article = await createArticle('Set up email on a phone', { status: 'published' });

    const results = await Promise.all(
      [0, 1, 2].flatMap((round) =>
        readers.map((reader, i) => vote(article.id, reader.token, { isHelpful: (i + round) % 3 !== 0 }))
      )
    );
    expect(results.map((r) => r.status)).toEqual(Array(24).fill(200));

    const result = await counts(article.id);
    expect(result.stored_helpful + result.stored_not_helpful).toBe(readers.length);
    expect(result.helpful_count).toBe(result.stored_helpful);
    expect(result.not_helpful_count).toBe(result.stored_not_helpful);
  });

  it('rejects feedback on missing and unpublished articles without storing it', async () => {
    const draft = await createArticle('Draft article');
    const archived = await createArticle('Archived article', { status: 'archived' });

    expect((await vote(MISSING_ID, readers[0].token, { isHelpful: true })).status).toBe(404);
    expect((await vote(draft.id, readers[0].token, { isHelpful: true })).status).toBe(400);
    expect((await vote(archived.id, readers[0].token, { isHelpful: true })).status).toBe(400);

    const rows = await q(
      `SELECT 1 FROM ${schema}.kb_article_feedback WHERE article_id = ANY($1::uuid[])`,
      [[draft.id, archived.id]]
    );
    expect(rows).toHaveLength(0);
    expect(await counts(draft.id)).toMatchObject({ helpful_count: 0, not_helpful_count: 0 });
  });

  it('lets a kb:read user read history, 404 for a missing article', async () => {
    const article = await createArticle('Book a meeting room');

    const res = await call('GET', `/v1/kb/${article.id}/history`, readers[0].token);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect((await call('GET', `/v1/kb/${MISSING_ID}/history`, readers[0].token)).status).toBe(404);
  });
});
