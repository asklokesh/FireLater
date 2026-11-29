import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';

/**
 * Knowledge base feedback and version history over HTTP against a real PostgreSQL database.
 *
 * Runs only when KB_DB_TEST_URL points at a database migrated with `npm run migrate`
 * (an empty database is enough; it creates and drops its own tenant); skipped otherwise.
 */
const DB_URL = process.env.KB_DB_TEST_URL;
if (DB_URL) process.env.DATABASE_URL = DB_URL;

type Pool = typeof import('../../src/config/database.js')['pool'];

describe.skipIf(!DB_URL)('knowledge base feedback and history on PostgreSQL', () => {
  // random, so that runs started in the same millisecond do not share a tenant
  const slug = `kbdb${randomBytes(6).toString('hex')}`;
  const schema = `tenant_${slug}`;
  const missingId = '00000000-0000-4000-8000-000000000000';

  let app: FastifyInstance;
  let pool: Pool;
  let tenantId: string;
  let adminId: string;
  const readers: string[] = [];
  const tokens = new Map<string, string>();

  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;

  const call = (
    userId: string | null,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    payload?: Record<string, unknown>
  ) =>
    app.inject({
      method,
      url: `/v1/kb${url}`,
      headers: userId ? { authorization: `Bearer ${tokens.get(userId)}` } : {},
      payload,
    });

  async function addUser(name: string, role: string | null): Promise<string> {
    const [user] = await q(
      `INSERT INTO ${schema}.users (email, name, password_hash, status)
       VALUES ($1, $2, 'unused', 'active') RETURNING id`,
      [`${name}@${slug}.test`, name]
    );
    if (role) {
      await q(
        `INSERT INTO ${schema}.user_roles (user_id, role_id)
         SELECT $1, id FROM ${schema}.roles WHERE name = $2`,
        [user.id, role]
      );
    }
    tokens.set(
      user.id,
      app.jwt.sign({
        userId: user.id,
        tenantId,
        tenantSlug: slug,
        email: `${name}@${slug}.test`,
        roles: role ? [role] : [],
      })
    );
    return user.id;
  }

  async function createArticle(title: string, extra: Record<string, unknown> = {}) {
    const response = await call(adminId, 'POST', '', { title, content: 'First text', ...extra });
    expect(response.statusCode, response.body).toBe(201);
    return response.json() as { id: string; version: number };
  }

  /** The counts on the article next to the counts of the stored votes. */
  async function counts(articleId: string) {
    const [row] = await q(
      `SELECT a.helpful_count, a.not_helpful_count,
         (SELECT COUNT(*)::int FROM ${schema}.kb_article_feedback f WHERE f.article_id = a.id AND f.is_helpful) AS yes,
         (SELECT COUNT(*)::int FROM ${schema}.kb_article_feedback f WHERE f.article_id = a.id AND NOT f.is_helpful) AS no
       FROM ${schema}.kb_articles a WHERE a.id = $1`,
      [articleId]
    );
    expect([row.helpful_count, row.not_helpful_count]).toEqual([row.yes, row.no]);
    return [row.helpful_count, row.not_helpful_count];
  }

  beforeAll(async () => {
    pool = (await import('../../src/config/database.js')).pool;

    const Fastify = (await import('fastify')).default;
    const jwt = (await import('@fastify/jwt')).default;
    const { validationPlugin } = await import('../../src/middleware/validation.js');
    const { registerAuditHooks } = await import('../../src/middleware/auditHooks.js');
    const errorHandler = (await import('../../src/plugins/errorHandler.js')).default;
    const knowledgeRoutes = (await import('../../src/routes/knowledge.js')).default;
    const authRoutes = (await import('../../src/routes/auth.js')).default;

    app = Fastify();
    await app.register(jwt, { secret: 'kb-db-test-secret' });
    await app.register(errorHandler);
    await app.register(validationPlugin);
    registerAuditHooks(app);
    await app.register(authRoutes, { prefix: '/v1/auth' });
    await app.register(knowledgeRoutes, { prefix: '/v1/kb' });
    await app.ready();

    // The tenant and its first account come from the product's own registration route
    const registration = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      payload: {
        tenantName: 'KB DB test',
        tenantSlug: slug,
        adminEmail: `admin@${slug}.test`,
        adminName: 'Admin',
        adminPassword: 'Str0ng!Passw0rd#2026',
      },
    });
    expect(registration.statusCode, registration.body).toBe(201);
    tenantId = registration.json().tenant.id;
    adminId = (await q(`SELECT id FROM ${schema}.users WHERE email = $1`, [`admin@${slug}.test`]))[0].id;
    tokens.set(adminId, registration.json().accessToken);
    for (let i = 0; i < 8; i++) readers.push(await addUser(`reader${i}`, 'requester'));
  }, 60000);

  /** Audit records are written after the response, so the drop can deadlock with one: try again. */
  async function dropTenantSchema() {
    for (let attempt = 1; ; attempt++) {
      try {
        await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        return;
      } catch (error) {
        if ((error as { code?: string }).code !== '40P01' || attempt === 5) throw error;
      }
    }
  }

  afterAll(async () => {
    await app?.close();
    if (pool) {
      // first, so that nothing walking the tenant list picks this one up while it is dropped
      await pool.query('DELETE FROM public.tenants WHERE slug = $1', [slug]);
      await dropTenantSchema();
      await pool.end();
    }
  });

  // The article page reads the article before it can show the vote buttons and counts
  it('reads an article and the article list with their author', async () => {
    const { id } = await createArticle('Readable article', { status: 'published' });

    const one = await call(readers[0], 'GET', `/${id}`);
    const list = await call(readers[0], 'GET', '');

    expect(one.statusCode, one.body).toBe(200);
    expect(one.json().author).toMatchObject({ id: adminId, name: 'Admin', avatar: null });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json().data.find((a: { id: string }) => a.id === id).author).toMatchObject({ id: adminId });
  });

  describe('feedback', () => {
    it('stores the vote and comment for the signed-in user', async () => {
      const { id } = await createArticle('Feedback is stored', { status: 'published' });

      const response = await call(readers[0], 'POST', `/${id}/feedback`, {
        isHelpful: true,
        comment: 'Solved it',
        userId: adminId, // ignored: the voter is the signed-in user
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({
        article_id: id,
        user_id: readers[0],
        is_helpful: true,
        comment: 'Solved it',
        helpful_count: 1,
        not_helpful_count: 0,
      });
      expect(
        await q(`SELECT user_id, is_helpful, comment FROM ${schema}.kb_article_feedback WHERE article_id = $1`, [id])
      ).toEqual([{ user_id: readers[0], is_helpful: true, comment: 'Solved it' }]);
      expect(await counts(id)).toEqual([1, 0]);
    });

    it('replaces the vote and comment on a second vote and keeps the counts right', async () => {
      const { id } = await createArticle('Second vote replaces', { status: 'published' });
      // fill the article cache, so a stale count would show
      expect((await call(readers[0], 'GET', `/${id}`)).json().helpful_count).toBe(0);

      await call(readers[0], 'POST', `/${id}/feedback`, { isHelpful: true, comment: 'Good' });
      await call(readers[1], 'POST', `/${id}/feedback`, { isHelpful: true });
      expect(await counts(id)).toEqual([2, 0]);
      expect((await call(readers[0], 'GET', `/${id}`)).json().helpful_count).toBe(2);

      const second = await call(readers[0], 'POST', `/${id}/feedback`, { isHelpful: false });

      expect(second.statusCode, second.body).toBe(200);
      expect(await counts(id)).toEqual([1, 1]);
      expect(
        await q(
          `SELECT is_helpful, comment FROM ${schema}.kb_article_feedback WHERE article_id = $1 AND user_id = $2`,
          [id, readers[0]]
        )
      ).toEqual([{ is_helpful: false, comment: null }]);
      const article = (await call(readers[0], 'GET', `/${id}`)).json();
      expect([article.helpful_count, article.not_helpful_count]).toEqual([1, 1]);
    });

    it('keeps the counts equal to the stored votes when votes arrive together', async () => {
      const { id } = await createArticle('Concurrent votes', { status: 'published' });

      const responses = await Promise.all(
        readers.flatMap((reader, i) => [
          call(reader, 'POST', `/${id}/feedback`, { isHelpful: i % 2 === 0 }),
          call(reader, 'POST', `/${id}/feedback`, { isHelpful: i % 2 === 0 }),
          call(reader, 'POST', `/${id}/feedback`, { isHelpful: i < 3 }),
        ])
      );

      expect(responses.map((r) => r.statusCode)).toEqual(responses.map(() => 200));
      const [yes, no] = await counts(id);
      expect(yes + no).toBe(readers.length);
    });

    it('returns 404 for an article that does not exist', async () => {
      for (const articleId of [missingId, 'not-a-uuid']) {
        const response = await call(readers[0], 'POST', `/${articleId}/feedback`, { isHelpful: true });
        expect(response.statusCode, response.body).toBe(404);
        expect(response.json().message).toContain('Article');
      }
    });

    it.each(['draft', 'archived'])('rejects feedback on a %s article with 400', async (status) => {
      const { id } = await createArticle(`Unpublished ${status}`, { status });

      const response = await call(readers[0], 'POST', `/${id}/feedback`, { isHelpful: true });

      expect(response.statusCode, response.body).toBe(400);
      expect(response.json().message).toContain('published');
      expect(await counts(id)).toEqual([0, 0]);
    });

    it('rejects a body without a boolean isHelpful', async () => {
      const { id } = await createArticle('Invalid feedback body', { status: 'published' });

      for (const body of [{}, { isHelpful: 'yes' }, { isHelpful: true, comment: 'x'.repeat(2001) }]) {
        expect((await call(readers[0], 'POST', `/${id}/feedback`, body)).statusCode).toBe(400);
      }
      expect(await counts(id)).toEqual([0, 0]);
    });

    it('requires sign-in and kb:read', async () => {
      const { id } = await createArticle('Feedback permissions', { status: 'published' });
      const outsider = await addUser('feedbackoutsider', null);

      expect((await call(null, 'POST', `/${id}/feedback`, { isHelpful: true })).statusCode).toBe(401);
      expect((await call(outsider, 'POST', `/${id}/feedback`, { isHelpful: true })).statusCode).toBe(403);
      expect(await counts(id)).toEqual([0, 0]);
    });
  });

  describe('version history', () => {
    const history = async (articleId: string, userId = readers[0]) => {
      const response = await call(userId, 'GET', `/${articleId}/history`);
      expect(response.statusCode, response.body).toBe(200);
      return response.json() as Array<Record<string, any>>;
    };

    it('records the creation of an article', async () => {
      const { id, version } = await createArticle('History of creation', { tags: ['vpn'] });

      const entries = await history(id);

      expect(version).toBe(1);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        article_id: id,
        version: 1,
        changed_by: adminId,
        changed_by_name: 'Admin',
        action: 'created',
        content_snapshot: '<p>First text</p>\n',
      });
      expect(entries[0].changes).toEqual({
        title: { from: null, to: 'History of creation' },
        content: { from: null, to: '<p>First text</p>\n' },
        type: { from: null, to: 'how_to' },
        status: { from: null, to: 'draft' },
        visibility: { from: null, to: 'internal' },
        tags: { from: null, to: ['vpn'] },
      });
    });

    it('increments the version and records who changed which fields, newest first', async () => {
      const { id } = await createArticle('History of updates', { tags: ['a'] });
      const other = await createArticle('Unrelated article');
      const editor = await addUser('editor', 'agent');

      const first = await call(editor, 'PUT', `/${id}`, {
        title: 'History of updates', // unchanged
        content: 'Second text',
        tags: ['a'], // unchanged
      });
      const second = await call(adminId, 'PUT', `/${id}`, { status: 'published', tags: ['a', 'b'] });

      expect(first.statusCode, first.body).toBe(200);
      expect(first.json().version).toBe(2);
      expect(second.json().version).toBe(3);
      const entries = await history(id);
      expect(entries.map((e) => [e.version, e.action, e.changed_by])).toEqual([
        [3, 'updated', adminId],
        [2, 'updated', editor],
        [1, 'created', adminId],
      ]);
      expect(entries[0].changes).toEqual({
        status: { from: 'draft', to: 'published' },
        tags: { from: ['a'], to: ['a', 'b'] },
      });
      expect(entries[1].changes).toEqual({ content: { from: '<p>First text</p>\n', to: '<p>Second text</p>\n' } });
      expect(entries[1].content_snapshot).toBe('<p>Second text</p>\n');
      expect(await history(other.id)).toHaveLength(1);
    });

    it('increments the version even when no value differs', async () => {
      const { id } = await createArticle('Saved without changes');

      const response = await call(adminId, 'PUT', `/${id}`, { content: 'First text' });

      expect(response.json().version).toBe(2);
      expect((await history(id))[0]).toMatchObject({ version: 2, action: 'updated', changes: {} });
    });

    it('gives concurrent updates their own version and an unbroken chain of changes', async () => {
      const { id } = await createArticle('Concurrent updates');

      const responses = await Promise.all(
        Array.from({ length: 10 }, (_, i) => call(adminId, 'PUT', `/${id}`, { content: `Edit ${i}` }))
      );

      expect(responses.map((r) => r.statusCode)).toEqual(responses.map(() => 200));
      const oldestFirst = (await history(id)).reverse();
      expect(oldestFirst.map((e) => e.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
      for (let i = 1; i < oldestFirst.length; i++) {
        expect(oldestFirst[i].changes.content.from).toBe(oldestFirst[i - 1].content_snapshot);
      }
    });

    it('does not add history or a version for votes, views or rejected updates', async () => {
      const { id } = await createArticle('Nothing else recorded', { status: 'published' });

      await call(readers[0], 'GET', `/${id}`);
      await call(readers[0], 'POST', `/${id}/feedback`, { isHelpful: true });
      expect((await call(adminId, 'PUT', `/${id}`, {})).statusCode).toBe(400);
      expect((await call(adminId, 'PUT', `/${missingId}`, { content: 'x' })).statusCode).toBe(404);

      expect(await history(id)).toHaveLength(1);
      expect((await q(`SELECT version FROM ${schema}.kb_articles WHERE id = $1`, [id]))[0].version).toBe(1);
      expect(await q(`SELECT 1 FROM ${schema}.kb_article_history WHERE article_id = $1`, [missingId])).toEqual([]);
    });

    it('returns 404 for an article that does not exist or was deleted', async () => {
      const { id } = await createArticle('Deleted article');
      expect((await call(adminId, 'DELETE', `/${id}`)).statusCode).toBe(204);

      for (const articleId of [id, missingId, 'not-a-uuid']) {
        const response = await call(readers[0], 'GET', `/${articleId}/history`);
        expect(response.statusCode, response.body).toBe(404);
        expect(response.json().message).toContain('Article');
      }
    });

    it('requires sign-in and kb:read', async () => {
      const { id } = await createArticle('History permissions');
      const outsider = await addUser('historyoutsider', null);

      expect((await call(null, 'GET', `/${id}/history`)).statusCode).toBe(401);
      expect((await call(outsider, 'GET', `/${id}/history`)).statusCode).toBe(403);
    });
  });
});
