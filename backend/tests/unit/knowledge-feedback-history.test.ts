import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';

/**
 * Knowledge base feedback and version history: the HTTP contract and the queries
 * behind it, with the database mocked. What the SQL does (one vote per user,
 * counters, history contents, concurrency) is covered against PostgreSQL in
 * tests/integration/knowledge-feedback-history.db.test.ts.
 */
const db = vi.hoisted(() => ({
  query: vi.fn(),
  clientQuery: vi.fn(),
  release: vi.fn(),
  permissions: [] as string[],
}));

vi.mock('../../src/config/database.js', () => ({
  pool: {
    query: db.query,
    connect: vi.fn(async () => ({ query: db.clientQuery, release: db.release })),
  },
}));

vi.mock('../../src/services/auth.js', () => ({
  authService: {
    getCachedPermissions: vi.fn(async () => db.permissions),
    getUserPermissions: vi.fn(async () => db.permissions),
    cacheUserPermissions: vi.fn(),
  },
}));

import knowledgeRoutes from '../../src/routes/knowledge.js';
import { validationPlugin } from '../../src/middleware/validation.js';
import { cacheService } from '../../src/utils/cache.js';
import { redis } from '../../src/config/redis.js';
import { createTestApp, generateTestToken, createAuthHeader } from '../helpers.js';

const ARTICLE = '4f1b3b3e-8f52-4c53-9d0e-0d5c3b1f0a11';
const USER = '9a6f0c7e-1d2b-4a3c-8e5f-6b7a8c9d0e1f';

/** Answer the feedback transaction for an article in the given state (null: no such article). */
function mockArticle(status: string | null) {
  db.clientQuery.mockImplementation(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('SELECT status')) return { rows: status ? [{ status }] : [] };
    if (sql.includes('INSERT INTO')) {
      const [article_id, user_id, is_helpful, comment] = params;
      return { rows: [{ id: 'vote-1', article_id, user_id, is_helpful, comment }] };
    }
    if (sql.includes('UPDATE')) return { rows: [{ helpful_count: 1, not_helpful_count: 0 }] };
    return { rows: [] };
  });
}

const statements = () => db.clientQuery.mock.calls.map((call) => String(call[0]).trim());

describe('Knowledge base feedback and history routes', () => {
  let app: FastifyInstance;
  let headers: { authorization: string };

  beforeAll(async () => {
    app = await createTestApp();
    await app.register(validationPlugin);
    await app.register(knowledgeRoutes, { prefix: '/v1/kb' });
    await app.ready();
    headers = createAuthHeader(
      generateTestToken(app, { userId: USER, email: 'r@acme.test', tenantSlug: 'acme', roles: ['requester'] })
    );
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    db.query.mockReset();
    db.clientQuery.mockReset();
    db.release.mockReset();
    db.permissions = ['kb:read'];
    await redis.flushdb();
  });

  const vote = (payload: unknown, articleId = ARTICLE) =>
    app.inject({ method: 'POST', url: `/v1/kb/${articleId}/feedback`, headers, payload: payload as object });
  const history = (articleId = ARTICLE) =>
    app.inject({ method: 'GET', url: `/v1/kb/${articleId}/history`, headers });

  describe('POST /v1/kb/:articleId/feedback', () => {
    it('stores the vote and comment for the signed-in user and returns the counters', async () => {
      mockArticle('published');
      const invalidate = vi.spyOn(cacheService, 'invalidateTenant');

      const res = await vote({ isHelpful: true, comment: 'Solved it' });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        article_id: ARTICLE,
        user_id: USER,
        is_helpful: true,
        comment: 'Solved it',
        helpful_count: 1,
        not_helpful_count: 0,
      });
      const insert = db.clientQuery.mock.calls.find((call) => call[0].includes('INSERT INTO'))!;
      expect(insert[0]).toContain('tenant_acme.kb_article_feedback');
      expect(insert[0]).toContain('ON CONFLICT (article_id, user_id) DO UPDATE');
      expect(insert[1]).toEqual([ARTICLE, USER, true, 'Solved it']);
      expect(invalidate).toHaveBeenCalledWith('acme', 'kb');
      invalidate.mockRestore();
    });

    it('locks the article, saves and recounts inside one transaction', async () => {
      mockArticle('published');

      await vote({ isHelpful: false });

      const run = statements();
      expect(run).toHaveLength(5);
      expect(run[0]).toBe('BEGIN');
      expect(run[1]).toContain('FOR NO KEY UPDATE');
      expect(run[2]).toContain('INSERT INTO');
      expect(run[3]).toContain('SET (helpful_count, not_helpful_count)');
      expect(run[4]).toBe('COMMIT');
      expect(db.release).toHaveBeenCalledTimes(1);
    });

    it('stores a vote without a comment as a null comment', async () => {
      mockArticle('published');

      const res = await vote({ isHelpful: false });

      expect(res.statusCode).toBe(200);
      expect(res.json().comment).toBeNull();
    });

    it('returns 404 for an article that does not exist', async () => {
      mockArticle(null);

      const res = await vote({ isHelpful: true });

      expect(res.statusCode).toBe(404);
      expect(res.json().message).toContain('Article');
      expect(statements()).toContain('ROLLBACK');
      expect(statements().some((sql) => sql.includes('INSERT INTO'))).toBe(false);
      expect(db.release).toHaveBeenCalledTimes(1);
    });

    it('returns 404 for an id that is not a UUID without querying the database', async () => {
      const res = await vote({ isHelpful: true }, 'no-such-article');

      expect(res.statusCode).toBe(404);
      expect(res.json().message).toContain('Article');
      expect(db.clientQuery).not.toHaveBeenCalled();
    });

    it.each(['draft', 'archived', 'review'])('rejects feedback on a %s article with 400', async (status) => {
      mockArticle(status);

      const res = await vote({ isHelpful: true });

      expect(res.statusCode).toBe(400);
      expect(res.json().message).toContain('published');
      expect(statements()).toContain('ROLLBACK');
      expect(statements().some((sql) => sql.includes('INSERT INTO'))).toBe(false);
    });

    it.each([
      ['isHelpful is missing', {}],
      ['isHelpful is not a boolean', { isHelpful: 'yes' }],
      ['the comment is too long', { isHelpful: true, comment: 'x'.repeat(2001) }],
    ])('rejects a body where %s with 400', async (_name, payload) => {
      const res = await vote(payload);

      expect(res.statusCode).toBe(400);
      expect(db.clientQuery).not.toHaveBeenCalled();
    });

    it('requires kb:read', async () => {
      db.permissions = [];

      const res = await vote({ isHelpful: true });

      expect(res.statusCode).toBe(403);
      expect(db.clientQuery).not.toHaveBeenCalled();
    });

    it('requires a signed-in user', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `/v1/kb/${ARTICLE}/feedback`,
        payload: { isHelpful: true },
      });

      expect(res.statusCode).toBe(401);
    });
  });

  describe('GET /v1/kb/:articleId/history', () => {
    it('returns the entries of the article as an array, newest first', async () => {
      const rows = [
        { id: 'h2', article_id: ARTICLE, version: 2, action: 'updated', changed_by_name: 'Ada' },
        { id: 'h1', article_id: ARTICLE, version: 1, action: 'created', changed_by_name: 'Ada' },
      ];
      db.query.mockResolvedValueOnce({ rows: [{ id: ARTICLE }] }).mockResolvedValueOnce({ rows });

      const res = await history();

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(rows);
      const [sql, params] = db.query.mock.calls[1];
      expect(sql).toContain('tenant_acme.kb_article_history');
      expect(sql).toContain('WHERE h.article_id = $1');
      expect(sql).toContain('ORDER BY h.version DESC, h.created_at DESC');
      expect(params).toEqual([ARTICLE]);
    });

    it('returns 404 for an article that does not exist', async () => {
      db.query.mockResolvedValueOnce({ rows: [] });

      const res = await history();

      expect(res.statusCode).toBe(404);
      expect(res.json().message).toContain('Article');
    });

    it('returns 404 for an id that is not a UUID without querying the database', async () => {
      const res = await history('no-such-article');

      expect(res.statusCode).toBe(404);
      expect(res.json().message).toContain('Article');
      expect(db.query).not.toHaveBeenCalled();
    });

    it('requires kb:read', async () => {
      db.permissions = [];

      const res = await history();

      expect(res.statusCode).toBe(403);
      expect(db.query).not.toHaveBeenCalled();
    });
  });

  describe('history written on create and update', () => {
    beforeEach(() => {
      db.permissions = ['kb:read', 'kb:create', 'kb:update'];
    });

    it('creates the article and its history entry in one statement, by the signed-in user', async () => {
      db.query
        .mockResolvedValueOnce({ rows: [{ current_value: 1 }] })
        .mockResolvedValueOnce({ rows: [{ id: ARTICLE }] });

      const res = await app.inject({
        method: 'POST',
        url: '/v1/kb',
        headers,
        payload: { title: 'Reset a password', content: 'Steps' },
      });

      expect(res.statusCode).toBe(201);
      const [sql, params] = db.query.mock.calls[1];
      expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
      expect(sql).toContain("'created'");
      expect(params[9]).toBe(USER);
      expect(params[14]).toEqual(expect.arrayContaining(['title', 'content', 'status']));
    });

    it('increments the version and records the signed-in user and the edited columns', async () => {
      db.query.mockResolvedValueOnce({ rows: [{ id: ARTICLE, version: 2 }] });

      const res = await app.inject({
        method: 'PUT',
        url: `/v1/kb/${ARTICLE}`,
        headers,
        payload: { title: 'Reset your password', categoryId: ARTICLE },
      });

      expect(res.statusCode).toBe(200);
      const [sql, params] = db.query.mock.calls[0];
      expect(sql).toContain('version = COALESCE(a.version, 1) + 1');
      expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
      expect(sql).toContain("'updated'");
      expect(params).toEqual(['Reset your password', ARTICLE, ARTICLE, USER, ['title', 'category_id']]);
    });
  });
});
