import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';

/**
 * Feedback and history through the real route module and service, with PostgreSQL mocked.
 * The SQL itself is exercised by tests/integration/knowledge-feedback.db.test.ts.
 */
const { query, clientQuery, release, permissions } = vi.hoisted(() => ({
  query: vi.fn(),
  clientQuery: vi.fn(),
  release: vi.fn(),
  permissions: [] as string[],
}));

vi.mock('../../src/config/database.js', () => ({
  pool: { query, connect: vi.fn(async () => ({ query: clientQuery, release })) },
}));

vi.mock('../../src/middleware/auth.js', () => ({
  requirePermission: (permission: string) => async (request: any) => {
    permissions.push(permission);
    request.user = { userId: 'signed-in-user', tenantSlug: 'acme', roles: [] };
  },
}));

import knowledgeRoutes from '../../src/routes/knowledge.js';
import errorHandlerPlugin from '../../src/plugins/errorHandler.js';
import { validationPlugin } from '../../src/middleware/validation.js';
import { redis } from '../../src/config/redis.js';

const ID = '4f1b3b3e-8f52-4c53-9d0e-0d5c3b1f0a11';

describe('knowledge base feedback and history routes', () => {
  let app: FastifyInstance;

  /** Answers the transaction's statements for an article in the given state (null: no such article). */
  const article = (status: string | null) => {
    clientQuery.mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT status')) return { rows: status ? [{ status }] : [] };
      if (sql.includes('INSERT INTO')) return { rows: [{ id: 'vote-1', is_helpful: true }] };
      if (sql.includes('UPDATE tenant_acme.kb_articles')) {
        return { rows: [{ helpful_count: 3, not_helpful_count: 1 }] };
      }
      return { rows: [] };
    });
  };
  const statements = () => clientQuery.mock.calls.map(([sql]) => String(sql).trim());
  const feedback = (payload: object, id = ID) =>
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

  beforeEach(async () => {
    query.mockReset();
    clientQuery.mockReset();
    release.mockClear();
    permissions.length = 0;
    await redis.flushdb();
  });

  describe('POST /:articleId/feedback', () => {
    it('upserts the vote of the signed-in user and recounts inside one transaction', async () => {
      article('published');

      const res = await feedback({ isHelpful: true, comment: 'Solved it' });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ is_helpful: true, helpful_count: 3, not_helpful_count: 1 });
      expect(permissions).toEqual(['kb:read']);
      const sql = statements();
      expect(sql).toHaveLength(5);
      expect(sql[0]).toBe('BEGIN');
      expect(sql[1]).toContain('FOR UPDATE');
      expect(sql[2]).toContain('ON CONFLICT (article_id, user_id)');
      expect(sql[2]).toContain('DO UPDATE SET is_helpful = EXCLUDED.is_helpful, comment = EXCLUDED.comment');
      expect(clientQuery.mock.calls[2][1]).toEqual([ID, 'signed-in-user', true, 'Solved it']);
      expect(sql[3]).toContain('COUNT(*) FILTER (WHERE NOT is_helpful)');
      expect(sql[4]).toBe('COMMIT');
      expect(release).toHaveBeenCalledOnce();
    });

    it('stores a vote without a comment', async () => {
      article('published');

      const res = await feedback({ isHelpful: false });

      expect(res.statusCode).toBe(200);
      expect(clientQuery.mock.calls[2][1]).toEqual([ID, 'signed-in-user', false, null]);
    });

    it.each([
      [null, 404],
      ['draft', 400],
      ['archived', 400],
    ])('article status %s: answers %i, writes nothing and rolls back', async (status, code) => {
      article(status);

      const res = await feedback({ isHelpful: true });

      expect(res.statusCode).toBe(code);
      expect(statements().some((s) => s.includes('INSERT') || s.startsWith('UPDATE'))).toBe(false);
      expect(statements().at(-1)).toBe('ROLLBACK');
      expect(release).toHaveBeenCalledOnce();
    });

    it('rejects a bad body or article id before touching the database', async () => {
      expect((await feedback({})).statusCode).toBe(400);
      expect((await feedback({ isHelpful: 'yes' })).statusCode).toBe(400);
      expect((await feedback({ isHelpful: true, comment: 'x'.repeat(2001) })).statusCode).toBe(400);
      expect((await feedback({ isHelpful: true }, 'not-a-uuid')).statusCode).toBe(400);
      expect(clientQuery).not.toHaveBeenCalled();
    });
  });

  describe('GET /:articleId/history', () => {
    const history = () => app.inject({ method: 'GET', url: `/v1/kb/${ID}/history` });

    it('returns the entries of the article as an array, newest first', async () => {
      const entries = [{ id: 'h2', version: 2 }, { id: 'h1', version: 1 }];
      query.mockResolvedValueOnce({ rows: [{ id: ID }] }).mockResolvedValueOnce({ rows: entries });

      const res = await history();

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(entries);
      expect(permissions).toEqual(['kb:read']);
      const [sql, params] = query.mock.calls[1];
      expect(sql).toContain('WHERE h.article_id = $1');
      expect(sql).toContain('ORDER BY h.version DESC, h.created_at DESC');
      expect(params).toEqual([ID]);
    });

    it('answers 404 for an article that does not exist', async () => {
      query.mockResolvedValueOnce({ rows: [] });

      expect((await history()).statusCode).toBe(404);
      expect(query).toHaveBeenCalledOnce();
    });
  });

  describe('history writes', () => {
    it('creating writes the article and its history entry in one statement', async () => {
      query
        .mockResolvedValueOnce({ rows: [{ current_value: 1 }] })
        .mockResolvedValueOnce({ rows: [{ id: ID, version: 1 }] });

      const res = await app.inject({
        method: 'POST',
        url: '/v1/kb',
        payload: { title: 'Reset a password', content: 'Open the portal.' },
      });

      expect(res.statusCode).toBe(201);
      const [sql, params] = query.mock.calls[1];
      expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
      expect(sql).toContain("c.version, c.author_id, 'created'");
      expect(params[9]).toBe('signed-in-user');
      expect(params[14]).toContain('content');
    });

    it('updating increments the version and records the signed-in user', async () => {
      query.mockResolvedValueOnce({ rows: [{ id: ID, version: 2 }] });

      const res = await app.inject({ method: 'PUT', url: `/v1/kb/${ID}`, payload: { summary: 'Short' } });

      expect(res.statusCode).toBe(200);
      const [sql, params] = query.mock.calls[0];
      expect(sql).toContain('version = COALESCE(a.version, 1) + 1');
      expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
      expect(sql).toContain("$3::uuid, 'updated'");
      expect(params.slice(0, 3)).toEqual(['Short', ID, 'signed-in-user']);
      expect(params[3]).toContain('summary');
    });
  });
});
