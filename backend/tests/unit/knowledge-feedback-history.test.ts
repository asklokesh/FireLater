import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import { pool } from '../../src/config/database.js';
import { authService } from '../../src/services/auth.js';
import { validationPlugin } from '../../src/middleware/validation.js';
import errorHandlerPlugin from '../../src/plugins/errorHandler.js';
import knowledgeRoutes from '../../src/routes/knowledge.js';
import { cacheService } from '../../src/utils/cache.js';

// Real routes, validation and service; only the database and permission lookup are mocked.
// The stored behaviour is covered by tests/integration/knowledge-feedback-history.db.test.ts.
vi.mock('../../src/config/database.js', () => ({ pool: { query: vi.fn(), connect: vi.fn() } }));
vi.mock('../../src/services/auth.js', () => ({
  authService: { getCachedPermissions: vi.fn(), getUserPermissions: vi.fn(), cacheUserPermissions: vi.fn() },
}));

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ARTICLE_ID = '22222222-2222-4222-8222-222222222222';
const SCHEMA = 'tenant_acme';

const query = vi.mocked(pool.query) as unknown as ReturnType<typeof vi.fn>;
const clientQuery = vi.fn();
const release = vi.fn();

/** Answers the statements of the feedback transaction. status null = no such article. */
function mockArticle(status: string | null) {
  clientQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
    if (sql.startsWith('SELECT status')) return { rows: status ? [{ status }] : [] };
    if (sql.startsWith('INSERT INTO')) {
      return { rows: [{ article_id: params![0], user_id: params![1], is_helpful: params![2], comment: params![3] }] };
    }
    if (sql.startsWith('UPDATE')) return { rows: [{ helpful_count: 3, not_helpful_count: 1 }] };
    return { rows: [] };
  });
}

const statements = () => clientQuery.mock.calls.map((c) => String(c[0]).trim().split(/\s+/)[0]);

describe('KB feedback and history', () => {
  let app: FastifyInstance;
  let token: string;

  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
    app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });

  beforeAll(async () => {
    app = Fastify({ logger: false });
    await app.register(jwt, { secret: 'test-jwt-secret-for-testing-only-at-least-32-chars' });
    await app.register(errorHandlerPlugin);
    await app.register(validationPlugin);
    await app.register(knowledgeRoutes, { prefix: '/v1/kb' });
    await app.ready();
    token = app.jwt.sign({ userId: USER_ID, tenantSlug: 'acme', email: 'a@example.com', roles: ['requester'] });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    query.mockReset();
    vi.mocked(authService.getCachedPermissions).mockResolvedValue(['kb:read', 'kb:create', 'kb:update']);
    vi.mocked(pool.connect).mockResolvedValue({ query: clientQuery, release } as never);
    mockArticle('published');
  });

  describe('POST /v1/kb/:articleId/feedback', () => {
    const url = `/v1/kb/${ARTICLE_ID}/feedback`;

    it('stores the vote and comment for the signed-in user in one transaction', async () => {
      const invalidate = vi.spyOn(cacheService, 'invalidateTenant').mockResolvedValue(1);

      const res = await call('POST', url, { isHelpful: true, comment: 'Clear steps' });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        article_id: ARTICLE_ID,
        user_id: USER_ID,
        is_helpful: true,
        comment: 'Clear steps',
        helpful_count: 3,
        not_helpful_count: 1,
      });
      expect(statements()).toEqual(['BEGIN', 'SELECT', 'INSERT', 'UPDATE', 'COMMIT']);
      expect(clientQuery.mock.calls[2][1]).toEqual([ARTICLE_ID, USER_ID, true, 'Clear steps']);
      expect(release).toHaveBeenCalledOnce();
      expect(invalidate).toHaveBeenCalledWith('acme', 'kb');
      invalidate.mockRestore();
    });

    it('replaces an earlier vote and recounts from the stored votes', async () => {
      const res = await call('POST', url, { isHelpful: false });

      expect(res.statusCode).toBe(200);
      const [lock, insert, recount] = [1, 2, 3].map((i) => String(clientQuery.mock.calls[i][0]));
      expect(lock).toContain('FOR UPDATE');
      expect(insert).toContain(`INSERT INTO ${SCHEMA}.kb_article_feedback`);
      expect(insert).toContain('ON CONFLICT (article_id, user_id) DO UPDATE');
      expect(insert).toContain('comment = EXCLUDED.comment');
      expect(clientQuery.mock.calls[2][1]).toEqual([ARTICLE_ID, USER_ID, false, null]);
      expect(recount).toContain('COUNT(*) FILTER (WHERE is_helpful)');
      expect(recount).toContain('COUNT(*) FILTER (WHERE NOT is_helpful)');
    });

    it('returns 404 for an article that does not exist', async () => {
      mockArticle(null);

      const res = await call('POST', url, { isHelpful: true });

      expect(res.statusCode).toBe(404);
      expect(statements()).toEqual(['BEGIN', 'SELECT', 'ROLLBACK']);
      expect(release).toHaveBeenCalledOnce();
    });

    it.each(['draft', 'archived'])('returns 400 for a %s article', async (status) => {
      mockArticle(status);

      const res = await call('POST', url, { isHelpful: true });

      expect(res.statusCode).toBe(400);
      expect(res.body).toContain('published');
      expect(statements()).toEqual(['BEGIN', 'SELECT', 'ROLLBACK']);
      expect(release).toHaveBeenCalledOnce();
    });

    it('rolls back when storing the vote fails', async () => {
      clientQuery.mockImplementation(async (sql: string) => {
        if (sql.startsWith('SELECT status')) return { rows: [{ status: 'published' }] };
        if (sql.startsWith('INSERT')) throw new Error('boom');
        return { rows: [] };
      });

      const res = await call('POST', url, { isHelpful: true });

      expect(res.statusCode).toBe(500);
      expect(statements()).toEqual(['BEGIN', 'SELECT', 'INSERT', 'ROLLBACK']);
      expect(release).toHaveBeenCalledOnce();
    });

    it.each([
      ['no isHelpful', {}],
      ['a string isHelpful', { isHelpful: 'yes' }],
      ['an overlong comment', { isHelpful: true, comment: 'x'.repeat(2001) }],
    ])('rejects %s with 400', async (_label, body) => {
      const res = await call('POST', url, body);

      expect(res.statusCode).toBe(400);
      expect(pool.connect).not.toHaveBeenCalled();
    });

    it('rejects a malformed article id with 400', async () => {
      const res = await call('POST', '/v1/kb/not-a-uuid/feedback', { isHelpful: true });

      expect(res.statusCode).toBe(400);
      expect(pool.connect).not.toHaveBeenCalled();
    });

    it('requires kb:read', async () => {
      vi.mocked(authService.getCachedPermissions).mockResolvedValue([]);

      const res = await call('POST', url, { isHelpful: true });

      expect(res.statusCode).toBe(403);
      expect(pool.connect).not.toHaveBeenCalled();
    });
  });

  describe('GET /v1/kb/:articleId/history', () => {
    const url = `/v1/kb/${ARTICLE_ID}/history`;

    it('returns the entries of the article as a list, newest first', async () => {
      const entries = [
        { id: 'h2', version: 2, action: 'updated', changed_by_name: 'Ada' },
        { id: 'h1', version: 1, action: 'created', changed_by_name: 'Ada' },
      ];
      query.mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID }] }).mockResolvedValueOnce({ rows: entries });

      const res = await call('GET', url);

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(entries);
      const [sql, params] = query.mock.calls[1];
      expect(sql).toContain(`FROM ${SCHEMA}.kb_article_history`);
      expect(sql).toContain('WHERE h.article_id = $1');
      expect(sql).toContain('ORDER BY h.version DESC, h.created_at DESC');
      expect(params).toEqual([ARTICLE_ID]);
    });

    it('returns 404 for an article that does not exist', async () => {
      query.mockResolvedValueOnce({ rows: [] });

      const res = await call('GET', url);

      expect(res.statusCode).toBe(404);
      expect(query).toHaveBeenCalledOnce();
    });

    it('requires kb:read', async () => {
      vi.mocked(authService.getCachedPermissions).mockResolvedValue([]);

      const res = await call('GET', url);

      expect(res.statusCode).toBe(403);
      expect(query).not.toHaveBeenCalled();
    });
  });

  describe('history writes', () => {
    it('saves a "created" entry by the author in the same statement as the article', async () => {
      query
        .mockResolvedValueOnce({ rows: [{ current_value: 1 }] })
        .mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID, version: 1 }] });

      const res = await call('POST', '/v1/kb', { title: 'New article', content: 'Content' });

      expect(res.statusCode).toBe(201);
      const [sql, params] = query.mock.calls[1];
      expect(sql).toContain(`INSERT INTO ${SCHEMA}.kb_articles`);
      expect(sql).toContain(`INSERT INTO ${SCHEMA}.kb_article_history`);
      expect(sql).toContain("c.id, c.version, c.author_id, 'created', c.content");
      expect(params[9]).toBe(USER_ID);
    });

    it('increments the version and saves an "updated" entry by the signed-in user', async () => {
      query.mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID, version: 2 }] });

      const res = await call('PUT', `/v1/kb/${ARTICLE_ID}`, { summary: 'Shorter' });

      expect(res.statusCode).toBe(200);
      const [sql, params] = query.mock.calls[0];
      expect(sql).toContain('version = COALESCE(a.version, 1) + 1');
      expect(sql).toContain(`INSERT INTO ${SCHEMA}.kb_article_history`);
      expect(sql).toContain("u.id, u.version, $3::uuid, 'updated', u.content");
      expect(params.slice(0, 3)).toEqual(['Shorter', ARTICLE_ID, USER_ID]);
      expect(params[3]).toEqual(expect.arrayContaining(['title', 'content', 'summary', 'status', 'tags']));
    });
  });
});
