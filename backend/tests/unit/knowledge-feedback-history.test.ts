import { describe, it, expect, vi, beforeEach, afterAll, beforeAll } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';

// Feedback and version history without a database. The same behaviour against
// PostgreSQL is in tests/integration/knowledge-feedback-history.db.test.ts.

const { query, clientQuery, release, connect, invalidateTenant, requiredPermissions } = vi.hoisted(() => {
  const clientQuery = vi.fn();
  const release = vi.fn();
  return {
    query: vi.fn(),
    clientQuery,
    release,
    connect: vi.fn(async () => ({ query: clientQuery, release })),
    invalidateTenant: vi.fn().mockResolvedValue(0),
    requiredPermissions: [] as string[],
  };
});

vi.mock('../../src/config/database.js', () => ({ pool: { query, connect } }));
vi.mock('../../src/services/tenant.js', () => ({
  tenantService: { getSchemaName: (slug: string) => `tenant_${slug}` },
}));
vi.mock('../../src/utils/cache.js', () => ({
  cacheService: {
    getOrSet: vi.fn(async (_key: string, fetcher: () => Promise<unknown>) => fetcher()),
    invalidateTenant,
  },
}));
vi.mock('../../src/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../src/middleware/auth.js', () => ({
  requirePermission: (permission: string) => async (request: { user?: unknown; method: string; routeOptions: { url?: string } }) => {
    requiredPermissions.push(`${request.method} ${request.routeOptions.url} ${permission}`);
    request.user = { userId: 'user-1', tenantId: 't1', tenantSlug: 'acme', email: 'a@acme.test', roles: [] };
  },
}));

import { validationPlugin } from '../../src/middleware/validation.js';
import knowledgeRoutes from '../../src/routes/knowledge.js';

const ARTICLE = '11111111-1111-4111-8111-111111111111';

/** Answers for the statements of one vote. */
function voteOnArticle(status: string | null) {
  clientQuery.mockImplementation(async (sql: string) => {
    if (sql.includes('SELECT status')) return { rows: status ? [{ status }] : [] };
    if (sql.includes('INSERT INTO')) return { rows: [{ id: 'fb-1', is_helpful: false }] };
    if (sql.includes('UPDATE')) return { rows: [{ helpful_count: 2, not_helpful_count: 1 }] };
    return { rows: [] };
  });
}

const statements = () => clientQuery.mock.calls.map(([sql]) => String(sql).trim().split(/\s+/)[0]);

describe('knowledge base feedback and history', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = Fastify();
    await app.register(validationPlugin);
    await app.register(knowledgeRoutes, { prefix: '/v1/kb' });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    requiredPermissions.length = 0;
  });

  describe('POST /v1/kb/:articleId/feedback', () => {
    const vote = (payload: Record<string, unknown>, articleId = ARTICLE) =>
      app.inject({ method: 'POST', url: `/v1/kb/${articleId}/feedback`, payload });

    it('upserts the vote of the signed-in user and recounts in one transaction', async () => {
      voteOnArticle('published');

      const response = await vote({ isHelpful: false, comment: 'Out of date' });

      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({ id: 'fb-1', helpful_count: 2, not_helpful_count: 1 });
      expect(requiredPermissions).toEqual(['POST /v1/kb/:articleId/feedback kb:read']);
      expect(statements()).toEqual(['BEGIN', 'SELECT', 'INSERT', 'UPDATE', 'COMMIT']);
      const [insertSql, insertParams] = clientQuery.mock.calls[2];
      expect(insertSql).toContain('ON CONFLICT (article_id, user_id) DO UPDATE');
      expect(insertParams).toEqual([ARTICLE, 'user-1', false, 'Out of date']);
      expect(invalidateTenant).toHaveBeenCalledWith('acme', 'kb');
      expect(release).toHaveBeenCalledTimes(1);
    });

    it.each([
      [null, 404],
      ['draft', 400],
      ['archived', 400],
    ])('stores nothing when the article status is %s (%i)', async (status, expected) => {
      voteOnArticle(status);

      const response = await vote({ isHelpful: true });

      expect(response.statusCode, response.body).toBe(expected);
      expect(statements()).toEqual(['BEGIN', 'SELECT', 'ROLLBACK']);
      expect(release).toHaveBeenCalledTimes(1);
    });

    it('returns 404 for an id that is not a UUID without querying', async () => {
      const response = await vote({ isHelpful: true }, 'nope');

      expect(response.statusCode).toBe(404);
      expect(connect).not.toHaveBeenCalled();
    });

    it.each([[{}], [{ isHelpful: 'true' }], [{ isHelpful: true, comment: 'x'.repeat(2001) }]])(
      'rejects an invalid body with 400',
      async (body) => {
        const response = await vote(body);

        expect(response.statusCode).toBe(400);
        expect(connect).not.toHaveBeenCalled();
      }
    );
  });

  describe('GET /v1/kb/:articleId/history', () => {
    const get = (articleId = ARTICLE) => app.inject({ method: 'GET', url: `/v1/kb/${articleId}/history` });

    it('returns the entries of the article, newest version first', async () => {
      const rows = [{ version: 2 }, { version: 1 }];
      query.mockResolvedValueOnce({ rows: [{ id: ARTICLE }] }).mockResolvedValueOnce({ rows });

      const response = await get();

      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toEqual(rows);
      expect(requiredPermissions).toEqual(['GET /v1/kb/:articleId/history kb:read']);
      const [sql, params] = query.mock.calls[1];
      expect(sql).toContain('WHERE h.article_id = $1');
      expect(sql).toContain('ORDER BY h.version DESC, h.created_at DESC');
      expect(params).toEqual([ARTICLE]);
    });

    it('returns 404 for an article that does not exist', async () => {
      query.mockResolvedValueOnce({ rows: [] });

      expect((await get()).statusCode).toBe(404);
      expect(query).toHaveBeenCalledTimes(1);
    });
  });

  describe('history on create and update', () => {
    it('writes the history entry in the same statement as the new article', async () => {
      query
        .mockResolvedValueOnce({ rows: [{ current_value: 1 }] })
        .mockResolvedValueOnce({ rows: [{ id: ARTICLE, version: 1 }] });

      const response = await app.inject({
        method: 'POST',
        url: '/v1/kb',
        payload: { title: 'A new article', content: 'Text' },
      });

      expect(response.statusCode, response.body).toBe(201);
      const [sql, params] = query.mock.calls[1];
      expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
      expect(sql).toContain("'created'");
      expect(params[9]).toBe('user-1');
    });

    it('increments the version and passes the signed-in user to the history entry', async () => {
      query.mockResolvedValueOnce({ rows: [{ id: ARTICLE, version: 2 }] });

      const response = await app.inject({
        method: 'PUT',
        url: `/v1/kb/${ARTICLE}`,
        payload: { content: 'New text' },
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(query).toHaveBeenCalledTimes(1);
      const [sql, params] = query.mock.calls[0];
      expect(sql).toContain('version = COALESCE(a.version, 1) + 1');
      expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
      expect(sql).toContain("$3::uuid, 'updated'");
      expect(params.slice(0, 3)).toEqual(['<p>New text</p>\n', ARTICLE, 'user-1']);
    });
  });
});
