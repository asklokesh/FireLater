import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';

// SQL behaviour (history contents, counts, concurrency) is covered against
// PostgreSQL in tests/integration/knowledge-feedback-history.db.test.ts.

const { query, clientQuery, release, requiredPermissions } = vi.hoisted(() => ({
  query: vi.fn(),
  clientQuery: vi.fn(),
  release: vi.fn(),
  requiredPermissions: [] as string[],
}));

vi.mock('../../src/config/database.js', () => ({
  pool: { query, connect: vi.fn(async () => ({ query: clientQuery, release })) },
}));

vi.mock('../../src/services/tenant.js', () => ({
  tenantService: { getSchemaName: () => 'tenant_acme' },
}));

vi.mock('../../src/middleware/auth.js', () => ({
  requirePermission: (permission: string) => async (request: { user?: unknown }) => {
    requiredPermissions.push(permission);
    request.user = { userId: 'user-1', tenantSlug: 'acme', roles: [] };
  },
}));

import { redis } from '../../src/config/redis.js';
import { validationPlugin } from '../../src/middleware/validation.js';
import knowledgeRoutes from '../../src/routes/knowledge.js';

const ARTICLE_ID = '11111111-1111-4111-8111-111111111111';

describe('knowledge base feedback and history endpoints', () => {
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

  beforeEach(async () => {
    vi.clearAllMocks();
    query.mockReset();
    clientQuery.mockReset();
    requiredPermissions.length = 0;
    await redis.flushdb();
  });

  /** Answers the transaction's statements; `status` is the article's, or null if it does not exist. */
  const article = (status: string | null) => {
    clientQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT status')) return { rows: status ? [{ status }] : [] };
      if (sql.includes('INSERT INTO')) return { rows: [{ id: 'fb-1', is_helpful: true }] };
      if (sql.includes('UPDATE')) return { rows: [{ helpful_count: 1, not_helpful_count: 0 }] };
      return { rows: [] };
    });
  };

  const statements = () => clientQuery.mock.calls.map((c) => String(c[0]).trim());

  const post = (payload: object, id = ARTICLE_ID) =>
    app.inject({ method: 'POST', url: `/v1/kb/${id}/feedback`, payload });

  describe('POST /v1/kb/:articleId/feedback', () => {
    it('upserts the vote of the signed-in user and recounts in one transaction', async () => {
      article('published');
      const del = vi.mocked(redis.del);
      await redis.set(`cache:acme:kb:article:${ARTICLE_ID}`, '{}');

      const res = await post({ isHelpful: true, comment: 'Worked' });

      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toMatchObject({ helpful_count: 1, not_helpful_count: 0 });
      expect(requiredPermissions).toEqual(['kb:read']);
      const sql = statements();
      expect(sql[0]).toBe('BEGIN');
      expect(sql[1]).toContain('FOR UPDATE');
      expect(sql[2]).toContain('ON CONFLICT (article_id, user_id) DO UPDATE');
      expect(clientQuery.mock.calls[2][1]).toEqual([ARTICLE_ID, 'user-1', true, 'Worked']);
      expect(sql[3]).toContain('helpful_count, not_helpful_count');
      expect(sql[4]).toBe('COMMIT');
      expect(release).toHaveBeenCalledOnce();
      expect(del).toHaveBeenCalledWith(`cache:acme:kb:article:${ARTICLE_ID}`);
    });

    it('accepts a vote without a comment and stores a blank comment as null', async () => {
      article('published');

      expect((await post({ isHelpful: false })).statusCode).toBe(200);
      expect((await post({ isHelpful: false, comment: '   ' })).statusCode).toBe(200);

      const inserted = clientQuery.mock.calls.filter((c) => String(c[0]).includes('INSERT INTO'));
      expect(inserted.map((c) => c[1][3])).toEqual([null, null]);
    });

    it.each([
      [null, 404],
      ['draft', 400],
      ['archived', 400],
    ])('rejects an article with status %s with %i and rolls back', async (status, code) => {
      article(status);

      const res = await post({ isHelpful: true });

      expect(res.statusCode).toBe(code);
      expect(statements()).toHaveLength(3);
      expect(statements()[2]).toBe('ROLLBACK');
      expect(release).toHaveBeenCalledOnce();
    });

    it.each([
      ['a missing vote', {}],
      ['a non-boolean vote', { isHelpful: 'yes' }],
      ['an over-long comment', { isHelpful: true, comment: 'x'.repeat(2001) }],
    ])('rejects %s with 400 before touching the database', async (_name, payload) => {
      expect((await post(payload)).statusCode).toBe(400);
      expect(clientQuery).not.toHaveBeenCalled();
    });

    it('rejects a malformed article id with 400', async () => {
      expect((await post({ isHelpful: true }, 'not-a-uuid')).statusCode).toBe(400);
      expect(clientQuery).not.toHaveBeenCalled();
    });
  });

  describe('GET /v1/kb/:articleId/history', () => {
    const get = () => app.inject({ method: 'GET', url: `/v1/kb/${ARTICLE_ID}/history` });

    it('returns the entries of the article as an array, newest first', async () => {
      const entries = [{ id: 'h2', version: 2 }, { id: 'h1', version: 1 }];
      query
        .mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID }] })
        .mockResolvedValueOnce({ rows: entries });

      const res = await get();

      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual(entries);
      expect(requiredPermissions).toEqual(['kb:read']);
      expect(query.mock.calls[1][0]).toContain('ORDER BY h.version DESC, h.created_at DESC');
      expect(query.mock.calls[1][1]).toEqual([ARTICLE_ID]);
    });

    it('returns 404 for an article that does not exist', async () => {
      query.mockResolvedValueOnce({ rows: [] });

      expect((await get()).statusCode).toBe(404);
    });
  });

  describe('history writes', () => {
    it('writes the created entry in the same statement as the article', async () => {
      query
        .mockResolvedValueOnce({ rows: [{ current_value: 1 }] })
        .mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID }] });

      const res = await app.inject({
        method: 'POST',
        url: '/v1/kb',
        payload: { title: 'Reset a password', content: 'Steps' },
      });

      expect(res.statusCode, res.body).toBe(201);
      expect(query.mock.calls[1][0]).toContain('INSERT INTO tenant_acme.kb_article_history');
      expect(query.mock.calls[1][1][9]).toBe('user-1');
    });

    it('increments the version and records the signed-in user on update', async () => {
      query.mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID, version: 2 }] });

      const res = await app.inject({
        method: 'PUT',
        url: `/v1/kb/${ARTICLE_ID}`,
        payload: { title: 'A better title' },
      });

      expect(res.statusCode, res.body).toBe(200);
      expect(query).toHaveBeenCalledOnce();
      const [sql, values] = query.mock.calls[0];
      expect(sql).toContain('version = COALESCE(a.version, 1) + 1');
      expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
      expect(values).toEqual(['A better title', ARTICLE_ID, 'user-1']);
    });
  });
});
