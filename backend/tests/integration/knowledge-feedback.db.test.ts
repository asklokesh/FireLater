import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';

/**
 * Knowledge base feedback and version history through the real routes against PostgreSQL.
 *
 * Runs only when KB_DB_TEST_URL points at a database migrated with `npm run migrate`
 * (it creates and drops its own tenant); skipped otherwise.
 * Covers what mocked tests cannot: the SQL itself, and counts and versions under concurrency.
 */
const DB_URL = process.env.KB_DB_TEST_URL;
if (DB_URL) process.env.DATABASE_URL = DB_URL;

type Services = {
  pool: typeof import('../../src/config/database.js')['pool'];
  tenantService: typeof import('../../src/services/tenant.js')['tenantService'];
};

interface User {
  id: string;
  token: string;
}

const MISSING_ID = '00000000-0000-4000-8000-000000000000';

describe.skipIf(!DB_URL)('knowledge base feedback and history on PostgreSQL', () => {
  const slug = `kbdb${Date.now().toString(36)}`;
  const schema = `tenant_${slug}`;
  let s: Services;
  let app: FastifyInstance;
  let admin: User;
  let agent: User;
  let requester: User;
  let nobody: User;
  let seq = 0;

  const q = async (sql: string, params: unknown[] = []) => (await s.pool.query(sql, params)).rows;

  const makeUser = async (role: string | null): Promise<User> => {
    const email = `u${++seq}@${slug}.test`;
    const [{ id }] = await q(
      `INSERT INTO ${schema}.users (email, name, status) VALUES ($1, $2, 'active') RETURNING id`,
      [email, `User ${seq}`]
    );
    if (role) {
      await q(
        `INSERT INTO ${schema}.user_roles (user_id, role_id) SELECT $1, id FROM ${schema}.roles WHERE name = $2`,
        [id, role]
      );
    }
    return { id, token: app.jwt.sign({ userId: id, email, tenantSlug: slug, roles: role ? [role] : [] }) };
  };

  const call = async (user: User, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => {
    const res = await app.inject({ method, url, payload, headers: { authorization: `Bearer ${user.token}` } });
    return { status: res.statusCode, body: res.json() };
  };

  const createArticle = async (status = 'published', user: User = admin) => {
    const res = await call(user, 'POST', '/v1/kb', {
      title: `Reset a password ${++seq}`,
      content: 'Open the portal.',
      status,
    });
    expect(res.status).toBe(201);
    return res.body as { id: string; version: number };
  };

  const vote = (user: User, articleId: string, isHelpful: boolean, comment?: string) =>
    call(user, 'POST', `/v1/kb/${articleId}/feedback`, { isHelpful, comment });

  const votes = (articleId: string) =>
    q(
      `SELECT user_id, is_helpful, comment FROM ${schema}.kb_article_feedback WHERE article_id = $1 ORDER BY user_id`,
      [articleId]
    );

  /** The stored counters next to what the stored votes add up to. */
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

  const history = async (articleId: string, user: User = admin) => {
    const res = await call(user, 'GET', `/v1/kb/${articleId}/history`);
    expect(res.status).toBe(200);
    return res.body as Array<Record<string, any>>;
  };

  beforeAll(async () => {
    s = {
      pool: (await import('../../src/config/database.js')).pool,
      tenantService: (await import('../../src/services/tenant.js')).tenantService,
    };
    // The first tenant and its first account, created the way registration creates them.
    await s.tenantService.create({
      name: 'KB DB test',
      slug,
      adminEmail: `admin@${slug}.test`,
      adminName: 'Admin',
      adminPassword: 'Str0ng!Passw0rd#2026',
    });

    app = Fastify();
    await app.register(jwt, { secret: 'test-jwt-secret-for-testing-only-at-least-32-chars' });
    await app.register((await import('../../src/plugins/errorHandler.js')).default);
    await app.register((await import('../../src/middleware/validation.js')).validationPlugin);
    await app.register((await import('../../src/routes/knowledge.js')).default, { prefix: '/v1/kb' });
    await app.ready();

    const [{ id }] = await q(`SELECT id FROM ${schema}.users LIMIT 1`);
    admin = { id, token: app.jwt.sign({ userId: id, email: `admin@${slug}.test`, tenantSlug: slug, roles: ['admin'] }) };
    agent = await makeUser('agent');
    requester = await makeUser('requester');
    nobody = await makeUser(null);
  });

  afterAll(async () => {
    if (!s) return;
    await app?.close();
    await s.tenantService.delete(slug).catch(() => undefined);
    await s.pool.end();
  });

  describe('feedback', () => {
    it('stores the vote and comment for the signed-in user (kb:read is enough)', async () => {
      const article = await createArticle();
      const res = await vote(requester, article.id, true, 'Solved it');

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        article_id: article.id,
        user_id: requester.id,
        is_helpful: true,
        comment: 'Solved it',
        helpful_count: 1,
        not_helpful_count: 0,
      });
      expect(await votes(article.id)).toEqual([{ user_id: requester.id, is_helpful: true, comment: 'Solved it' }]);
    });

    it('a second vote replaces the first, comment included, and the counts follow', async () => {
      const article = await createArticle();
      await vote(requester, article.id, true, 'Solved it');
      await vote(agent, article.id, true);

      const res = await vote(requester, article.id, false);

      expect(res.status).toBe(200);
      expect((await votes(article.id)).filter((v) => v.user_id === requester.id)).toEqual([
        { user_id: requester.id, is_helpful: false, comment: null },
      ]);
      expect(await counts(article.id)).toEqual({ helpful: 1, not_helpful: 1, stored_helpful: 1, stored_not_helpful: 1 });
    });

    it('the article read after a vote shows the new counts', async () => {
      const article = await createArticle();
      await call(requester, 'GET', `/v1/kb/${article.id}`); // fills the cache
      await vote(requester, article.id, false);

      const res = await call(requester, 'GET', `/v1/kb/${article.id}`);

      expect(res.body).toMatchObject({ helpful_count: 0, not_helpful_count: 1 });
    });

    it('the article list loads with author details on a real tenant', async () => {
      await createArticle();

      const res = await call(requester, 'GET', '/v1/kb');

      expect(res.status).toBe(200);
      expect(res.body.data[0].author).toHaveProperty('avatar', null);
    });

    it('a vote is not an edit: version, updated_at and history stay as they were', async () => {
      const article = await createArticle();
      const read = () => q(`SELECT version, updated_at FROM ${schema}.kb_articles WHERE id = $1`, [article.id]);
      const before = await read();

      await vote(requester, article.id, true);

      expect(await read()).toEqual(before);
      expect(await history(article.id)).toHaveLength(1);
    });

    it('counts equal the stored votes after concurrent votes', async () => {
      const article = await createArticle();
      const voters = await Promise.all(Array.from({ length: 12 }, () => makeUser('requester')));

      const results = await Promise.all([
        ...voters.map((u, i) => vote(u, article.id, i % 3 !== 0)),
        ...voters.map((u, i) => vote(u, article.id, i % 2 === 0)),
      ]);

      expect(results.map((r) => r.status)).toEqual(results.map(() => 200));
      const c = await counts(article.id);
      expect(c.stored_helpful + c.stored_not_helpful).toBe(12);
      expect([c.helpful, c.not_helpful]).toEqual([c.stored_helpful, c.stored_not_helpful]);
    });

    it('answers 404 for an article that does not exist', async () => {
      const res = await vote(requester, MISSING_ID, true);

      expect(res.status).toBe(404);
      expect(res.body.message).toContain('Article');
      expect(await votes(MISSING_ID)).toEqual([]);
    });

    it.each(['draft', 'archived'])('rejects feedback on a %s article with 400', async (status) => {
      const article = await createArticle(status);

      const res = await vote(requester, article.id, true);

      expect(res.status).toBe(400);
      expect(res.body.message).toContain('published');
      expect(await votes(article.id)).toEqual([]);
      expect(await counts(article.id)).toMatchObject({ helpful: 0, not_helpful: 0 });
    });

    it('rejects a malformed body or article id with 400', async () => {
      const article = await createArticle();
      const url = `/v1/kb/${article.id}/feedback`;

      expect((await call(requester, 'POST', url, {})).status).toBe(400);
      expect((await call(requester, 'POST', url, { isHelpful: 'yes' })).status).toBe(400);
      expect((await call(requester, 'POST', url, { isHelpful: true, comment: 'x'.repeat(2001) })).status).toBe(400);
      expect((await vote(requester, 'not-a-uuid', true)).status).toBe(400);
      expect(await votes(article.id)).toEqual([]);
    });

    it('requires kb:read', async () => {
      const article = await createArticle();

      expect((await vote(nobody, article.id, true)).status).toBe(403);
      expect(await votes(article.id)).toEqual([]);
    });
  });

  describe('version history', () => {
    it('creating an article writes version 1 with the author and the fields set', async () => {
      const article = await createArticle('draft', agent);

      const entries = await history(article.id);

      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        article_id: article.id,
        version: 1,
        changed_by: agent.id,
        changed_by_name: expect.stringMatching(/^User /),
        action: 'created',
        content_snapshot: expect.stringContaining('Open the portal.'),
      });
      expect(Object.keys(entries[0].changes).sort()).toEqual(['content', 'status', 'title', 'type', 'visibility']);
      expect(entries[0].changes.status).toEqual({ from: null, to: 'draft' });
    });

    it('updating increments the version and records the editor and only what changed', async () => {
      const article = await createArticle('draft');

      const res = await call(agent, 'PUT', `/v1/kb/${article.id}`, {
        title: 'Reset a forgotten password',
        status: 'draft', // sent, but unchanged
        tags: ['password'],
      });

      expect(res.status).toBe(200);
      expect(res.body.version).toBe(2);
      const [latest] = await history(article.id);
      expect(latest).toMatchObject({ version: 2, changed_by: agent.id, action: 'updated' });
      expect(Object.keys(latest.changes).sort()).toEqual(['tags', 'title']);
      expect(latest.changes.title.from).toMatch(/^Reset a password /);
      expect(latest.changes.title.to).toBe('Reset a forgotten password');
      expect(latest.changes.tags).toEqual({ from: [], to: ['password'] });
    });

    it('returns only that article, newest first, including entries added after an earlier read', async () => {
      const article = await createArticle();
      const other = await createArticle();
      await call(admin, 'PUT', `/v1/kb/${article.id}`, { summary: 'one' });
      expect(await history(article.id, requester)).toHaveLength(2);
      await call(admin, 'PUT', `/v1/kb/${article.id}`, { content: 'Use the new portal.' });
      await call(admin, 'PUT', `/v1/kb/${other.id}`, { summary: 'other' });

      const entries = await history(article.id, requester);

      expect(entries.map((e) => e.version)).toEqual([3, 2, 1]);
      expect(entries.every((e) => e.article_id === article.id)).toBe(true);
      expect(entries[0].content_snapshot).toContain('Use the new portal.');
      expect(entries[0].changes.content.from).toContain('Open the portal.');
      const times = entries.map((e) => Date.parse(e.created_at));
      expect(times).toEqual([...times].sort((a, b) => b - a));
    });

    it('concurrent updates get consecutive versions and each records the value it replaced', async () => {
      const article = await createArticle();

      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) => call(admin, 'PUT', `/v1/kb/${article.id}`, { summary: `edit ${i}` }))
      );

      expect(results.map((r) => r.status)).toEqual(results.map(() => 200));
      const oldestFirst = (await history(article.id)).reverse();
      expect(oldestFirst.map((e) => e.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
      for (let i = 2; i < oldestFirst.length; i++) {
        expect(oldestFirst[i].changes.summary.from).toBe(oldestFirst[i - 1].changes.summary.to);
      }
    });

    it('a rejected update writes no entry and keeps the version', async () => {
      const article = await createArticle();

      expect((await call(admin, 'PUT', `/v1/kb/${article.id}`, {})).status).toBe(400);
      expect((await call(admin, 'PUT', `/v1/kb/${MISSING_ID}`, { summary: 'x' })).status).toBe(404);

      expect(await history(article.id)).toHaveLength(1);
      const [{ n }] = await q(`SELECT COUNT(*)::int AS n FROM ${schema}.kb_article_history WHERE article_id = $1`, [MISSING_ID]);
      expect(n).toBe(0);
    });

    it('answers 404 for an article that does not exist and 403 without kb:read', async () => {
      const article = await createArticle();

      expect((await call(requester, 'GET', `/v1/kb/${MISSING_ID}/history`)).status).toBe(404);
      expect((await call(nobody, 'GET', `/v1/kb/${article.id}/history`)).status).toBe(403);
      expect((await call(requester, 'GET', '/v1/kb/not-a-uuid/history')).status).toBe(400);
    });
  });
});
