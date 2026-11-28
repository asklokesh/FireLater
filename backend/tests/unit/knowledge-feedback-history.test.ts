import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';

/**
 * KB feedback and version history with a mocked database. The SQL itself is
 * exercised against PostgreSQL in
 * tests/integration/knowledge-feedback-history.db.test.ts.
 */
const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  clientQuery: vi.fn(),
  release: vi.fn(),
  invalidateTenant: vi.fn(),
  permissions: [] as string[][],
}));

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ARTICLE_ID = '22222222-2222-4222-8222-222222222222';

vi.mock('../../src/config/database.js', () => ({
  pool: {
    query: mocks.query,
    connect: vi.fn(async () => ({ query: mocks.clientQuery, release: mocks.release })),
  },
}));
vi.mock('../../src/services/tenant.js', () => ({
  tenantService: { getSchemaName: () => 'tenant_acme' },
}));
vi.mock('../../src/utils/cache.js', () => ({
  cacheService: {
    getOrSet: (_key: string, fetcher: () => unknown) => fetcher(),
    invalidateTenant: mocks.invalidateTenant,
  },
}));
vi.mock('../../src/middleware/auth.js', () => ({
  requirePermission: (...permissions: string[]) => {
    return async (request: { user?: unknown }) => {
      mocks.permissions.push(permissions);
      request.user = { userId: USER_ID, tenantSlug: 'acme', roles: ['requester'] };
    };
  },
}));

import knowledgeRoutes from '../../src/routes/knowledge.js';
import { errorHandlerPlugin } from '../../src/plugins/errorHandler.js';
import { validationPlugin } from '../../src/middleware/validation.js';

describe('KB feedback and history routes', () => {
  let app: FastifyInstance;
  let articleRows: Array<{ status: string }>;

  const sqlRun = () => mocks.clientQuery.mock.calls.map(([sql]) => String(sql).trim());
  const feedback = (payload: object, id = ARTICLE_ID) =>
    app.inject({ method: 'POST', url: `/v1/kb/${id}/feedback`, payload });

  beforeAll(async () => {
    app = Fastify();
    await app.register(errorHandlerPlugin);
    await app.register(validationPlugin);
    await app.register(knowledgeRoutes, { prefix: '/v1/kb' });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    mocks.query.mockReset();
    mocks.release.mockClear();
    mocks.invalidateTenant.mockReset().mockResolvedValue(0);
    articleRows = [{ status: 'published' }];
    mocks.clientQuery.mockReset().mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT status')) return { rows: articleRows };
      if (sql.includes('INSERT INTO')) return { rows: [{ id: 'fb-1', is_helpful: true, comment: 'Nice' }] };
      if (sql.includes('helpful_count')) return { rows: [{ helpful_count: 1, not_helpful_count: 0 }] };
      return { rows: [] };
    });
  });

  describe('POST /v1/kb/:articleId/feedback', () => {
    it('upserts the vote for the signed-in user and recounts in one transaction', async () => {
      const res = await feedback({ isHelpful: true, comment: 'Nice' });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ comment: 'Nice', helpful_count: 1, not_helpful_count: 0 });
      const sql = sqlRun();
      expect(sql[0]).toBe('BEGIN');
      expect(sql[1]).toContain('FOR UPDATE');
      expect(sql[2]).toContain('INSERT INTO tenant_acme.kb_article_feedback');
      expect(sql[2]).toContain('ON CONFLICT (article_id, user_id) DO UPDATE');
      expect(mocks.clientQuery.mock.calls[2][1]).toEqual([ARTICLE_ID, USER_ID, true, 'Nice']);
      expect(sql[3]).toContain('SET (helpful_count, not_helpful_count)');
      expect(sql[4]).toBe('COMMIT');
      expect(mocks.release).toHaveBeenCalledTimes(1);
      expect(mocks.invalidateTenant).toHaveBeenCalledWith('acme', 'kb');
    });

    it('stores no comment when none is sent', async () => {
      await feedback({ isHelpful: false });

      expect(mocks.clientQuery.mock.calls[2][1]).toEqual([ARTICLE_ID, USER_ID, false, null]);
    });

    it.each([
      ['a missing article', [], 404],
      ['a draft article', [{ status: 'draft' }], 400],
      ['an archived article', [{ status: 'archived' }], 400],
    ])('rejects feedback on %s and rolls back', async (_name, rows, status) => {
      articleRows = rows;

      const res = await feedback({ isHelpful: true });

      expect(res.statusCode).toBe(status);
      expect(sqlRun()).toHaveLength(3);
      expect(sqlRun()[2]).toBe('ROLLBACK');
      expect(mocks.release).toHaveBeenCalledTimes(1);
    });

    it.each([{}, { isHelpful: 'yes' }, { isHelpful: true, comment: 'x'.repeat(2001) }])(
      'rejects an invalid body without touching the database',
      async (payload) => {
        expect((await feedback(payload)).statusCode).toBe(400);
        expect(mocks.clientQuery).not.toHaveBeenCalled();
      }
    );

    it('rejects an article id that is not a UUID', async () => {
      expect((await feedback({ isHelpful: true }, 'nope')).statusCode).toBe(400);
      expect(mocks.clientQuery).not.toHaveBeenCalled();
    });
  });

  describe('GET /v1/kb/:articleId/history', () => {
    it('returns the entries of the article as an array, newest first', async () => {
      const entries = [{ id: 'h2', version: 2 }, { id: 'h1', version: 1 }];
      mocks.query
        .mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID }] })
        .mockResolvedValueOnce({ rows: entries });

      const res = await app.inject({ method: 'GET', url: `/v1/kb/${ARTICLE_ID}/history` });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(entries);
      const [sql, params] = mocks.query.mock.calls[1];
      expect(sql).toContain('FROM tenant_acme.kb_article_history h');
      expect(sql).toContain('ORDER BY h.version DESC, h.created_at DESC');
      expect(params).toEqual([ARTICLE_ID]);
    });

    it('returns 404 for a missing article', async () => {
      mocks.query.mockResolvedValueOnce({ rows: [] });

      const res = await app.inject({ method: 'GET', url: `/v1/kb/${ARTICLE_ID}/history` });

      expect(res.statusCode).toBe(404);
    });
  });

  describe('history written on create and update', () => {
    it('writes the created entry in the same statement as the article', async () => {
      mocks.query
        .mockResolvedValueOnce({ rows: [{ current_value: 1 }] })
        .mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID, version: 1 }] });

      const res = await app.inject({
        method: 'POST',
        url: '/v1/kb',
        payload: { title: 'A new article', content: 'Body' },
      });

      expect(res.statusCode).toBe(201);
      const [sql, params] = mocks.query.mock.calls[1];
      expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
      expect(sql).toContain("'created'");
      expect(params[9]).toBe(USER_ID);
    });

    it('increments the version and records the signed-in user on update', async () => {
      mocks.query.mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID, version: 2 }] });

      const res = await app.inject({
        method: 'PUT',
        url: `/v1/kb/${ARTICLE_ID}`,
        payload: { summary: 'Changed' },
      });

      expect(res.statusCode).toBe(200);
      const [sql, params] = mocks.query.mock.calls[0];
      expect(sql).toContain('version = COALESCE(a.version, 1) + 1');
      expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
      expect(sql).toContain("'updated'");
      expect(params).toEqual(['Changed', ARTICLE_ID, USER_ID]);
    });
  });

  it('requires kb:read for feedback and history', async () => {
    mocks.query.mockResolvedValue({ rows: [] });
    mocks.permissions.length = 0;

    await feedback({ isHelpful: true });
    await app.inject({ method: 'GET', url: `/v1/kb/${ARTICLE_ID}/history` });

    expect(mocks.permissions).toEqual([['kb:read'], ['kb:read']]);
  });
});
