import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';

// Real knowledge routes, validation and service; only the database, cache and auth are mocked.
const mocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  clientQuery: vi.fn(),
  release: vi.fn(),
  invalidateTenant: vi.fn(),
  permissions: [] as string[],
}));

vi.mock('../../src/config/database.js', () => ({
  pool: {
    query: mocks.poolQuery,
    connect: vi.fn(async () => ({ query: mocks.clientQuery, release: mocks.release })),
  },
}));

vi.mock('../../src/utils/cache.js', () => ({
  cacheService: {
    getOrSet: vi.fn(async (_key: string, fetcher: () => Promise<unknown>) => fetcher()),
    invalidateTenant: mocks.invalidateTenant,
  },
}));

vi.mock('../../src/services/tenant.js', () => ({
  tenantService: { getSchemaName: (slug: string) => `tenant_${slug}` },
}));

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ARTICLE_ID = '22222222-2222-4222-8222-222222222222';

vi.mock('../../src/middleware/auth.js', () => ({
  requirePermission: (permission: string) => async (request: { user?: unknown; routeOptions: { url?: string }; method: string }) => {
    mocks.permissions.push(`${request.method} ${request.routeOptions.url} ${permission}`);
    request.user = { userId: USER_ID, tenantSlug: 'acme', email: 'a@acme.test', roles: ['requester'] };
  },
}));

import knowledgeRoutes from '../../src/routes/knowledge.js';
import { validationPlugin } from '../../src/middleware/validation.js';

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify();
  await app.register(validationPlugin);
  await app.register(knowledgeRoutes, { prefix: '/v1/kb' });
  await app.ready();
});
afterAll(async () => { await app.close(); });

beforeEach(() => {
  mocks.poolQuery.mockReset();
  mocks.clientQuery.mockReset();
  mocks.release.mockReset();
  mocks.invalidateTenant.mockReset().mockResolvedValue(0);
  mocks.permissions.length = 0;
});

/** SQL of every statement sent on the transaction client, whitespace collapsed. */
const transactionSql = () => mocks.clientQuery.mock.calls.map((c) => String(c[0]).replace(/\s+/g, ' ').trim());

function answerFeedbackQueries(status: string | null) {
  mocks.clientQuery.mockImplementation(async (sql: string, values?: unknown[]) => {
    if (sql.includes('SELECT status')) return { rows: status ? [{ status }] : [] };
    if (sql.includes('INSERT INTO')) {
      return { rows: [{ article_id: values![0], user_id: values![1], is_helpful: values![2], comment: values![3] }] };
    }
    if (sql.includes('UPDATE')) return { rows: [{ helpful_count: 3, not_helpful_count: 1 }] };
    return { rows: [] };
  });
}

const vote = (payload: object, articleId = ARTICLE_ID) =>
  app.inject({ method: 'POST', url: `/v1/kb/${articleId}/feedback`, payload });

describe('POST /v1/kb/:articleId/feedback', () => {
  it('stores the vote and comment for the signed-in user and returns the counts', async () => {
    answerFeedbackQueries('published');

    const res = await vote({ isHelpful: true, comment: 'Solved it' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      article_id: ARTICLE_ID,
      user_id: USER_ID,
      is_helpful: true,
      comment: 'Solved it',
      helpful_count: 3,
      not_helpful_count: 1,
    });
    expect(mocks.permissions).toEqual(['POST /v1/kb/:articleId/feedback kb:read']);
  });

  it('ignores a user id sent in the body', async () => {
    answerFeedbackQueries('published');

    const res = await vote({ isHelpful: false, userId: '33333333-3333-4333-8333-333333333333' });

    expect(res.json().user_id).toBe(USER_ID);
    expect(res.json().comment).toBeNull();
  });

  it('replaces an earlier vote and recounts from the stored votes in one locked transaction', async () => {
    answerFeedbackQueries('published');

    await vote({ isHelpful: false });

    const sql = transactionSql();
    expect(sql).toHaveLength(5);
    expect(sql[0]).toBe('BEGIN');
    expect(sql[1]).toContain('FROM tenant_acme.kb_articles WHERE id = $1 FOR UPDATE');
    expect(sql[2]).toContain('ON CONFLICT (article_id, user_id) DO UPDATE');
    expect(sql[2]).toContain('is_helpful = EXCLUDED.is_helpful, comment = EXCLUDED.comment');
    expect(sql[3]).toContain('SET (helpful_count, not_helpful_count)');
    expect(sql[3]).toContain('COUNT(*) FILTER (WHERE is_helpful), COUNT(*) FILTER (WHERE NOT is_helpful)');
    expect(sql[3]).toContain('FROM tenant_acme.kb_article_feedback WHERE article_id = $1');
    expect(sql[4]).toBe('COMMIT');
    expect(mocks.release).toHaveBeenCalledTimes(1);
    expect(mocks.invalidateTenant).toHaveBeenCalledWith('acme', 'kb');
  });

  it.each([
    [null, 404],
    ['draft', 400],
    ['archived', 400],
  ])('article status %s -> %i and nothing is written', async (status, expected) => {
    answerFeedbackQueries(status);

    const res = await vote({ isHelpful: true });

    expect(res.statusCode).toBe(expected);
    expect(transactionSql()).toEqual(['BEGIN', expect.stringContaining('SELECT status'), 'ROLLBACK']);
    expect(mocks.release).toHaveBeenCalledTimes(1);
    expect(mocks.invalidateTenant).not.toHaveBeenCalled();
  });

  it.each([
    ['missing isHelpful', {}],
    ['non-boolean isHelpful', { isHelpful: 'yes' }],
    ['comment too long', { isHelpful: true, comment: 'x'.repeat(2001) }],
  ])('%s -> 400', async (_name, payload) => {
    const res = await vote(payload);

    expect(res.statusCode).toBe(400);
    expect(mocks.clientQuery).not.toHaveBeenCalled();
  });

  it('rejects an article id that is not a UUID', async () => {
    const res = await vote({ isHelpful: true }, 'not-a-uuid');

    expect(res.statusCode).toBe(400);
    expect(mocks.clientQuery).not.toHaveBeenCalled();
  });
});

describe('version history is written', () => {
  it('on create, in the same statement as the article, with author, action and changed fields', async () => {
    mocks.poolQuery
      .mockResolvedValueOnce({ rows: [{ current_value: 1 }] })
      .mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID, version: 1 }] });

    const res = await app.inject({
      method: 'POST',
      url: '/v1/kb',
      payload: { title: 'Reset a password', content: 'Steps' },
    });

    expect(res.statusCode).toBe(201);
    const [sql, values] = mocks.poolQuery.mock.calls[1];
    expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
    expect(sql).toContain("c.version, c.author_id, 'created', c.content");
    expect(sql).toContain("jsonb_build_object('from', NULL, 'to', f.value)");
    expect(values[9]).toBe(USER_ID);
  });

  it('on update, increments the version and records the editor', async () => {
    mocks.poolQuery.mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID, version: 2 }] });

    const res = await app.inject({
      method: 'PUT',
      url: `/v1/kb/${ARTICLE_ID}`,
      payload: { title: 'Reset your password' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().version).toBe(2);
    expect(mocks.poolQuery).toHaveBeenCalledTimes(1);
    const [sql, values] = mocks.poolQuery.mock.calls[0];
    expect(sql).toContain('version = COALESCE(a.version, 1) + 1');
    expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
    expect(sql).toContain("u.version, $3::uuid, 'updated', u.content");
    expect(sql).toContain('n.value IS DISTINCT FROM o.value');
    expect(values).toEqual(['Reset your password', ARTICLE_ID, USER_ID]);
  });
});

describe('GET /v1/kb/:articleId/history', () => {
  const history = (articleId = ARTICLE_ID) => app.inject({ method: 'GET', url: `/v1/kb/${articleId}/history` });

  it('returns the entries of that article as an array, newest first', async () => {
    const rows = [
      { id: 'h2', article_id: ARTICLE_ID, version: 2, action: 'updated', changed_by_name: 'Ada' },
      { id: 'h1', article_id: ARTICLE_ID, version: 1, action: 'created', changed_by_name: 'Ada' },
    ];
    mocks.poolQuery
      .mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID }] })
      .mockResolvedValueOnce({ rows });

    const res = await history();

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(rows);
    const [sql, values] = mocks.poolQuery.mock.calls[1];
    expect(sql).toContain('WHERE h.article_id = $1');
    expect(sql).toContain('ORDER BY h.version DESC, h.created_at DESC');
    expect(values).toEqual([ARTICLE_ID]);
    expect(mocks.permissions).toEqual(['GET /v1/kb/:articleId/history kb:read']);
  });

  it('returns 404 for an article that does not exist', async () => {
    mocks.poolQuery.mockResolvedValueOnce({ rows: [] });

    const res = await history();

    expect(res.statusCode).toBe(404);
    expect(mocks.poolQuery).toHaveBeenCalledTimes(1);
  });

  it('rejects an article id that is not a UUID', async () => {
    const res = await history('not-a-uuid');

    expect(res.statusCode).toBe(400);
    expect(mocks.poolQuery).not.toHaveBeenCalled();
  });
});
