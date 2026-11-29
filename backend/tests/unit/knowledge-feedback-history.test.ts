import { describe, it, expect, vi, beforeEach } from 'vitest';
import Fastify, { type FastifyRequest } from 'fastify';

/**
 * Knowledge base feedback and version history, with a mocked database.
 * The behaviour against PostgreSQL (upsert, counts, concurrency, history rows)
 * is covered by tests/integration/knowledge-feedback-history.db.test.ts.
 */
const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  clientQuery: vi.fn(),
  release: vi.fn(),
  invalidate: vi.fn(),
  permissions: [] as string[],
}));

vi.mock('../../src/config/database.js', () => ({
  pool: {
    query: mocks.query,
    connect: async () => ({ query: mocks.clientQuery, release: mocks.release }),
  },
}));

vi.mock('../../src/services/tenant.js', () => ({
  tenantService: { getSchemaName: (slug: string) => `tenant_${slug}` },
}));

vi.mock('../../src/utils/cache.js', () => ({
  cacheService: {
    getOrSet: vi.fn(async (_key: string, fetcher: () => Promise<unknown>) => fetcher()),
    invalidateTenant: mocks.invalidate,
  },
}));

vi.mock('../../src/middleware/auth.js', () => ({
  requirePermission: (permission: string) => {
    mocks.permissions.push(permission);
    return async (request: FastifyRequest) => {
      (request as { user: unknown }).user = { tenantSlug: 'acme', userId: 'user-1', roles: [] };
    };
  },
}));

import { knowledgeService } from '../../src/services/knowledge.js';
import knowledgeRoutes from '../../src/routes/knowledge.js';

const ID = '11111111-1111-4111-8111-111111111111';

/** Answers the statements of the feedback transaction */
function articleWithStatus(status: string | null) {
  mocks.clientQuery.mockImplementation(async (sql: string) => {
    if (sql.includes('SELECT status')) return { rows: status ? [{ status }] : [] };
    if (sql.includes('INSERT INTO')) return { rows: [{ article_id: ID, is_helpful: false }] };
    if (sql.includes('UPDATE')) return { rows: [{ helpful_count: 2, not_helpful_count: 1 }] };
    return { rows: [] };
  });
}

const statements = () => mocks.clientQuery.mock.calls.map((c) => String(c[0]));

async function buildApp() {
  const app = Fastify();
  await app.register(knowledgeRoutes, { prefix: '/v1/kb' });
  return app;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('submitFeedback', () => {
  const vote = () => knowledgeService.submitFeedback('acme', ID, 'user-1', { isHelpful: false, comment: 'Old' });

  it('locks the article, upserts the vote and recounts in one transaction', async () => {
    articleWithStatus('published');

    await expect(vote()).resolves.toMatchObject({ helpful_count: 2, not_helpful_count: 1 });

    const sql = statements();
    expect(sql).toHaveLength(5);
    expect(sql[0]).toBe('BEGIN');
    expect(sql[1]).toContain('FOR UPDATE');
    expect(sql[2]).toContain('ON CONFLICT (article_id, user_id)');
    expect(sql[3]).toContain('FROM tenant_acme.kb_article_feedback');
    expect(sql[4]).toBe('COMMIT');
    expect(mocks.clientQuery.mock.calls[2][1]).toEqual([ID, 'user-1', false, 'Old']);
    expect(mocks.invalidate).toHaveBeenCalledWith('acme', 'kb');
    expect(mocks.release).toHaveBeenCalledOnce();
  });

  it.each([
    [null, 404],
    ['draft', 400],
    ['archived', 400],
  ])('stores nothing when the article status is %s', async (status, statusCode) => {
    articleWithStatus(status);

    await expect(vote()).rejects.toMatchObject({ statusCode });

    expect(statements().at(-1)).toBe('ROLLBACK');
    expect(statements().some((s) => s.includes('INSERT'))).toBe(false);
    expect(mocks.release).toHaveBeenCalledOnce();
  });
});

describe('version history writes', () => {
  it('writes the create entry in the same statement as the article', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ current_value: 1 }] })
      .mockResolvedValueOnce({ rows: [{ id: ID }] });

    await knowledgeService.createArticle('acme', { title: 'Title', content: 'Text', authorId: 'user-1' });

    expect(mocks.query.mock.calls[1][0]).toContain('INSERT INTO tenant_acme.kb_article_history');
    expect(mocks.query.mock.calls[1][0]).toContain("'created'");
  });

  it('increments the version and writes the update entry with the editor', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ id: ID, version: 2 }] });

    await knowledgeService.updateArticle('acme', ID, { title: 'New title' }, 'editor-1');

    const [sql, values] = mocks.query.mock.calls[0];
    expect(sql).toContain('version = COALESCE(a.version, 1) + 1');
    expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
    expect(sql).toContain('$3::uuid');
    expect(values).toEqual(['New title', ID, 'editor-1']);
  });
});

describe('getArticleHistory', () => {
  it('returns the entries of the article, newest first', async () => {
    const rows = [{ version: 2 }, { version: 1 }];
    mocks.query.mockResolvedValueOnce({ rows: [{ id: ID }] }).mockResolvedValueOnce({ rows });

    await expect(knowledgeService.getArticleHistory('acme', ID)).resolves.toEqual(rows);

    expect(mocks.query.mock.calls[1][0]).toContain('ORDER BY h.version DESC, h.created_at DESC');
    expect(mocks.query.mock.calls[1][1]).toEqual([ID]);
  });

  it('throws 404 for an article that does not exist', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [] });

    await expect(knowledgeService.getArticleHistory('acme', ID)).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('routes', () => {
  it('POST /:articleId/feedback needs kb:read and votes as the signed-in user', async () => {
    const submit = vi.spyOn(knowledgeService, 'submitFeedback').mockResolvedValue({} as never);
    mocks.permissions.length = 0;
    const app = await buildApp();

    const res = await app.inject({
      method: 'POST',
      url: `/v1/kb/${ID}/feedback`,
      payload: { isHelpful: true, comment: 'Thanks', userId: 'someone-else' },
    });

    expect(res.statusCode).toBe(200);
    expect(submit).toHaveBeenCalledWith('acme', ID, 'user-1', { isHelpful: true, comment: 'Thanks' });
    expect(mocks.permissions.filter((p) => p === 'kb:read').length).toBeGreaterThan(0);
    submit.mockRestore();
    await app.close();
  });

  it.each([{}, { isHelpful: 'true' }, { isHelpful: true, comment: 'x'.repeat(2001) }])(
    'POST /:articleId/feedback rejects an invalid body (%#)',
    async (payload) => {
      const submit = vi.spyOn(knowledgeService, 'submitFeedback');
      const app = await buildApp();

      const res = await app.inject({ method: 'POST', url: `/v1/kb/${ID}/feedback`, payload });

      expect(res.statusCode).toBe(400);
      expect(submit).not.toHaveBeenCalled();
      submit.mockRestore();
      await app.close();
    }
  );

  it('GET /:articleId/history returns a plain array', async () => {
    const history = vi.spyOn(knowledgeService, 'getArticleHistory').mockResolvedValue([{ version: 1 }] as never);
    const app = await buildApp();

    const res = await app.inject({ method: 'GET', url: `/v1/kb/${ID}/history` });

    expect(res.json()).toEqual([{ version: 1 }]);
    expect(history).toHaveBeenCalledWith('acme', ID);
    history.mockRestore();
    await app.close();
  });

  it('PUT /:articleId records the signed-in user as the editor', async () => {
    const update = vi.spyOn(knowledgeService, 'updateArticle').mockResolvedValue({} as never);
    const app = await buildApp();

    await app.inject({ method: 'PUT', url: `/v1/kb/${ID}`, payload: { title: 'New title' } });

    expect(update).toHaveBeenCalledWith('acme', ID, { title: 'New title' }, 'user-1');
    update.mockRestore();
    await app.close();
  });
});
