import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';

/**
 * Knowledge base feedback and version history: the real route module and service with the
 * database mocked. The SQL itself (vote replacement, counts, history rows) is exercised
 * against PostgreSQL in tests/integration/knowledge-feedback-history.db.test.ts.
 */
const { query, connect, clientQuery, release, invalidateTenant, requiredPermissions } = vi.hoisted(() => ({
  query: vi.fn(),
  connect: vi.fn(),
  clientQuery: vi.fn(),
  release: vi.fn(),
  invalidateTenant: vi.fn(),
  requiredPermissions: [] as string[],
}));

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ARTICLE_ID = '22222222-2222-4222-8222-222222222222';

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
vi.mock('../../src/middleware/auth.js', () => ({
  requirePermission: (permission: string) => async (request: any) => {
    request.user = { userId: USER_ID, tenantSlug: 'acme', roles: ['requester'] };
    requiredPermissions.push(permission);
  },
}));

import knowledgeRoutes from '../../src/routes/knowledge.js';
import errorHandlerPlugin from '../../src/plugins/errorHandler.js';
import { validationPlugin } from '../../src/middleware/validation.js';

let app: FastifyInstance;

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
  vi.clearAllMocks();
  query.mockReset();
  clientQuery.mockReset();
  connect.mockResolvedValue({ query: clientQuery, release });
  requiredPermissions.length = 0;
});

/** Answer the transaction's statements for an article with the given status (null = missing). */
function mockArticle(status: string | null) {
  clientQuery.mockImplementation(async (sql: string, params: unknown[]) => {
    if (sql.includes('SELECT status')) return { rows: status ? [{ status }] : [] };
    if (sql.includes('INSERT INTO')) {
      const [article_id, user_id, is_helpful, comment] = params;
      return { rows: [{ id: 'fb-1', article_id, user_id, is_helpful, comment }] };
    }
    if (sql.includes('UPDATE')) return { rows: [{ helpful_count: 1, not_helpful_count: 0 }] };
    return { rows: [] };
  });
}

const statements = () => clientQuery.mock.calls.map((call) => String(call[0]).trim());
const vote = (payload: unknown, id = ARTICLE_ID) =>
  app.inject({ method: 'POST', url: `/v1/kb/${id}/feedback`, payload: payload as object });

describe('POST /v1/kb/:articleId/feedback', () => {
  it('stores the vote and comment for the signed-in user and requires kb:read', async () => {
    mockArticle('published');

    const res = await vote({ isHelpful: true, comment: 'Solved it' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      article_id: ARTICLE_ID,
      user_id: USER_ID,
      is_helpful: true,
      comment: 'Solved it',
      helpful_count: 1,
      not_helpful_count: 0,
    });
    expect(requiredPermissions).toEqual(['kb:read']);
  });

  it('upserts the vote and recounts inside one transaction, then clears the KB cache', async () => {
    mockArticle('published');

    await vote({ isHelpful: false });

    const sql = statements();
    expect(sql).toHaveLength(5);
    expect(sql[0]).toBe('BEGIN');
    expect(sql[1]).toContain('FOR UPDATE');
    expect(sql[2]).toContain('ON CONFLICT (article_id, user_id) DO UPDATE');
    expect(sql[3]).toContain('SET (helpful_count, not_helpful_count)');
    expect(sql[3]).toContain('FROM tenant_acme.kb_article_feedback');
    expect(sql[4]).toBe('COMMIT');
    expect(clientQuery.mock.calls[2][1]).toEqual([ARTICLE_ID, USER_ID, false, null]);
    expect(invalidateTenant).toHaveBeenCalledWith('acme', 'kb');
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('returns 404 for an article that does not exist and stores nothing', async () => {
    mockArticle(null);

    const res = await vote({ isHelpful: true });

    expect(res.statusCode).toBe(404);
    expect(res.body).toContain('Article');
    expect(statements().some((s) => s.includes('INSERT'))).toBe(false);
    expect(statements().at(-1)).toBe('ROLLBACK');
    expect(release).toHaveBeenCalledTimes(1);
  });

  it.each(['draft', 'archived'])('returns 400 for a %s article and stores nothing', async (status) => {
    mockArticle(status);

    const res = await vote({ isHelpful: true });

    expect(res.statusCode).toBe(400);
    expect(res.body).toContain('published');
    expect(statements().some((s) => s.includes('INSERT'))).toBe(false);
    expect(statements().at(-1)).toBe('ROLLBACK');
  });

  it.each([
    ['isHelpful is missing', {}],
    ['isHelpful is not a boolean', { isHelpful: 'yes' }],
    ['comment is not a string', { isHelpful: true, comment: 5 }],
    ['comment is too long', { isHelpful: true, comment: 'x'.repeat(5001) }],
  ])('returns 400 when %s', async (_label, payload) => {
    const res = await vote(payload);

    expect(res.statusCode).toBe(400);
    expect(connect).not.toHaveBeenCalled();
  });

  it('returns 400 for a malformed article id', async () => {
    const res = await vote({ isHelpful: true }, 'not-a-uuid');

    expect(res.statusCode).toBe(400);
    expect(connect).not.toHaveBeenCalled();
  });
});

describe('GET /v1/kb/:articleId/history', () => {
  const get = () => app.inject({ method: 'GET', url: `/v1/kb/${ARTICLE_ID}/history` });

  it('returns the article entries as an array, newest first, and requires kb:read', async () => {
    const entries = [
      { id: 'h2', version: 2, action: 'updated', changed_by_name: 'Sam' },
      { id: 'h1', version: 1, action: 'created', changed_by_name: 'Sam' },
    ];
    query.mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID }] }).mockResolvedValueOnce({ rows: entries });

    const res = await get();

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(entries);
    expect(query.mock.calls[1][0]).toContain('WHERE h.article_id = $1');
    expect(query.mock.calls[1][0]).toContain('ORDER BY h.version DESC, h.created_at DESC');
    expect(query.mock.calls[1][1]).toEqual([ARTICLE_ID]);
    expect(requiredPermissions).toEqual(['kb:read']);
  });

  it('returns 404 for an article that does not exist', async () => {
    query.mockResolvedValueOnce({ rows: [] });

    const res = await get();

    expect(res.statusCode).toBe(404);
    expect(query).toHaveBeenCalledTimes(1);
  });
});

describe('article writes record history', () => {
  it('create writes the article and its history entry in one statement', async () => {
    query
      .mockResolvedValueOnce({ rows: [{ current_value: 1 }] })
      .mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID }] });

    const res = await app.inject({
      method: 'POST',
      url: '/v1/kb',
      payload: { title: 'Reset a password', content: 'Steps' },
    });

    expect(res.statusCode).toBe(201);
    const [sql, params] = query.mock.calls[1];
    expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
    expect(sql).toContain("'created'");
    expect(params[9]).toBe(USER_ID);
  });

  it('update increments the version and records the signed-in user and written columns', async () => {
    query.mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID, version: 2 }] });

    const res = await app.inject({
      method: 'PUT',
      url: `/v1/kb/${ARTICLE_ID}`,
      payload: { title: 'Reset your password', tags: ['account'] },
    });

    expect(res.statusCode).toBe(200);
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain('version = COALESCE(a.version, 1) + 1');
    expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
    expect(sql).toContain("'updated'");
    expect(params).toEqual(['Reset your password', ['account'], ARTICLE_ID, USER_ID, ['title', 'tags']]);
  });
});
