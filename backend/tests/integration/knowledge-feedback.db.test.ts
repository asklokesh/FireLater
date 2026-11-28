import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';

/**
 * Knowledge base feedback and version history against a real PostgreSQL database.
 *
 * Runs only when KB_DB_TEST_URL points at a database migrated with
 * `npm run migrate` (it creates and drops its own tenants); skipped otherwise.
 * Covers what mocked unit tests cannot: the SQL itself, the stored counts under
 * concurrent votes, version numbering under concurrent updates, and both tenant
 * schema shapes (cloned tenants have no foreign keys, the template has them).
 */
const DB_URL = process.env.KB_DB_TEST_URL;
if (DB_URL) process.env.DATABASE_URL = DB_URL;

type Pool = typeof import('../../src/config/database.js')['pool'];

describe.skipIf(!DB_URL)('knowledge base feedback and history on PostgreSQL', () => {
  const slug = `kbfb${Date.now().toString(36)}`;
  const schema = `tenant_${slug}`;
  const secret = 'kb-db-test-secret-at-least-32-characters';

  let pool: Pool;
  let app: FastifyInstance;
  let adminId: string;
  let readerId: string;
  let adminToken: string;
  let readerToken: string;
  let outsiderToken: string;

  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;

  const call = (method: 'GET' | 'POST' | 'PUT', url: string, token: string, payload?: object) =>
    app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });

  let articleSeq = 0;

  // Titles are unique per article: the slug derived from them has a unique index.
  async function createArticle(status: 'draft' | 'published' | 'archived' = 'published') {
    const title = `Reset your password ${++articleSeq}`;
    const res = await call('POST', '/v1/kb', adminToken, {
      title,
      content: 'Open the portal.',
      status,
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string; title: string; version: number };
  }

  const vote = (articleId: string, token: string, payload: object) =>
    call('POST', `/v1/kb/${articleId}/feedback`, token, payload);

  const counts = async (articleId: string) =>
    (await q(`SELECT helpful_count, not_helpful_count FROM ${schema}.kb_articles WHERE id = $1`, [articleId]))[0];

  async function createUser(email: string) {
    const [row] = await q(
      `INSERT INTO ${schema}.users (email, name, password_hash, status) VALUES ($1, $1, 'x', 'active') RETURNING id`,
      [email]
    );
    return row.id as string;
  }

  beforeAll(async () => {
    ({ pool } = await import('../../src/config/database.js'));
    const { tenantService } = await import('../../src/services/tenant.js');
    const { validationPlugin } = await import('../../src/middleware/validation.js');
    const { default: errorHandlerPlugin } = await import('../../src/plugins/errorHandler.js');
    const { default: knowledgeRoutes } = await import('../../src/routes/knowledge.js');

    // The first tenant and account, created the way registration creates them.
    await tenantService.create({
      name: 'KB DB test',
      slug,
      adminEmail: 'admin@kb.test',
      adminName: 'Ada Admin',
      adminPassword: 'Throwaway-Passw0rd!',
    });
    adminId = (await q(`SELECT id FROM ${schema}.users WHERE email = 'admin@kb.test'`))[0].id;

    readerId = await createUser('reader@kb.test');
    await q(
      `INSERT INTO ${schema}.user_roles (user_id, role_id) SELECT $1, id FROM ${schema}.roles WHERE name = 'requester'`,
      [readerId]
    );
    const outsiderId = await createUser('outsider@kb.test');

    app = Fastify({ logger: false });
    await app.register(jwt, { secret });
    await app.register(errorHandlerPlugin);
    await app.register(validationPlugin);
    await app.register(knowledgeRoutes, { prefix: '/v1/kb' });
    await app.ready();

    const sign = (userId: string, roles: string[]) =>
      app.jwt.sign({ userId, tenantSlug: slug, email: 'x@kb.test', roles });
    adminToken = sign(adminId, ['admin']);
    readerToken = sign(readerId, ['requester']);
    outsiderToken = sign(outsiderId, []);
  });

  afterAll(async () => {
    await app?.close();
    if (pool) {
      await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await pool.query('DELETE FROM public.tenants WHERE slug = $1', [slug]);
      await pool.end();
    }
  });

  it('reads and lists an article with its author', async () => {
    const article = await createArticle();
    const author = { id: adminId, name: 'Ada Admin', avatar: null };

    const read = await call('GET', `/v1/kb/${article.id}`, readerToken);
    const list = await call('GET', '/v1/kb', readerToken);

    expect(read.statusCode).toBe(200);
    expect(read.json().author).toMatchObject(author);
    expect(list.statusCode).toBe(200);
    expect(list.json().data.find((a: { id: string }) => a.id === article.id).author).toMatchObject(author);
  });

  describe('feedback', () => {
    it('stores the vote and comment for the signed-in user (kb:read is enough)', async () => {
      const article = await createArticle();

      const res = await vote(article.id, readerToken, { isHelpful: true, comment: 'Solved it' });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ is_helpful: true, helpful_count: 1, not_helpful_count: 0 });
      const rows = await q(`SELECT * FROM ${schema}.kb_article_feedback WHERE article_id = $1`, [article.id]);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ user_id: readerId, is_helpful: true, comment: 'Solved it' });
      expect(await counts(article.id)).toEqual({ helpful_count: 1, not_helpful_count: 0 });
    });

    it('replaces the same user\'s earlier vote and keeps the counts equal to the votes', async () => {
      const article = await createArticle();

      await vote(article.id, readerToken, { isHelpful: true, comment: 'first' });
      await vote(article.id, adminToken, { isHelpful: true });
      const second = await vote(article.id, readerToken, { isHelpful: false });

      expect(second.statusCode).toBe(200);
      const rows = await q(
        `SELECT is_helpful, comment FROM ${schema}.kb_article_feedback WHERE article_id = $1 AND user_id = $2`,
        [article.id, readerId]
      );
      expect(rows).toEqual([{ is_helpful: false, comment: null }]);
      expect(await counts(article.id)).toEqual({ helpful_count: 1, not_helpful_count: 1 });
      // The article the page re-reads shows the new counts (cache invalidated).
      const read = await call('GET', `/v1/kb/${article.id}`, readerToken);
      expect(read.json()).toMatchObject({ helpful_count: 1, not_helpful_count: 1 });
    });

    it('keeps the counts correct when votes arrive at the same time', async () => {
      const article = await createArticle();
      const voters = await Promise.all(
        Array.from({ length: 12 }, (_, i) => createUser(`voter${i}-${article.id}@kb.test`))
      );
      const tokens = voters.map((userId) =>
        app.jwt.sign({ userId, tenantSlug: slug, email: 'x@kb.test', roles: ['admin'] })
      );

      // Every voter votes twice at once: first-time inserts and replacements race.
      const results = await Promise.all(
        tokens.flatMap((token, i) => [
          vote(article.id, token, { isHelpful: i % 2 === 0 }),
          vote(article.id, token, { isHelpful: i % 3 === 0 }),
        ])
      );

      expect(results.map((r) => r.statusCode)).toEqual(Array(24).fill(200));
      const [stored] = await q(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE is_helpful)::int AS helpful_count,
                COUNT(*) FILTER (WHERE NOT is_helpful)::int AS not_helpful_count
           FROM ${schema}.kb_article_feedback WHERE article_id = $1`,
        [article.id]
      );
      expect(stored.total).toBe(12);
      expect(await counts(article.id)).toEqual({
        helpful_count: stored.helpful_count,
        not_helpful_count: stored.not_helpful_count,
      });
    });

    it('does not count as an edit: version, updated_at and history are untouched', async () => {
      const article = await createArticle();
      const read = () =>
        q(`SELECT version, updated_at FROM ${schema}.kb_articles WHERE id = $1`, [article.id]);
      const before = await read();

      await vote(article.id, readerToken, { isHelpful: true });

      expect(await read()).toEqual(before);
      const history = await q(`SELECT action FROM ${schema}.kb_article_history WHERE article_id = $1`, [article.id]);
      expect(history).toEqual([{ action: 'created' }]);
    });

    it('returns 404 for an article that does not exist', async () => {
      for (const id of ['00000000-0000-4000-8000-000000000000', 'not-a-uuid']) {
        const res = await vote(id, readerToken, { isHelpful: true });
        expect(res.statusCode).toBe(404);
        expect(res.json().message).toContain('Article');
      }
    });

    it('rejects an unpublished article with 400 and stores nothing', async () => {
      for (const status of ['draft', 'archived'] as const) {
        const article = await createArticle(status);
        const res = await vote(article.id, readerToken, { isHelpful: true });
        expect(res.statusCode).toBe(400);
        expect(await q(`SELECT 1 FROM ${schema}.kb_article_feedback WHERE article_id = $1`, [article.id])).toEqual([]);
        expect(await counts(article.id)).toEqual({ helpful_count: 0, not_helpful_count: 0 });
      }
    });

    it('rejects a malformed body with 400 and a user without kb:read with 403', async () => {
      const article = await createArticle();
      expect((await vote(article.id, readerToken, {})).statusCode).toBe(400);
      expect((await vote(article.id, readerToken, { isHelpful: 'yes' })).statusCode).toBe(400);
      expect((await vote(article.id, outsiderToken, { isHelpful: true })).statusCode).toBe(403);
      expect(await q(`SELECT 1 FROM ${schema}.kb_article_feedback WHERE article_id = $1`, [article.id])).toEqual([]);
    });
  });

  describe('version history', () => {
    const history = async (articleId: string, token = readerToken) => {
      const res = await call('GET', `/v1/kb/${articleId}/history`, token);
      expect(res.statusCode).toBe(200);
      return res.json() as Array<Record<string, any>>;
    };

    it('records creation with the version, user, action and fields', async () => {
      const article = await createArticle('draft');

      const entries = await history(article.id);

      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        article_id: article.id,
        version: 1,
        changed_by: adminId,
        changed_by_name: 'Ada Admin',
        action: 'created',
        content_snapshot: expect.stringContaining('Open the portal.'),
      });
      expect(entries[0].changes.title).toEqual({ old: null, new: article.title });
      expect(entries[0].changes.status).toEqual({ old: null, new: 'draft' });
      expect(entries[0].changes).not.toHaveProperty('summary');
    });

    it('increments the version on update and records only what changed, newest first', async () => {
      const article = await createArticle('draft');
      const other = await createArticle('draft');
      const editorId = await createUser(`editor-${article.id}@kb.test`);
      const editorToken = app.jwt.sign({ userId: editorId, tenantSlug: slug, email: 'x@kb.test', roles: ['admin'] });

      const first = await call('PUT', `/v1/kb/${article.id}`, editorToken, {
        title: 'Reset a forgotten password',
        status: 'draft', // unchanged
        tags: ['password'],
      });
      expect(first.statusCode).toBe(200);
      expect(first.json()).toMatchObject({ version: 2, title: 'Reset a forgotten password' });
      const second = await call('PUT', `/v1/kb/${article.id}`, adminToken, { content: 'Use the reset link.' });
      expect(second.json().version).toBe(3);

      const entries = await history(article.id);

      expect(entries.map((e) => [e.version, e.action])).toEqual([
        [3, 'updated'],
        [2, 'updated'],
        [1, 'created'],
      ]);
      expect(entries.every((e) => e.article_id === article.id)).toBe(true);
      expect(entries[1].changed_by).toBe(editorId);
      expect(entries[1].changes).toEqual({
        title: { old: article.title, new: 'Reset a forgotten password' },
        tags: { old: [], new: ['password'] },
      });
      expect(Object.keys(entries[0].changes)).toEqual(['content']);
      expect(entries[0].changes.content.old).toContain('Open the portal.');
      expect(entries[0].changes.content.new).toContain('Use the reset link.');
      expect(entries[0].content_snapshot).toContain('Use the reset link.');
      expect(await history(other.id)).toHaveLength(1);
    });

    it('gives concurrent updates distinct, consecutive versions', async () => {
      const article = await createArticle('draft');

      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          call('PUT', `/v1/kb/${article.id}`, adminToken, { summary: `edit ${i}` })
        )
      );

      expect(results.map((r) => r.statusCode)).toEqual(Array(10).fill(200));
      const entries = (await history(article.id)).reverse();
      expect(entries.map((e) => e.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
      // Each entry's old value is the previous entry's new value: nothing was lost.
      for (let i = 2; i < entries.length; i++) {
        expect(entries[i].changes.summary.old).toBe(entries[i - 1].changes.summary.new);
      }
    });

    it('writes no history when an update is rejected', async () => {
      const article = await createArticle('draft');
      const res = await call('PUT', `/v1/kb/${article.id}`, adminToken, {
        title: 'A new title',
        categoryId: 'not-a-uuid',
      });
      expect(res.statusCode).toBe(400);
      const missing = await call('PUT', '/v1/kb/00000000-0000-4000-8000-000000000000', adminToken, {
        title: 'A new title',
      });
      expect(missing.statusCode).toBe(404);
      expect(await history(article.id)).toHaveLength(1);
      expect(
        await q(`SELECT 1 FROM ${schema}.kb_article_history WHERE article_id = '00000000-0000-4000-8000-000000000000'`)
      ).toEqual([]);
    });

    it('returns 404 for an unknown article and 403 without kb:read', async () => {
      for (const id of ['00000000-0000-4000-8000-000000000000', 'not-a-uuid']) {
        expect((await call('GET', `/v1/kb/${id}/history`, readerToken)).statusCode).toBe(404);
      }
      const article = await createArticle();
      expect((await call('GET', `/v1/kb/${article.id}/history`, outsiderToken)).statusCode).toBe(403);
    });
  });

  // Tenants that existed when migration 014 ran have foreign keys, like the template.
  describe('on a schema with foreign keys', () => {
    it('creates, updates, takes feedback and deletes an article', async () => {
      const { knowledgeService } = await import('../../src/services/knowledge.js');
      const [user] = await q(
        `INSERT INTO tenant_template.users (email, name, password_hash, status)
         VALUES ($1, 'Template', 'x', 'active') RETURNING id`,
        [`${slug}@kb.test`]
      );
      const [sequence] = await q(
        `SELECT current_value FROM tenant_template.id_sequences WHERE entity_type = 'KB'`
      );
      let articleId: string | undefined;
      try {
        const article = await knowledgeService.createArticle('template', {
          title: 'Foreign keys', content: 'Body', status: 'published', authorId: user.id,
        });
        articleId = article.id as string;
        await knowledgeService.updateArticle('template', articleId, { title: 'Foreign keys 2' }, user.id);
        await knowledgeService.submitFeedback('template', articleId, user.id, { isHelpful: true });
        expect(await knowledgeService.getArticleHistory('template', articleId)).toHaveLength(2);

        // The history row cannot be written (unknown user): the edit must not happen either.
        await expect(
          knowledgeService.updateArticle(
            'template', articleId, { title: 'Lost edit' }, '00000000-0000-4000-8000-000000000000'
          )
        ).rejects.toThrow(/foreign key/);
        expect(
          await q('SELECT title, version FROM tenant_template.kb_articles WHERE id = $1', [articleId])
        ).toEqual([{ title: 'Foreign keys 2', version: 2 }]);

        await knowledgeService.deleteArticle('template', articleId);
        for (const table of ['kb_article_history', 'kb_article_feedback']) {
          expect(await q(`SELECT 1 FROM tenant_template.${table} WHERE article_id = $1`, [articleId])).toEqual([]);
        }
      } finally {
        if (articleId) await q('DELETE FROM tenant_template.kb_articles WHERE id = $1', [articleId]);
        await q(`UPDATE tenant_template.id_sequences SET current_value = $1 WHERE entity_type = 'KB'`, [
          sequence.current_value,
        ]);
        await q('DELETE FROM tenant_template.users WHERE id = $1', [user.id]);
      }
    });
  });
});
