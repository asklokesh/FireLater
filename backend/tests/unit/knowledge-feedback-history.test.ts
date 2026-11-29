/**
 * Knowledge base feedback and version history: routes and service with a mocked
 * database. The SQL itself is exercised on PostgreSQL by
 * tests/integration/knowledge-feedback.db.test.ts.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ARTICLE_ID = '22222222-2222-4222-8222-222222222222';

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
vi.mock('../../src/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../src/middleware/auth.js', async () => {
  const { ForbiddenError } = await import('../../src/utils/errors.js');
  return {
    requirePermission: (permission: string) => async (request: { user?: unknown }) => {
      if (!db.permissions.includes(permission)) throw new ForbiddenError('Forbidden');
      request.user = { userId: USER_ID, tenantSlug: 'acme', email: 'a@acme.test', roles: ['requester'] };
    },
  };
});

import knowledgeRoutes from '../../src/routes/knowledge.js';
import errorHandlerPlugin from '../../src/plugins/errorHandler.js';
import { validationPlugin } from '../../src/middleware/validation.js';
import { redis } from '../../src/config/redis.js';

/** Answers the transaction's queries for an article with the given status (undefined: no article). */
function articleWithStatus(status?: string) {
  db.clientQuery.mockImplementation(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('SELECT status')) return { rows: status ? [{ status }] : [] };
    if (sql.includes('INSERT INTO')) {
      return { rows: [{ article_id: params[0], user_id: params[1], is_helpful: params[2], comment: params[3] }] };
    }
    if (sql.includes('UPDATE')) return { rows: [{ helpful_count: 3, not_helpful_count: 1 }] };
    return { rows: [] };
  });
}

const statements = () => db.clientQuery.mock.calls.map((c) => String(c[0]).trim());

describe('knowledge base feedback and history', () => {
  let app: FastifyInstance;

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
    db.query.mockReset();
    db.clientQuery.mockReset();
    db.release.mockReset();
    db.permissions = ['kb:read'];
    await redis.flushdb();
  });

  describe('POST /v1/kb/:articleId/feedback', () => {
    const post = (payload: object, id = ARTICLE_ID) =>
      app.inject({ method: 'POST', url: `/v1/kb/${id}/feedback`, payload });

    it('upserts the signed-in user\'s vote and recounts in one locked transaction', async () => {
      articleWithStatus('published');

      const res = await post({ isHelpful: false, comment: 'Out of date', userId: 'someone-else' });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        user_id: USER_ID, is_helpful: false, comment: 'Out of date', helpful_count: 3, not_helpful_count: 1,
      });
      const sql = statements();
      expect(sql[0]).toBe('BEGIN');
      expect(sql[1]).toContain('FOR UPDATE');
      expect(sql[2]).toContain('ON CONFLICT (article_id, user_id) DO UPDATE');
      expect(sql[3]).toContain('COUNT(*) FILTER (WHERE is_helpful)');
      expect(sql[3]).toContain('COUNT(*) FILTER (WHERE NOT is_helpful)');
      expect(sql[4]).toBe('COMMIT');
      expect(db.clientQuery.mock.calls[2][1]).toEqual([ARTICLE_ID, USER_ID, false, 'Out of date']);
      expect(db.release).toHaveBeenCalledTimes(1);
    });

    it('stores a vote without a comment and drops cached articles', async () => {
      articleWithStatus('published');
      await redis.set(`cache:acme:kb:article:${ARTICLE_ID}`, '{}');

      const res = await post({ isHelpful: true });

      expect(res.statusCode).toBe(200);
      expect(db.clientQuery.mock.calls[2][1]).toEqual([ARTICLE_ID, USER_ID, true, null]);
      expect(await redis.get(`cache:acme:kb:article:${ARTICLE_ID}`)).toBeNull();
    });

    it.each([
      [undefined, 404],
      ['draft', 400],
      ['archived', 400],
    ])('article status %s -> %i, rolled back with nothing stored', async (status, code) => {
      articleWithStatus(status);

      const res = await post({ isHelpful: true });

      expect(res.statusCode).toBe(code);
      expect(statements().some((s) => s.includes('INSERT INTO'))).toBe(false);
      expect(statements().at(-1)).toBe('ROLLBACK');
      expect(db.release).toHaveBeenCalledTimes(1);
    });

    it.each([
      [{}, ARTICLE_ID],
      [{ isHelpful: 'yes' }, ARTICLE_ID],
      [{ isHelpful: true, comment: 'x'.repeat(2001) }, ARTICLE_ID],
      [{ isHelpful: true }, 'not-a-uuid'],
    ])('rejects invalid input %#', async (payload, id) => {
      const res = await post(payload, id);

      expect(res.statusCode).toBe(400);
      expect(db.clientQuery).not.toHaveBeenCalled();
    });

    it('requires kb:read', async () => {
      db.permissions = [];

      expect((await post({ isHelpful: true })).statusCode).toBe(403);
      expect(db.clientQuery).not.toHaveBeenCalled();
    });
  });

  describe('GET /v1/kb/:articleId/history', () => {
    const get = () => app.inject({ method: 'GET', url: `/v1/kb/${ARTICLE_ID}/history` });

    it('returns the article\'s entries as an array, newest version first', async () => {
      const entries = [
        { id: 'h2', version: 2, action: 'updated', changed_by_name: 'Ada' },
        { id: 'h1', version: 1, action: 'created', changed_by_name: 'Ada' },
      ];
      db.query.mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID }] }).mockResolvedValueOnce({ rows: entries });

      const res = await get();

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(entries);
      const [sql, params] = db.query.mock.calls[1];
      expect(sql).toContain('WHERE h.article_id = $1');
      expect(sql).toContain('ORDER BY h.version DESC, h.created_at DESC');
      expect(params).toEqual([ARTICLE_ID]);
    });

    it('returns 404 for a missing article', async () => {
      db.query.mockResolvedValueOnce({ rows: [] });

      expect((await get()).statusCode).toBe(404);
    });

    it('requires kb:read', async () => {
      db.permissions = [];

      expect((await get()).statusCode).toBe(403);
      expect(db.query).not.toHaveBeenCalled();
    });
  });

  describe('history written with the article', () => {
    it('create inserts a "created" entry in the same statement', async () => {
      db.permissions = ['kb:create'];
      db.query
        .mockResolvedValueOnce({ rows: [{ current_value: 1 }] })
        .mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID, version: 1 }] });

      const res = await app.inject({
        method: 'POST', url: '/v1/kb', payload: { title: 'New article', content: 'Text' },
      });

      expect(res.statusCode).toBe(201);
      const [sql, params] = db.query.mock.calls[1];
      expect(sql).toContain('.kb_article_history');
      expect(sql).toContain("'created'");
      expect(params[9]).toBe(USER_ID);
      expect(params[14]).toEqual(expect.arrayContaining(['title', 'content', 'status']));
    });

    it('update increments version and records the editor and edited columns', async () => {
      db.permissions = ['kb:update'];
      db.query.mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID, version: 2 }] });

      const res = await app.inject({
        method: 'PUT',
        url: `/v1/kb/${ARTICLE_ID}`,
        payload: { title: 'Better title', categoryId: ARTICLE_ID },
      });

      expect(res.statusCode).toBe(200);
      const [sql, params] = db.query.mock.calls[0];
      expect(sql).toContain('version = COALESCE(a.version, 1) + 1');
      expect(sql).toContain('.kb_article_history');
      expect(sql).toContain("'updated'");
      expect(params).toEqual([
        'Better title', ARTICLE_ID, ARTICLE_ID, USER_ID, ['title', 'category_id'],
      ]);
    });
  });
});
