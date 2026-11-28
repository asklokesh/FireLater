import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';

/**
 * Routes and service for article feedback and version history, with the database
 * mocked (runs everywhere). The SQL itself is exercised against PostgreSQL in
 * tests/integration/knowledge-feedback-history.db.test.ts.
 */
const USER_ID = '11111111-1111-4111-8111-111111111111';
const ARTICLE_ID = '22222222-2222-4222-8222-222222222222';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  clientQuery: vi.fn(),
  release: vi.fn(),
  invalidateTenant: vi.fn(),
  permissions: [] as string[],
}));

vi.mock('../../src/config/database.js', () => ({
  pool: {
    query: mocks.query,
    connect: async () => ({ query: mocks.clientQuery, release: mocks.release }),
  },
}));

vi.mock('../../src/services/tenant.js', () => ({
  tenantService: { getSchemaName: (slug: string) => `tenant_${slug}` },
}));

vi.mock('../../src/utils/cache.js', () => ({
  cacheService: {
    getOrSet: vi.fn(async (_key: string, fetcher: () => Promise<unknown>) => fetcher()),
    invalidateTenant: mocks.invalidateTenant,
  },
}));

// Lets every request through as one user and notes which permission the route asked for.
vi.mock('../../src/middleware/auth.js', () => ({
  requirePermission: (permission: string) => async (request: { user?: unknown }) => {
    mocks.permissions.push(permission);
    request.user = { userId: USER_ID, tenantSlug: 'acme', roles: [] };
  },
}));

import knowledgeRoutes from '../../src/routes/knowledge.js';
import { validationPlugin } from '../../src/middleware/validation.js';
import { errorHandlerPlugin } from '../../src/plugins/errorHandler.js';

describe('knowledge base feedback and history', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = Fastify();
    await app.register(validationPlugin);
    await app.register(errorHandlerPlugin);
    await app.register(knowledgeRoutes, { prefix: '/v1/kb' });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    mocks.query.mockReset();
    mocks.clientQuery.mockReset();
    mocks.release.mockReset();
    mocks.invalidateTenant.mockReset().mockResolvedValue(0);
    mocks.permissions.length = 0;
  });

  /** Answer the transaction's statements; `status` null means the article does not exist. */
  function articleWithStatus(status: string | null) {
    mocks.clientQuery.mockImplementation(async (sql: string, params: unknown[]) => {
      if (sql.includes('SELECT status')) return { rows: status ? [{ status }] : [] };
      if (sql.includes('INSERT INTO')) {
        const [article_id, user_id, is_helpful, comment] = params;
        return { rows: [{ id: 'fb-1', article_id, user_id, is_helpful, comment }] };
      }
      if (sql.includes('UPDATE')) return { rows: [{ helpful_count: 1, not_helpful_count: 0 }] };
      return { rows: [] };
    });
  }

  const statements = () => mocks.clientQuery.mock.calls.map((c) => String(c[0]).trim());

  const sendFeedback = (payload: object, articleId = ARTICLE_ID) =>
    app.inject({ method: 'POST', url: `/v1/kb/${articleId}/feedback`, payload });

  describe('POST /v1/kb/:articleId/feedback', () => {
    it('stores the vote and comment for the signed-in user and returns the counts', async () => {
      articleWithStatus('published');

      const res = await sendFeedback({ isHelpful: true, comment: 'Solved it' });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        article_id: ARTICLE_ID,
        user_id: USER_ID,
        is_helpful: true,
        comment: 'Solved it',
        helpful_count: 1,
        not_helpful_count: 0,
      });
      expect(mocks.permissions).toEqual(['kb:read']);
      expect(mocks.invalidateTenant).toHaveBeenCalledWith('acme', 'kb');
    });

    it('replaces an earlier vote and recounts inside one transaction, with the article locked', async () => {
      articleWithStatus('published');

      await sendFeedback({ isHelpful: false });

      const sql = statements();
      expect(sql[0]).toBe('BEGIN');
      expect(sql[1]).toContain('FOR NO KEY UPDATE');
      expect(sql[2]).toContain('ON CONFLICT (article_id, user_id)');
      expect(sql[2]).toContain('DO UPDATE SET is_helpful = EXCLUDED.is_helpful, comment = EXCLUDED.comment');
      expect(sql[3]).toContain('COUNT(*) FILTER (WHERE NOT is_helpful)');
      expect(sql[4]).toBe('COMMIT');
      expect(mocks.clientQuery.mock.calls[2][1]).toEqual([ARTICLE_ID, USER_ID, false, null]);
      expect(mocks.release).toHaveBeenCalledTimes(1);
    });

    it('returns 404 for an article that does not exist', async () => {
      articleWithStatus(null);

      const res = await sendFeedback({ isHelpful: true });

      expect(res.statusCode).toBe(404);
      expect(res.json().message).toContain('Article');
      expect(statements().some((s) => s.startsWith('INSERT'))).toBe(false);
      expect(statements().at(-1)).toBe('ROLLBACK');
      expect(mocks.release).toHaveBeenCalledTimes(1);
    });

    it('returns 404 for an id that is not a UUID without querying', async () => {
      const res = await sendFeedback({ isHelpful: true }, 'nope');

      expect(res.statusCode).toBe(404);
      expect(res.json().message).toContain('Article');
      expect(mocks.clientQuery).not.toHaveBeenCalled();
    });

    it.each(['draft', 'review', 'archived'])('rejects a %s article with 400', async (status) => {
      articleWithStatus(status);

      const res = await sendFeedback({ isHelpful: true });

      expect(res.statusCode).toBe(400);
      expect(res.json().message).toContain('published');
      expect(statements().some((s) => s.startsWith('INSERT'))).toBe(false);
      expect(statements().at(-1)).toBe('ROLLBACK');
    });

    it.each([
      ['no vote', {}],
      ['a vote that is not a boolean', { isHelpful: 'yes' }],
      ['a comment over 2000 characters', { isHelpful: true, comment: 'x'.repeat(2001) }],
    ])('rejects %s with 400', async (_name, payload) => {
      const res = await sendFeedback(payload);

      expect(res.statusCode).toBe(400);
      expect(mocks.clientQuery).not.toHaveBeenCalled();
    });
  });

  describe('GET /v1/kb/:articleId/history', () => {
    const get = (articleId = ARTICLE_ID) =>
      app.inject({ method: 'GET', url: `/v1/kb/${articleId}/history` });

    it('returns the entries of the article as an array, ordered newest first', async () => {
      const entries = [
        { id: 'h2', version: 2, action: 'updated', changed_by_name: 'Ada' },
        { id: 'h1', version: 1, action: 'created', changed_by_name: 'Ada' },
      ];
      mocks.query
        .mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID }] })
        .mockResolvedValueOnce({ rows: entries });

      const res = await get();

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(entries);
      expect(mocks.permissions).toEqual(['kb:read']);
      expect(mocks.query.mock.calls[1][0]).toContain('ORDER BY h.version DESC, h.created_at DESC');
      expect(mocks.query.mock.calls[1][1]).toEqual([ARTICLE_ID]);
    });

    it('returns 404 for an article that does not exist', async () => {
      mocks.query.mockResolvedValueOnce({ rows: [] });

      const res = await get();

      expect(res.statusCode).toBe(404);
      expect(res.json().message).toContain('Article');
    });
  });

  describe('DELETE /v1/kb/:articleId', () => {
    const remove = () => app.inject({ method: 'DELETE', url: `/v1/kb/${ARTICLE_ID}` });
    // pg answers a query of several statements with one result per statement
    const results = (deleted: object[]) => [{ rows: deleted }, { rows: [] }, { rows: [] }];

    it('deletes the article first, then its votes and history, in one query', async () => {
      mocks.query.mockResolvedValueOnce(results([{ article_number: 'KB000001' }]));

      const res = await remove();

      expect(res.statusCode).toBe(204);
      expect(mocks.query).toHaveBeenCalledTimes(1);
      const statements = String(mocks.query.mock.calls[0][0]).split(';').map((s) => s.trim());
      expect(statements).toEqual([
        `DELETE FROM tenant_acme.kb_articles WHERE id = '${ARTICLE_ID}' RETURNING article_number`,
        `DELETE FROM tenant_acme.kb_article_feedback WHERE article_id = '${ARTICLE_ID}'`,
        `DELETE FROM tenant_acme.kb_article_history WHERE article_id = '${ARTICLE_ID}'`,
      ]);
    });

    it('returns 404 when no article was deleted', async () => {
      mocks.query.mockResolvedValueOnce(results([]));

      expect((await remove()).statusCode).toBe(404);
    });
  });

  describe('history writes', () => {
    it('creating an article writes a history entry in the same statement', async () => {
      mocks.query
        .mockResolvedValueOnce({ rows: [{ current_value: 1 }] })
        .mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID, version: 1 }] });

      const res = await app.inject({
        method: 'POST',
        url: '/v1/kb',
        payload: { title: 'Reset a password', content: 'Steps' },
      });

      expect(res.statusCode).toBe(201);
      const [sql, params] = mocks.query.mock.calls[1];
      expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
      expect(sql).toContain("'created'");
      expect(params[9]).toBe(USER_ID);
    });

    it('updating an article increments the version and records the user', async () => {
      mocks.query.mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID, version: 2 }] });

      const res = await app.inject({
        method: 'PUT',
        url: `/v1/kb/${ARTICLE_ID}`,
        payload: { title: 'Reset a password' },
      });

      expect(res.statusCode).toBe(200);
      const [sql, params] = mocks.query.mock.calls[0];
      expect(sql).toContain('version = COALESCE(a.version, 1) + 1');
      expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
      expect(sql).toContain("'updated'");
      expect(params.slice(0, 3)).toEqual(['Reset a password', ARTICLE_ID, USER_ID]);
    });
  });
});
