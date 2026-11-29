import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';

/**
 * Knowledge base feedback and version history: the real routes, validation,
 * error handler and service over a mocked database. The SQL itself is exercised
 * in tests/integration/knowledge-feedback.db.test.ts.
 */
const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  connect: vi.fn(),
  clientQuery: vi.fn(),
  release: vi.fn(),
  permissions: [] as string[],
}));

vi.mock('../../src/config/database.js', () => ({
  pool: { query: mocks.query, connect: mocks.connect },
}));

// Signs every request in as the same user and records the permission each route asks for
vi.mock('../../src/middleware/auth.js', () => ({
  requirePermission: (permission: string) => async (request: { user?: unknown }) => {
    mocks.permissions.push(permission);
    request.user = {
      userId: '11111111-1111-4111-8111-111111111111',
      tenantSlug: 'acme',
      roles: ['requester'],
    };
  },
}));

import errorHandlerPlugin from '../../src/plugins/errorHandler.js';
import { validationPlugin } from '../../src/middleware/validation.js';
import knowledgeRoutes from '../../src/routes/knowledge.js';
import { cacheService } from '../../src/utils/cache.js';

const USER = '11111111-1111-4111-8111-111111111111';
const ARTICLE = '22222222-2222-4222-8222-222222222222';

describe('Knowledge base feedback and history', () => {
  let app: FastifyInstance;
  let status: string | null;

  const clientSql = () => mocks.clientQuery.mock.calls.map((call) => String(call[0]));
  const vote = (payload: unknown, articleId = ARTICLE) =>
    app.inject({ method: 'POST', url: `/v1/kb/${articleId}/feedback`, payload: payload as object });

  beforeAll(async () => {
    app = Fastify({ logger: false });
    await app.register(errorHandlerPlugin);
    await app.register(validationPlugin);
    await app.register(knowledgeRoutes, { prefix: '/v1/kb' });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    mocks.permissions.length = 0;
    status = 'published';
    await cacheService.invalidateTenant('acme', 'kb');

    mocks.connect.mockResolvedValue({ query: mocks.clientQuery, release: mocks.release });
    mocks.clientQuery.mockImplementation(async (sql: string, params: unknown[]) => {
      if (sql.includes('SELECT status')) return { rows: status ? [{ status }] : [] };
      if (sql.includes('INSERT INTO')) {
        return { rows: [{ id: 'vote-1', article_id: params[0], user_id: params[1], is_helpful: params[2], comment: params[3] }] };
      }
      if (sql.includes('helpful_count')) return { rows: [{ helpful_count: 1, not_helpful_count: 0 }] };
      return { rows: [] };
    });
  });

  describe('POST /v1/kb/:articleId/feedback', () => {
    it('stores the vote and comment for the signed-in user and returns the counts', async () => {
      const res = await vote({ isHelpful: true, comment: 'Solved it' });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        article_id: ARTICLE, user_id: USER, is_helpful: true, comment: 'Solved it',
        helpful_count: 1, not_helpful_count: 0,
      });
      expect(mocks.permissions).toEqual(['kb:read']);
      const insert = mocks.clientQuery.mock.calls.find((call) => String(call[0]).includes('INSERT INTO'))!;
      expect(insert[0]).toContain('tenant_acme.kb_article_feedback');
      expect(insert[1]).toEqual([ARTICLE, USER, true, 'Solved it']);
    });

    it('replaces an earlier vote and recounts under an article lock in one transaction', async () => {
      await vote({ isHelpful: false });

      const sql = clientSql();
      expect(sql).toHaveLength(5);
      expect(sql[0]).toBe('BEGIN');
      expect(sql[1]).toContain('FOR UPDATE');
      expect(sql[2]).toContain('ON CONFLICT (article_id, user_id) DO UPDATE');
      expect(sql[3]).toContain('COUNT(*) FILTER (WHERE is_helpful)');
      expect(sql[3]).toContain('COUNT(*) FILTER (WHERE NOT is_helpful)');
      expect(sql[4]).toBe('COMMIT');
      expect(mocks.release).toHaveBeenCalledTimes(1);
    });

    it('stores no comment when none is sent', async () => {
      await vote({ isHelpful: false });

      expect(mocks.clientQuery.mock.calls[2][1]).toEqual([ARTICLE, USER, false, null]);
    });

    it('invalidates the cached article so the new counts are served', async () => {
      const invalidate = vi.spyOn(cacheService, 'invalidateTenant');

      await vote({ isHelpful: true });

      expect(invalidate).toHaveBeenCalledWith('acme', 'kb');
      invalidate.mockRestore();
    });

    it('returns 404 for an article that does not exist', async () => {
      status = null;

      const res = await vote({ isHelpful: true });

      expect(res.statusCode).toBe(404);
      expect(res.json().message).toContain('Article');
      expect(clientSql().some((sql) => sql.includes('INSERT INTO'))).toBe(false);
      expect(clientSql().at(-1)).toBe('ROLLBACK');
      expect(mocks.release).toHaveBeenCalledTimes(1);
    });

    it('returns 404 for an id that is not a UUID without querying', async () => {
      const res = await vote({ isHelpful: true }, 'nope');

      expect(res.statusCode).toBe(404);
      expect(res.json().message).toContain('Article');
      expect(mocks.connect).not.toHaveBeenCalled();
    });

    it.each(['draft', 'archived'])('rejects feedback on a %s article with 400', async (unpublished) => {
      status = unpublished;

      const res = await vote({ isHelpful: true });

      expect(res.statusCode).toBe(400);
      expect(res.json().message).toContain('published');
      expect(clientSql().some((sql) => sql.includes('INSERT INTO'))).toBe(false);
      expect(clientSql().at(-1)).toBe('ROLLBACK');
    });

    it.each([
      {},
      { isHelpful: 'yes' },
      { isHelpful: true, comment: 5 },
      { isHelpful: true, comment: 'x'.repeat(2001) },
    ])('rejects an invalid body with 400 (%#)', async (payload) => {
      const res = await vote(payload);

      expect(res.statusCode).toBe(400);
      expect(mocks.connect).not.toHaveBeenCalled();
    });
  });

  describe('history entries', () => {
    it('are written by the statement that creates an article, for the author', async () => {
      mocks.query
        .mockResolvedValueOnce({ rows: [{ current_value: 1 }] })
        .mockResolvedValueOnce({ rows: [{ id: ARTICLE, version: 1 }] });

      const res = await app.inject({
        method: 'POST', url: '/v1/kb', payload: { title: 'Reset a password', content: 'Steps' },
      });

      expect(res.statusCode).toBe(201);
      const [sql, params] = mocks.query.mock.calls[1];
      expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
      expect(sql).toContain("c.version, c.author_id, 'created', c.content");
      expect(params[9]).toBe(USER);
    });

    it('are written by the statement that updates an article, for the editor, with a new version', async () => {
      mocks.query.mockResolvedValueOnce({ rows: [{ id: ARTICLE, version: 2 }] });

      const res = await app.inject({
        method: 'PUT', url: `/v1/kb/${ARTICLE}`, payload: { title: 'Reset your password', categoryId: ARTICLE },
      });

      expect(res.statusCode).toBe(200);
      expect(mocks.query).toHaveBeenCalledTimes(1);
      const [sql, params] = mocks.query.mock.calls[0];
      expect(sql).toContain('version = COALESCE(a.version, 1) + 1');
      expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
      expect(sql).toContain("u.id, u.version, $4, 'updated', u.content");
      expect(params).toEqual(['Reset your password', ARTICLE, ARTICLE, USER, ['title', 'category_id']]);
    });
  });

  describe('GET /v1/kb/:articleId/history', () => {
    const history = () => app.inject({ method: 'GET', url: `/v1/kb/${ARTICLE}/history` });

    it('returns the entries of the article as a list, newest first', async () => {
      const entries = [
        { id: 'h2', article_id: ARTICLE, version: 2, action: 'updated', changed_by_name: 'Ann' },
        { id: 'h1', article_id: ARTICLE, version: 1, action: 'created', changed_by_name: 'Ann' },
      ];
      mocks.query
        .mockResolvedValueOnce({ rows: [{ id: ARTICLE }] })
        .mockResolvedValueOnce({ rows: entries });

      const res = await history();

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(entries);
      expect(mocks.permissions).toEqual(['kb:read']);
      const [sql, params] = mocks.query.mock.calls[1];
      expect(sql).toContain('WHERE h.article_id = $1');
      expect(sql).toContain('ORDER BY h.version DESC, h.created_at DESC');
      expect(params).toEqual([ARTICLE]);
    });

    it('returns 404 for an article that does not exist', async () => {
      mocks.query.mockResolvedValueOnce({ rows: [] });

      const res = await history();

      expect(res.statusCode).toBe(404);
      expect(res.json().message).toContain('Article');
    });
  });
});
