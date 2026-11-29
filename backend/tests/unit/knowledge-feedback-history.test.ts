import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';

/**
 * KB feedback and version history: routes, validation and the queries the
 * service sends. What the SQL does to the data is covered against PostgreSQL in
 * tests/integration/knowledge-feedback-history.db.test.ts.
 */
const { query, clientQuery, release, requiredPermissions } = vi.hoisted(() => ({
  query: vi.fn(),
  clientQuery: vi.fn(),
  release: vi.fn(),
  requiredPermissions: [] as string[],
}));

vi.mock('../../src/config/database.js', () => ({
  pool: { query, connect: vi.fn(async () => ({ query: clientQuery, release })) },
}));

vi.mock('../../src/middleware/auth.js', () => ({
  requirePermission: (permission: string) => async (request: { user?: unknown }) => {
    requiredPermissions.push(permission);
    request.user = { userId: USER_ID, tenantSlug: 'acme', roles: [] };
  },
}));

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ARTICLE_ID = '22222222-2222-4222-8222-222222222222';

import { validationPlugin } from '../../src/middleware/validation.js';
import { errorHandlerPlugin } from '../../src/plugins/errorHandler.js';
import knowledgeRoutes from '../../src/routes/knowledge.js';
import { redis } from '../../src/config/redis.js';

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify();
  await app.register(errorHandlerPlugin);
  await app.register(validationPlugin);
  await app.register(knowledgeRoutes, { prefix: '/v1/kb' });
  await app.ready();
});
afterAll(async () => { await app.close(); });

beforeEach(async () => {
  query.mockReset();
  clientQuery.mockReset();
  release.mockReset();
  requiredPermissions.length = 0;
  await redis.flushdb();
});

const sentStatements = () => clientQuery.mock.calls.map((call) => String(call[0]).trim().split(/\s+/)[0]);

/** Answer the transaction's queries for an article in the given status (null: no article). */
function articleWithStatus(status: string | null) {
  clientQuery.mockImplementation(async (sql: string) => {
    if (sql.includes('SELECT status')) return { rows: status ? [{ status }] : [] };
    if (sql.includes('INSERT INTO')) return { rows: [{ id: 'vote-1', is_helpful: false }] };
    if (sql.includes('UPDATE')) return { rows: [{ helpful_count: 2, not_helpful_count: 1 }] };
    return { rows: [] };
  });
}

const vote = (payload: object, id = ARTICLE_ID) =>
  app.inject({ method: 'POST', url: `/v1/kb/${id}/feedback`, payload });

describe('POST /v1/kb/:articleId/feedback', () => {
  it('upserts the signed-in user vote and recounts in one transaction', async () => {
    articleWithStatus('published');

    const res = await vote({ isHelpful: false, comment: 'Outdated' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: 'vote-1', helpful_count: 2, not_helpful_count: 1 });
    expect(requiredPermissions).toEqual(['kb:read']);
    expect(sentStatements()).toEqual(['BEGIN', 'SELECT', 'INSERT', 'UPDATE', 'COMMIT']);
    const [, select, insert, recount] = clientQuery.mock.calls;
    expect(select[0]).toContain('FOR UPDATE');
    expect(insert[0]).toContain('tenant_acme.kb_article_feedback');
    expect(insert[0]).toContain('ON CONFLICT (article_id, user_id) DO UPDATE');
    expect(insert[1]).toEqual([ARTICLE_ID, USER_ID, false, 'Outdated']);
    expect(recount[0]).toContain('COUNT(*) FILTER (WHERE NOT is_helpful)');
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('stores no comment as null', async () => {
    articleWithStatus('published');

    expect((await vote({ isHelpful: true })).statusCode).toBe(200);
    expect(clientQuery.mock.calls[2][1]).toEqual([ARTICLE_ID, USER_ID, true, null]);
  });

  it('returns 404 for an article that does not exist and writes nothing', async () => {
    articleWithStatus(null);

    expect((await vote({ isHelpful: true })).statusCode).toBe(404);
    expect(sentStatements()).toEqual(['BEGIN', 'SELECT', 'ROLLBACK']);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it.each(['draft', 'archived', 'review'])('returns 400 for a %s article and writes nothing', async (status) => {
    articleWithStatus(status);

    expect((await vote({ isHelpful: true })).statusCode).toBe(400);
    expect(sentStatements()).toEqual(['BEGIN', 'SELECT', 'ROLLBACK']);
  });

  it.each([
    ['no vote', {}],
    ['a non-boolean vote', { isHelpful: 'yes' }],
    ['a comment over 2000 characters', { isHelpful: true, comment: 'x'.repeat(2001) }],
  ])('rejects %s with 400 before touching the database', async (_name, payload) => {
    expect((await vote(payload)).statusCode).toBe(400);
    expect(clientQuery).not.toHaveBeenCalled();
  });

  it('rejects an article id that is not a UUID with 400', async () => {
    expect((await vote({ isHelpful: true }, 'nope')).statusCode).toBe(400);
    expect(clientQuery).not.toHaveBeenCalled();
  });
});

describe('article changes write history', () => {
  it('create inserts the history entry in the same statement as the article', async () => {
    query
      .mockResolvedValueOnce({ rows: [{ current_value: 1 }] })
      .mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID, version: 1 }] });

    const res = await app.inject({
      method: 'POST', url: '/v1/kb', payload: { title: 'Reset a password', content: 'Steps' },
    });

    expect(res.statusCode).toBe(201);
    const [sql, values] = query.mock.calls[1];
    expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
    expect(sql).toContain("c.author_id, 'created'");
    expect(values[9]).toBe(USER_ID);
    expect(values[14]).toEqual(expect.arrayContaining(['title', 'content', 'status']));
  });

  it('update increments the version and records the user and the fields sent', async () => {
    query.mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID, version: 2 }] });

    const res = await app.inject({
      method: 'PUT', url: `/v1/kb/${ARTICLE_ID}`, payload: { title: 'Reset your password', status: 'published' },
    });

    expect(res.statusCode).toBe(200);
    const [sql, values] = query.mock.calls[0];
    expect(sql).toContain('version = COALESCE(previous.version, 1) + 1');
    expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
    expect(sql).toContain("$4::uuid, 'updated'");
    expect(values).toEqual(['Reset your password', 'published', ['title', 'status'], USER_ID, ARTICLE_ID]);
  });
});

describe('GET /v1/kb/:articleId/history', () => {
  const history = () => app.inject({ method: 'GET', url: `/v1/kb/${ARTICLE_ID}/history` });

  it('returns the entries as an array, newest first, with kb:read', async () => {
    const entries = [{ id: 'h2', version: 2 }, { id: 'h1', version: 1 }];
    query
      .mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID }] })
      .mockResolvedValueOnce({ rows: entries });

    const res = await history();

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(entries);
    expect(requiredPermissions).toEqual(['kb:read']);
    expect(query.mock.calls[1][0]).toContain('ORDER BY h.version DESC, h.created_at DESC');
    expect(query.mock.calls[1][1]).toEqual([ARTICLE_ID]);
  });

  it('returns 404 for an article that does not exist', async () => {
    query.mockResolvedValueOnce({ rows: [] });

    expect((await history()).statusCode).toBe(404);
  });
});
