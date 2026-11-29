import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';

// Behaviour of the feedback and history endpoints with the database mocked.
// The SQL itself is exercised in tests/integration/knowledge-feedback.db.test.ts.

const USER = '11111111-1111-4111-8111-111111111111';
const ARTICLE = '4f1b3b3e-8f52-4c53-9d0e-0d5c3b1f0a11';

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

vi.mock('../../src/middleware/auth.js', () => ({
  requirePermission: (permission: string) => async (request: { user?: unknown }) => {
    db.permissions.push(permission);
    request.user = { userId: USER, tenantSlug: 'acme', roles: ['requester'] };
  },
}));

import { errorHandlerPlugin } from '../../src/plugins/errorHandler.js';
import { validationPlugin } from '../../src/middleware/validation.js';
import knowledgeRoutes from '../../src/routes/knowledge.js';

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify();
  await app.register(errorHandlerPlugin);
  await app.register(validationPlugin);
  await app.register(knowledgeRoutes, { prefix: '/v1/kb' });
  await app.ready();
});
afterAll(async () => { await app.close(); });

beforeEach(() => {
  db.query.mockReset();
  db.clientQuery.mockReset();
  db.release.mockReset();
  db.permissions.length = 0;
});

/** Answers the transaction's statements; `status` undefined means the article does not exist. */
function articleWithStatus(status: string | undefined) {
  db.clientQuery.mockImplementation(async (sql: string, params: unknown[] = []) => {
    if (sql.startsWith('SELECT status')) return { rows: status ? [{ status }] : [] };
    if (sql.startsWith('INSERT')) {
      return { rows: [{ article_id: params[0], user_id: params[1], is_helpful: params[2], comment: params[3] }] };
    }
    if (sql.startsWith('UPDATE')) return { rows: [{ helpful_count: 1, not_helpful_count: 0 }] };
    return { rows: [] };
  });
}

const statements = () => db.clientQuery.mock.calls.map((c) => String(c[0]).trim().split(/\s+/)[0]);

const post = (payload: object, id = ARTICLE) =>
  app.inject({ method: 'POST', url: `/v1/kb/${id}/feedback`, payload });

describe('POST /v1/kb/:articleId/feedback', () => {
  it('upserts the signed-in user vote and recounts in one transaction', async () => {
    articleWithStatus('published');
    const res = await post({ isHelpful: true, comment: 'Solved it' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      article_id: ARTICLE,
      user_id: USER,
      is_helpful: true,
      comment: 'Solved it',
      helpful_count: 1,
      not_helpful_count: 0,
    });
    expect(db.permissions).toEqual(['kb:read']);
    expect(statements()).toEqual(['BEGIN', 'SELECT', 'INSERT', 'UPDATE', 'COMMIT']);
    const sql = db.clientQuery.mock.calls.map((c) => String(c[0]));
    expect(sql[1]).toContain('FOR UPDATE');
    expect(sql[2]).toContain('ON CONFLICT (article_id, user_id) DO UPDATE');
    expect(sql[3]).toContain('kb_article_feedback');
    expect(db.release).toHaveBeenCalledTimes(1);
  });

  it('accepts a vote without a comment', async () => {
    articleWithStatus('published');
    const res = await post({ isHelpful: false });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ is_helpful: false, comment: null });
  });

  it.each([
    [undefined, 404],
    ['draft', 400],
    ['archived', 400],
  ])('rejects an article with status %s with %i and rolls back', async (status, code) => {
    articleWithStatus(status);
    const res = await post({ isHelpful: true });

    expect(res.statusCode).toBe(code);
    expect(statements()).toEqual(['BEGIN', 'SELECT', 'ROLLBACK']);
    expect(db.release).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['no vote', {}],
    ['a vote that is not a boolean', { isHelpful: 'yes' }],
    ['an over-long comment', { isHelpful: true, comment: 'x'.repeat(5001) }],
  ])('rejects %s with 400', async (_name, payload) => {
    const res = await post(payload);

    expect(res.statusCode).toBe(400);
    expect(db.clientQuery).not.toHaveBeenCalled();
  });

  it('rejects a malformed article id with 400', async () => {
    const res = await post({ isHelpful: true }, 'not-a-uuid');

    expect(res.statusCode).toBe(400);
    expect(db.clientQuery).not.toHaveBeenCalled();
  });
});

describe('GET /v1/kb/:articleId/history', () => {
  const get = () => app.inject({ method: 'GET', url: `/v1/kb/${ARTICLE}/history` });

  it('returns the entries as an array, ordered newest first', async () => {
    const entries = [{ id: 'h2', version: 2 }, { id: 'h1', version: 1 }];
    db.query.mockResolvedValueOnce({ rows: [{ id: ARTICLE }] }).mockResolvedValueOnce({ rows: entries });
    const res = await get();

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(entries);
    expect(db.permissions).toEqual(['kb:read']);
    expect(db.query.mock.calls[1][0]).toContain('ORDER BY h.version DESC, h.created_at DESC');
    expect(db.query.mock.calls[1][1]).toEqual([ARTICLE]);
  });

  it('returns 404 for a missing article', async () => {
    db.query.mockResolvedValueOnce({ rows: [] });

    expect((await get()).statusCode).toBe(404);
  });
});

describe('article history writes', () => {
  it('create writes the history entry in the same statement as the article', async () => {
    db.query
      .mockResolvedValueOnce({ rows: [{ current_value: 1 }] })
      .mockResolvedValueOnce({ rows: [{ id: ARTICLE, version: 1 }] });
    const res = await app.inject({
      method: 'POST',
      url: '/v1/kb',
      payload: { title: 'A new article', content: 'Text' },
    });

    expect(res.statusCode).toBe(201);
    const [sql, params] = db.query.mock.calls[1];
    expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
    expect(sql).toContain("'created'");
    expect(params[9]).toBe(USER);
  });

  it('update increments the version and records the signed-in user', async () => {
    db.query.mockResolvedValueOnce({ rows: [{ id: ARTICLE, version: 2 }] });
    const res = await app.inject({
      method: 'PUT',
      url: `/v1/kb/${ARTICLE}`,
      payload: { title: 'A better title' },
    });

    expect(res.statusCode).toBe(200);
    const [sql, params] = db.query.mock.calls[0];
    expect(sql).toContain('version = COALESCE(a.version, 1) + 1');
    expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
    expect(sql).toContain("'updated'");
    expect(params.slice(0, 3)).toEqual(['A better title', ARTICLE, USER]);
  });
});
