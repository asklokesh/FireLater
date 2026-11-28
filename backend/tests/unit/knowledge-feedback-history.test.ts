import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';

/**
 * Knowledge base feedback and version history, without a database.
 * The SQL itself is exercised against PostgreSQL in
 * tests/integration/knowledge-feedback.db.test.ts.
 */
const USER_ID = '11111111-1111-4111-8111-111111111111';
const ARTICLE_ID = '22222222-2222-4222-8222-222222222222';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  clientQuery: vi.fn(),
  release: vi.fn(),
  permissions: [] as string[][],
}));

vi.mock('../../src/config/database.js', () => ({
  pool: {
    query: mocks.query,
    connect: vi.fn(async () => ({ query: mocks.clientQuery, release: mocks.release })),
  },
}));

vi.mock('../../src/middleware/auth.js', () => ({
  requirePermission: (...permissions: string[]) => {
    mocks.permissions.push(permissions);
    return async (request: { user?: unknown }) => {
      request.user = { userId: '11111111-1111-4111-8111-111111111111', tenantSlug: 'acme', roles: [] };
    };
  },
}));

import knowledgeRoutes from '../../src/routes/knowledge.js';
import { validationPlugin } from '../../src/middleware/validation.js';
import errorHandlerPlugin from '../../src/plugins/errorHandler.js';
import { cacheService } from '../../src/utils/cache.js';

/** Answer the transaction's queries for an article in the given status (null = missing). */
function articleWithStatus(status: string | null) {
  mocks.clientQuery.mockImplementation(async (sql: string) => {
    if (/SELECT status/.test(sql)) return { rows: status ? [{ status }] : [] };
    if (/INSERT INTO tenant_acme\.kb_article_feedback/.test(sql)) {
      return { rows: [{ id: 'f1', article_id: ARTICLE_ID, user_id: USER_ID, is_helpful: true, comment: 'Great' }] };
    }
    if (/UPDATE tenant_acme\.kb_articles/.test(sql)) {
      return { rows: [{ helpful_count: 1, not_helpful_count: 0 }] };
    }
    return { rows: [] };
  });
}

const statements = () => mocks.clientQuery.mock.calls.map((c) => String(c[0]).trim());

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
    mocks.query.mockReset();
    mocks.clientQuery.mockReset();
    mocks.release.mockReset();
    await cacheService.invalidateTenant('acme');
  });

  const vote = (payload: Record<string, unknown>, id = ARTICLE_ID) =>
    app.inject({ method: 'POST', url: `/v1/kb/${id}/feedback`, payload });

  describe('POST /v1/kb/:articleId/feedback', () => {
    it('stores the vote and comment for the signed-in user and recounts in one transaction', async () => {
      articleWithStatus('published');

      const res = await vote({ isHelpful: true, comment: 'Great' });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ user_id: USER_ID, helpful_count: 1, not_helpful_count: 0 });
      const sql = statements();
      expect(sql[0]).toBe('BEGIN');
      expect(sql[1]).toContain('FOR UPDATE');
      expect(sql[2]).toContain('ON CONFLICT (article_id, user_id) DO UPDATE');
      expect(mocks.clientQuery.mock.calls[2][1]).toEqual([ARTICLE_ID, USER_ID, true, 'Great']);
      expect(sql[3]).toContain('helpful_count');
      expect(sql[4]).toBe('COMMIT');
      expect(mocks.release).toHaveBeenCalledTimes(1);
    });

    it('stores a null comment when none is sent', async () => {
      articleWithStatus('published');

      const res = await vote({ isHelpful: false });

      expect(res.statusCode).toBe(200);
      expect(mocks.clientQuery.mock.calls[2][1]).toEqual([ARTICLE_ID, USER_ID, false, null]);
    });

    it.each([
      [null, 404],
      ['draft', 400],
      ['archived', 400],
    ])('rejects an article in status %s with %i and writes nothing', async (status, code) => {
      articleWithStatus(status);

      const res = await vote({ isHelpful: true });

      expect(res.statusCode).toBe(code);
      expect(statements().some((s) => s.startsWith('INSERT') || s.startsWith('UPDATE'))).toBe(false);
      expect(statements()).toContain('ROLLBACK');
      expect(mocks.release).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['no isHelpful', {}],
      ['a string isHelpful', { isHelpful: 'yes' }],
      ['a numeric comment', { isHelpful: true, comment: 5 }],
      ['an oversized comment', { isHelpful: true, comment: 'x'.repeat(2001) }],
    ])('rejects a body with %s', async (_name, payload) => {
      const res = await vote(payload);

      expect(res.statusCode).toBe(400);
      expect(mocks.clientQuery).not.toHaveBeenCalled();
    });

    it('rejects an article id that is not a UUID', async () => {
      const res = await vote({ isHelpful: true }, 'not-a-uuid');

      expect(res.statusCode).toBe(400);
      expect(mocks.clientQuery).not.toHaveBeenCalled();
    });

    it('requires kb:read for feedback and history', async () => {
      // One entry per route, in registration order.
      const routes: string[] = [];
      const probe = Fastify({ logger: false });
      probe.addHook('onRoute', (r) => {
        if (r.method !== 'HEAD') routes.push(`${r.method} ${r.url}`);
      });
      mocks.permissions.length = 0;
      await probe.register(validationPlugin);
      await probe.register(knowledgeRoutes, { prefix: '/v1/kb' });
      await probe.ready();

      for (const route of ['POST /v1/kb/:articleId/feedback', 'GET /v1/kb/:articleId/history']) {
        expect(routes).toContain(route);
        expect(mocks.permissions[routes.indexOf(route)]).toEqual(['kb:read']);
      }
      await probe.close();
    });
  });

  describe('history writes', () => {
    it('creating an article writes a create entry in the same statement', async () => {
      mocks.query
        .mockResolvedValueOnce({ rows: [{ current_value: 1 }] })
        .mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID, version: 1 }] });

      const res = await app.inject({
        method: 'POST',
        url: '/v1/kb',
        payload: { title: 'Reset a password', content: 'Steps' },
      });

      expect(res.statusCode).toBe(201);
      const sql = String(mocks.query.mock.calls[1][0]);
      expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
      expect(sql).toContain("'create'");
    });

    it('updating an article increments the version and records the editing user', async () => {
      mocks.query.mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID, version: 2 }] });

      const res = await app.inject({
        method: 'PUT',
        url: `/v1/kb/${ARTICLE_ID}`,
        payload: { title: 'Reset your password' },
      });

      expect(res.statusCode).toBe(200);
      const [sql, params] = mocks.query.mock.calls[0];
      expect(sql).toContain('version = COALESCE(a.version, 1) + 1');
      expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
      expect(sql).toContain("'update'");
      expect(params).toEqual(['Reset your password', ARTICLE_ID, USER_ID]);
    });
  });

  describe('GET /v1/kb/:articleId/history', () => {
    const history = () => app.inject({ method: 'GET', url: `/v1/kb/${ARTICLE_ID}/history` });

    it('returns the entries as an array, newest first', async () => {
      const rows = [
        { id: 'h2', version: 2, action: 'update', changed_by_name: 'Ada' },
        { id: 'h1', version: 1, action: 'create', changed_by_name: 'Ada' },
      ];
      mocks.query
        .mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID }] })
        .mockResolvedValueOnce({ rows });

      const res = await history();

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(rows);
      const [sql, params] = mocks.query.mock.calls[1];
      expect(sql).toContain('ORDER BY h.version DESC, h.created_at DESC');
      expect(params).toEqual([ARTICLE_ID]);
    });

    it('returns 404 for an article that does not exist', async () => {
      mocks.query.mockResolvedValueOnce({ rows: [] });

      const res = await history();

      expect(res.statusCode).toBe(404);
      expect(mocks.query).toHaveBeenCalledTimes(1);
    });
  });
});
