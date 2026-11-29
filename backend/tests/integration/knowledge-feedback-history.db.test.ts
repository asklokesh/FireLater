import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp, generateTestToken, createAuthHeader } from '../helpers.js';

/**
 * Knowledge base feedback and version history against a real PostgreSQL database.
 *
 * Runs only when KB_DB_TEST_URL points at a database migrated with
 * `npm run migrate` (it creates and drops its own tenant); skipped otherwise.
 * Requests go through the real routes, permissions, validation and services.
 */
const DB_URL = process.env.KB_DB_TEST_URL;
if (DB_URL) process.env.DATABASE_URL = DB_URL;

type Method = 'GET' | 'POST' | 'PUT';
type Person = { id: string; token: string };

describe.skipIf(!DB_URL)('knowledge base feedback and history on PostgreSQL', () => {
  const slug = `kbdb${Date.now().toString(36)}`;
  const schema = `tenant_${slug}`;
  const missingId = '00000000-0000-4000-8000-000000000000';
  let pool: typeof import('../../src/config/database.js')['pool'];
  let tenantService: typeof import('../../src/services/tenant.js')['tenantService'];
  let app: FastifyInstance;
  let admin: Person;
  let editor: Person;
  let reader: Person;
  let outsider: Person;
  let voters: Person[];

  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;

  const call = async (who: Person, method: Method, url: string, payload?: object) => {
    const res = await app.inject({ method, url, payload, headers: createAuthHeader(who.token) });
    return { status: res.statusCode, body: res.json() };
  };

  const person = (id: string, email: string, roles: string[]): Person => ({
    id,
    token: generateTestToken(app, { userId: id, email, tenantSlug: slug, roles }),
  });

  const addUser = async (name: string, role?: string): Promise<Person> => {
    const email = `${name}@${slug}.test`;
    const [user] = await q(
      `INSERT INTO ${schema}.users (email, name, status) VALUES ($1, $2, 'active') RETURNING id`,
      [email, name]
    );
    if (role) {
      await q(
        `INSERT INTO ${schema}.user_roles (user_id, role_id)
         SELECT $1, id FROM ${schema}.roles WHERE name = $2`,
        [user.id, role]
      );
    }
    return person(user.id, email, role ? [role] : []);
  };

  const createArticle = async (title: string, extra: object = {}) => {
    const res = await call(admin, 'POST', '/v1/kb', { title, content: 'First text', ...extra });
    expect(res.status).toBe(201);
    return res.body;
  };

  /** The counts on the article next to the counts of the stored votes */
  const counts = async (articleId: string) =>
    (
      await q(
        `SELECT a.helpful_count, a.not_helpful_count,
           COUNT(f.id) FILTER (WHERE f.is_helpful)::int AS yes_votes,
           COUNT(f.id) FILTER (WHERE NOT f.is_helpful)::int AS no_votes
         FROM ${schema}.kb_articles a
         LEFT JOIN ${schema}.kb_article_feedback f ON f.article_id = a.id
         WHERE a.id = $1 GROUP BY a.id`,
        [articleId]
      )
    )[0];

  beforeAll(async () => {
    pool = (await import('../../src/config/database.js')).pool;
    tenantService = (await import('../../src/services/tenant.js')).tenantService;
    // The first tenant and admin account of a fresh install, made by the product's own code
    await tenantService.create({
      name: 'KB DB test',
      slug,
      adminEmail: `admin@${slug}.test`,
      adminName: 'Admin',
      adminPassword: 'Str0ng!Passw0rd#2026',
    });

    const { validationPlugin } = await import('../../src/middleware/validation.js');
    const errorHandlerPlugin = (await import('../../src/plugins/errorHandler.js')).default;
    const { registerAuditHooks } = await import('../../src/middleware/auditHooks.js');
    const knowledgeRoutes = (await import('../../src/routes/knowledge.js')).default;
    app = await createTestApp();
    await app.register(errorHandlerPlugin);
    await app.register(validationPlugin);
    registerAuditHooks(app);
    await app.register(knowledgeRoutes, { prefix: '/v1/kb' });
    await app.ready();

    const [first] = await q(`SELECT id, email FROM ${schema}.users LIMIT 1`);
    admin = person(first.id, first.email, ['admin']);
    editor = await addUser('Eddie', 'agent');
    reader = await addUser('Rita', 'requester');
    outsider = await addUser('Otto');
    voters = [];
    for (let i = 0; i < 8; i++) voters.push(await addUser(`Voter${i}`, 'requester'));
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    if (!pool) return;
    await tenantService.delete(slug).catch(() => undefined);
    await pool.end();
  });

  it('loads the article and the list, with the author, so the article page can open', async () => {
    const article = await createArticle('Open this article');
    const one = await call(reader, 'GET', `/v1/kb/${article.id}`);
    expect(one.status).toBe(200);
    expect(one.body.author).toMatchObject({ id: admin.id, name: 'Admin', avatar: null });
    const list = await call(reader, 'GET', '/v1/kb');
    expect(list.status).toBe(200);
    expect(list.body.data[0].author).toMatchObject({ id: admin.id, avatar: null });
  });

  describe('version history', () => {
    it('records the creation of an article', async () => {
      const article = await createArticle('Reset a password', { tags: ['login'] });
      expect(article.version).toBe(1);

      const { status, body } = await call(reader, 'GET', `/v1/kb/${article.id}/history`);
      expect(status).toBe(200);
      expect(body).toHaveLength(1);
      expect(body[0]).toMatchObject({
        article_id: article.id,
        version: 1,
        action: 'created',
        changed_by: admin.id,
        changed_by_name: 'Admin',
        content_snapshot: article.content,
      });
      expect(body[0].changes.title).toEqual({ old: null, new: 'Reset a password' });
      expect(body[0].changes.tags).toEqual({ old: null, new: ['login'] });
      expect(body[0].changes).not.toHaveProperty('summary');
      expect(body[0].changes).not.toHaveProperty('keywords');
    });

    it('increments the version on update and lists who changed which fields, newest first', async () => {
      const article = await createArticle('Connect to the VPN');
      // Read first, so a stale cached history would show
      await call(reader, 'GET', `/v1/kb/${article.id}/history`);

      const second = await call(editor, 'PUT', `/v1/kb/${article.id}`, {
        title: 'Connect to the new VPN',
        content: 'First text',
        status: 'published',
      });
      expect(second.status).toBe(200);
      expect(second.body.version).toBe(2);
      const third = await call(admin, 'PUT', `/v1/kb/${article.id}`, { content: 'Second text' });
      expect(third.body.version).toBe(3);

      const { body } = await call(reader, 'GET', `/v1/kb/${article.id}/history`);
      expect(body.map((e: { version: number }) => e.version)).toEqual([3, 2, 1]);
      expect(body.map((e: { action: string }) => e.action)).toEqual(['updated', 'updated', 'created']);
      expect(body[0]).toMatchObject({ changed_by: admin.id, content_snapshot: third.body.content });
      expect(Object.keys(body[0].changes)).toEqual(['content']);
      expect(body[0].changes.content).toEqual({ old: article.content, new: third.body.content });
      expect(body[1]).toMatchObject({ changed_by: editor.id, changed_by_name: 'Eddie' });
      // content was sent but is unchanged, so it is not listed
      expect(body[1].changes).toEqual({
        title: { old: 'Connect to the VPN', new: 'Connect to the new VPN' },
        status: { old: 'draft', new: 'published' },
      });
    });

    it('keeps versions and old values in sequence under concurrent updates', async () => {
      const article = await createArticle('Concurrent editing');
      const results = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          call(editor, 'PUT', `/v1/kb/${article.id}`, { summary: `edit ${i}` })
        )
      );
      expect(results.map((r) => r.status)).toEqual(Array(8).fill(200));

      const { body } = await call(reader, 'GET', `/v1/kb/${article.id}/history`);
      expect(body.map((e: { version: number }) => e.version)).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1]);
      for (let i = 0; i < 7; i++) {
        expect(body[i].changes.summary.old).toBe(body[i + 1].changes.summary.new);
        expect(Date.parse(body[i].created_at)).toBeGreaterThanOrEqual(Date.parse(body[i + 1].created_at));
      }
    });

    it('does not save an article change whose history entry cannot be written', async () => {
      const article = await createArticle('All or nothing');
      const before = await q(`SELECT COUNT(*)::int AS n FROM ${schema}.kb_articles`);
      await q(`ALTER TABLE ${schema}.kb_article_history ADD CONSTRAINT kb_test_block CHECK (false) NOT VALID`);
      try {
        const update = await call(admin, 'PUT', `/v1/kb/${article.id}`, { summary: 'lost' });
        expect(update.status).toBeGreaterThanOrEqual(400);
        const create = await call(admin, 'POST', '/v1/kb', { title: 'Never saved', content: 'x' });
        expect(create.status).toBeGreaterThanOrEqual(400);
      } finally {
        await q(`ALTER TABLE ${schema}.kb_article_history DROP CONSTRAINT kb_test_block`);
      }
      const [row] = await q(`SELECT summary, version FROM ${schema}.kb_articles WHERE id = $1`, [article.id]);
      expect(row).toEqual({ summary: null, version: 1 });
      expect(await q(`SELECT COUNT(*)::int AS n FROM ${schema}.kb_articles`)).toEqual(before);
    });

    it('returns 404 for an article that does not exist', async () => {
      for (const id of [missingId, 'not-an-id']) {
        expect((await call(reader, 'GET', `/v1/kb/${id}/history`)).status).toBe(404);
      }
      expect((await call(admin, 'PUT', `/v1/kb/${missingId}`, { summary: 'x' })).status).toBe(404);
    });

    it('needs kb:read', async () => {
      const article = await createArticle('Private history');
      expect((await call(outsider, 'GET', `/v1/kb/${article.id}/history`)).status).toBe(403);
    });
  });

  describe('feedback', () => {
    it('stores the vote and comment of the signed-in user', async () => {
      const article = await createArticle('Printer setup', { status: 'published' });
      // Read first, so a stale cached article would show
      await call(reader, 'GET', `/v1/kb/${article.id}`);

      const res = await call(reader, 'POST', `/v1/kb/${article.id}/feedback`, {
        isHelpful: true,
        comment: 'Worked for me',
        userId: admin.id,
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ is_helpful: true, helpful_count: 1, not_helpful_count: 0 });

      const rows = await q(
        `SELECT user_id, is_helpful, comment FROM ${schema}.kb_article_feedback WHERE article_id = $1`,
        [article.id]
      );
      expect(rows).toEqual([{ user_id: reader.id, is_helpful: true, comment: 'Worked for me' }]);
      const shown = await call(reader, 'GET', `/v1/kb/${article.id}`);
      expect(shown.body).toMatchObject({ helpful_count: 1, not_helpful_count: 0, version: 1 });
    });

    it('replaces an earlier vote and keeps the counts equal to the stored votes', async () => {
      const article = await createArticle('Email on a phone', { status: 'published' });
      const url = `/v1/kb/${article.id}/feedback`;
      await call(reader, 'POST', url, { isHelpful: true, comment: 'Good' });
      await call(editor, 'POST', url, { isHelpful: true });

      const again = await call(reader, 'POST', url, { isHelpful: false });
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({ is_helpful: false, comment: null });
      expect(await counts(article.id)).toEqual({
        helpful_count: 1, not_helpful_count: 1, yes_votes: 1, no_votes: 1,
      });
    });

    it('keeps the counts right when votes arrive at the same time', async () => {
      const article = await createArticle('Busy article', { status: 'published' });
      const url = `/v1/kb/${article.id}/feedback`;
      const results = await Promise.all([
        ...voters.map((v, i) => call(v, 'POST', url, { isHelpful: i % 2 === 0 })),
        // The same user voting twice at once
        call(reader, 'POST', url, { isHelpful: true }),
        call(reader, 'POST', url, { isHelpful: true }),
      ]);
      expect(results.map((r) => r.status)).toEqual(Array(10).fill(200));
      expect(await counts(article.id)).toEqual({
        helpful_count: 5, not_helpful_count: 4, yes_votes: 5, no_votes: 4,
      });
    });

    it('returns 404 for an article that does not exist', async () => {
      for (const id of [missingId, 'not-an-id']) {
        const res = await call(reader, 'POST', `/v1/kb/${id}/feedback`, { isHelpful: true });
        expect(res.status).toBe(404);
        expect(res.body.message).toContain('Article');
      }
    });

    it.each(['draft', 'archived'])('rejects feedback on a %s article with 400', async (state) => {
      const article = await createArticle(`Unpublished ${state}`, { status: state });
      const res = await call(reader, 'POST', `/v1/kb/${article.id}/feedback`, { isHelpful: true });
      expect(res.status).toBe(400);
      expect(await counts(article.id)).toEqual({
        helpful_count: 0, not_helpful_count: 0, yes_votes: 0, no_votes: 0,
      });
    });

    it('rejects a body without a boolean vote, and a user without kb:read', async () => {
      const article = await createArticle('Validation', { status: 'published' });
      const url = `/v1/kb/${article.id}/feedback`;
      for (const body of [{}, { isHelpful: 'yes' }, { isHelpful: true, comment: 'x'.repeat(2001) }]) {
        expect((await call(reader, 'POST', url, body)).status).toBe(400);
      }
      expect((await call(outsider, 'POST', url, { isHelpful: true })).status).toBe(403);
      expect((await counts(article.id)).yes_votes).toBe(0);
    });
  });
});
