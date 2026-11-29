import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';

/**
 * KB article feedback and version history: real routes, validation and service
 * over a mocked database. The SQL itself is covered against PostgreSQL in
 * tests/integration/knowledge-feedback-history.db.test.ts.
 */
const mockQuery = vi.fn();
const mockClientQuery = vi.fn();
const mockRelease = vi.fn();
const mockInvalidate = vi.fn();
const mockPermissions = vi.fn();

vi.mock('../../../src/config/database.js', () => ({
  pool: {
    query: (...args: unknown[]) => mockQuery(...args),
    connect: vi.fn(async () => ({
      query: (...args: unknown[]) => mockClientQuery(...args),
      release: mockRelease,
    })),
  },
}));

vi.mock('../../../src/services/tenant.js', () => ({
  tenantService: { getSchemaName: (slug: string) => `tenant_${slug}` },
}));

vi.mock('../../../src/services/auth.js', () => ({
  authService: {
    getCachedPermissions: (...args: unknown[]) => mockPermissions(...args),
  },
}));

vi.mock('../../../src/utils/cache.js', () => ({
  cacheService: {
    getOrSet: vi.fn(async (_key: string, fetcher: () => Promise<unknown>) => fetcher()),
    invalidateTenant: (...args: unknown[]) => mockInvalidate(...args),
  },
}));

import knowledgeRoutes from '../../../src/routes/knowledge.js';
import { validationPlugin } from '../../../src/middleware/validation.js';
import { createTestApp, generateTestToken, createAuthHeader } from '../../helpers.js';

const ARTICLE_ID = '4f1b3b3e-8f52-4c53-9d0e-0d5c3b1f0a11';
const user = { userId: 'user-1', email: 'u@test.com', tenantSlug: 'test', roles: ['requester'] };

describe('KB feedback and history routes', () => {
  let app: FastifyInstance;
  let headers: { authorization: string };

  /** Answer the transaction's statements for an article with the given status (null: no article). */
  const articleWithStatus = (status: string | null) => {
    mockClientQuery.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.startsWith('SELECT status')) return { rows: status ? [{ status }] : [] };
      if (sql.startsWith('INSERT')) {
        const [article_id, user_id, is_helpful, comment] = values as unknown[];
        return { rows: [{ id: 'fb-1', article_id, user_id, is_helpful, comment }] };
      }
      if (sql.startsWith('UPDATE')) return { rows: [{ helpful_count: 1, not_helpful_count: 0 }] };
      return { rows: [] };
    });
  };
  const statements = () => mockClientQuery.mock.calls.map((c) => String(c[0]).split(/\s+/)[0]);
  const vote = (payload: unknown, id = ARTICLE_ID) =>
    app.inject({ method: 'POST', url: `/v1/kb/${id}/feedback`, headers, payload: payload as object });
  const history = (id = ARTICLE_ID) =>
    app.inject({ method: 'GET', url: `/v1/kb/${id}/history`, headers });

  beforeAll(async () => {
    app = await createTestApp();
    await app.register(validationPlugin);
    await app.register(knowledgeRoutes, { prefix: '/v1/kb' });
    await app.ready();
    headers = createAuthHeader(generateTestToken(app, user));
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockPermissions.mockResolvedValue(['kb:read']);
  });

  describe('POST /v1/kb/:articleId/feedback', () => {
    it('stores the vote and comment for the signed-in user in one transaction', async () => {
      articleWithStatus('published');

      const res = await vote({ isHelpful: true, comment: 'Solved it', userId: 'someone-else' });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        user_id: 'user-1',
        is_helpful: true,
        comment: 'Solved it',
        helpful_count: 1,
        not_helpful_count: 0,
      });
      expect(statements()).toEqual(['BEGIN', 'SELECT', 'INSERT', 'UPDATE', 'COMMIT']);
      expect(mockClientQuery.mock.calls[1][0]).toContain('FOR UPDATE');
      expect(mockClientQuery.mock.calls[2][0]).toContain('ON CONFLICT (article_id, user_id) DO UPDATE');
      expect(mockClientQuery.mock.calls[2][1]).toEqual([ARTICLE_ID, 'user-1', true, 'Solved it']);
      expect(mockInvalidate).toHaveBeenCalledWith('test', 'kb');
      expect(mockRelease).toHaveBeenCalled();
    });

    it('accepts a vote without a comment', async () => {
      articleWithStatus('published');

      const res = await vote({ isHelpful: false });

      expect(res.statusCode).toBe(200);
      expect(mockClientQuery.mock.calls[2][1]).toEqual([ARTICLE_ID, 'user-1', false, null]);
    });

    it('returns 404 for an article that does not exist and writes nothing', async () => {
      articleWithStatus(null);

      const res = await vote({ isHelpful: true });

      expect(res.statusCode).toBe(404);
      expect(statements()).toEqual(['BEGIN', 'SELECT', 'ROLLBACK']);
      expect(mockRelease).toHaveBeenCalled();
    });

    it.each(['draft', 'archived'])('rejects a %s article with 400 and writes nothing', async (status) => {
      articleWithStatus(status);

      const res = await vote({ isHelpful: true });

      expect(res.statusCode).toBe(400);
      expect(res.json().message).toContain('published');
      expect(statements()).toEqual(['BEGIN', 'SELECT', 'ROLLBACK']);
    });

    it.each([
      ['isHelpful is missing', { comment: 'x' }],
      ['isHelpful is not a boolean', { isHelpful: 'yes' }],
      ['the comment is too long', { isHelpful: true, comment: 'x'.repeat(2001) }],
    ])('returns 400 when %s', async (_name, payload) => {
      const res = await vote(payload);

      expect(res.statusCode).toBe(400);
      expect(mockClientQuery).not.toHaveBeenCalled();
    });

    it('returns 400 for a malformed article id', async () => {
      const res = await vote({ isHelpful: true }, 'not-a-uuid');

      expect(res.statusCode).toBe(400);
      expect(mockClientQuery).not.toHaveBeenCalled();
    });

    it('requires kb:read', async () => {
      mockPermissions.mockResolvedValue([]);

      const res = await vote({ isHelpful: true });

      expect(res.statusCode).toBe(403);
      expect(mockClientQuery).not.toHaveBeenCalled();
    });
  });

  describe('GET /v1/kb/:articleId/history', () => {
    it('returns the article entries ordered newest first', async () => {
      const rows = [{ id: 'h-2', version: 2 }, { id: 'h-1', version: 1 }];
      mockQuery.mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID }] }).mockResolvedValueOnce({ rows });

      const res = await history();

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(rows);
      expect(mockQuery.mock.calls[1][0]).toContain('WHERE h.article_id = $1');
      expect(mockQuery.mock.calls[1][0]).toContain('ORDER BY h.version DESC, h.created_at DESC');
      expect(mockQuery.mock.calls[1][1]).toEqual([ARTICLE_ID]);
    });

    it('returns 404 for an article that does not exist', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      expect((await history()).statusCode).toBe(404);
    });

    it('requires kb:read', async () => {
      mockPermissions.mockResolvedValue([]);

      expect((await history()).statusCode).toBe(403);
      expect(mockQuery).not.toHaveBeenCalled();
    });
  });

  describe('history writes', () => {
    const editor = () => {
      mockPermissions.mockResolvedValue(['kb:create', 'kb:update']);
    };

    it('creating an article writes the history entry in the same statement', async () => {
      editor();
      mockQuery
        .mockResolvedValueOnce({ rows: [{ current_value: 1 }] })
        .mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID }] });

      const res = await app.inject({
        method: 'POST', url: '/v1/kb', headers,
        payload: { title: 'Reset a password', content: 'Steps' },
      });

      expect(res.statusCode).toBe(201);
      const [sql, values] = mockQuery.mock.calls[1];
      expect(sql).toContain('INSERT INTO tenant_test.kb_article_history');
      expect(sql).toContain("'created'");
      expect(values[9]).toBe('user-1');
    });

    it('updating an article increments the version and records the signed-in user', async () => {
      editor();
      mockQuery.mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID, version: 2 }] });

      const res = await app.inject({
        method: 'PUT', url: `/v1/kb/${ARTICLE_ID}`, headers,
        payload: { title: 'Reset your password' },
      });

      expect(res.statusCode).toBe(200);
      expect(mockQuery).toHaveBeenCalledTimes(1);
      const [sql, values] = mockQuery.mock.calls[0];
      expect(sql).toContain('version = COALESCE(a.version, 1) + 1');
      expect(sql).toContain('INSERT INTO tenant_test.kb_article_history');
      expect(sql).toContain("'updated'");
      expect(values).toEqual(['Reset your password', ARTICLE_ID, 'user-1', ['title']]);
    });
  });
});
