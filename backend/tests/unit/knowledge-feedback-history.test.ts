import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import { pool } from '../../src/config/database.js';
import { knowledgeService } from '../../src/services/knowledge.js';
import { tenantService } from '../../src/services/tenant.js';
import { cacheService } from '../../src/utils/cache.js';
import { validationPlugin } from '../../src/middleware/validation.js';
import knowledgeRoutes from '../../src/routes/knowledge.js';
import { NotFoundError, BadRequestError } from '../../src/utils/errors.js';

// Behaviour that needs a real database is covered by
// tests/integration/knowledge-feedback-history.db.test.ts
vi.mock('../../src/config/database.js', () => ({ pool: { query: vi.fn(), connect: vi.fn() } }));
vi.mock('../../src/services/tenant.js', () => ({
  tenantService: { getSchemaName: vi.fn(() => 'tenant_acme') },
}));
vi.mock('../../src/utils/logger.js');
vi.mock('../../src/middleware/auth.js', () => ({
  requirePermission: (permission: string) => async (request: any, reply: any) => {
    request.user = { tenantSlug: 'acme', userId: 'user-1' };
    reply.header('x-required-permission', permission);
  },
}));

const ARTICLE_ID = '4f1b3b3e-8f52-4c53-9d0e-0d5c3b1f0a11';
const query = pool.query as unknown as ReturnType<typeof vi.fn>;
const connect = pool.connect as unknown as ReturnType<typeof vi.fn>;

function mockClient(status: string | null) {
  const client = {
    query: vi.fn(async (sql: string) => {
      if (sql.startsWith('SELECT status')) return { rows: status ? [{ status }] : [] };
      if (sql.startsWith('INSERT INTO')) return { rows: [{ id: 'f1', is_helpful: false }] };
      if (sql.startsWith('UPDATE')) return { rows: [{ helpful_count: 0, not_helpful_count: 1 }] };
      return { rows: [] };
    }),
    release: vi.fn(),
  };
  connect.mockResolvedValue(client);
  return client;
}

const statements = (client: ReturnType<typeof mockClient>) =>
  client.query.mock.calls.map((c) => (c[0] as string).trim().split(/\s+/)[0]);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(tenantService.getSchemaName).mockReturnValue('tenant_acme');
  vi.spyOn(cacheService, 'invalidateTenant').mockResolvedValue(0);
});

describe('knowledgeService.submitFeedback', () => {
  it('upserts the vote and recounts in one transaction, then clears the cache', async () => {
    const client = mockClient('published');

    const result = await knowledgeService.submitFeedback('acme', ARTICLE_ID, 'user-1', {
      isHelpful: false,
      comment: 'Out of date',
    });

    expect(statements(client)).toEqual(['BEGIN', 'SELECT', 'INSERT', 'UPDATE', 'COMMIT']);
    const calls = client.query.mock.calls as unknown as Array<[string, unknown[]]>;
    expect(calls[1][0]).toContain('FOR UPDATE');
    expect(calls[2][0]).toContain('ON CONFLICT (article_id, user_id) DO UPDATE');
    expect(calls[2][1]).toEqual([ARTICLE_ID, 'user-1', false, 'Out of date']);
    expect(calls[3][0]).toContain('FROM tenant_acme.kb_article_feedback');
    expect(result).toMatchObject({ helpful_count: 0, not_helpful_count: 1 });
    expect(cacheService.invalidateTenant).toHaveBeenCalledWith('acme', 'kb');
    expect(client.release).toHaveBeenCalled();
  });

  it.each([
    [null, NotFoundError],
    ['draft', BadRequestError],
    ['archived', BadRequestError],
  ])('rolls back without storing a vote when the article status is %s', async (status, error) => {
    const client = mockClient(status);

    await expect(
      knowledgeService.submitFeedback('acme', ARTICLE_ID, 'user-1', { isHelpful: true })
    ).rejects.toThrow(error);

    expect(statements(client)).toEqual(['BEGIN', 'SELECT', 'ROLLBACK']);
    expect(client.release).toHaveBeenCalled();
  });
});

describe('knowledge history', () => {
  it('writes the history entry in the same statement as the new article', async () => {
    query
      .mockResolvedValueOnce({ rows: [{ current_value: 1 }] })
      .mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID }] });

    await knowledgeService.createArticle('acme', { title: 'A title', content: 'Text', authorId: 'user-1' });

    const sql = query.mock.calls[1][0] as string;
    expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
    expect(sql).toContain("'created'");
  });

  it('increments the version and records the editor in the same statement as an update', async () => {
    query.mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID, version: 2 }] });

    await knowledgeService.updateArticle('acme', ARTICLE_ID, { title: 'New title' }, 'user-2');

    expect(query).toHaveBeenCalledTimes(1);
    const [sql, values] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('version = COALESCE(a.version, 1) + 1');
    expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
    expect(sql).toContain("'updated'");
    expect(values.slice(0, 3)).toEqual(['New title', ARTICLE_ID, 'user-2']);
  });

  it('returns entries ordered newest first', async () => {
    query
      .mockResolvedValueOnce({ rows: [{ id: ARTICLE_ID }] })
      .mockResolvedValueOnce({ rows: [{ version: 2 }, { version: 1 }] });

    const history = await knowledgeService.getArticleHistory('acme', ARTICLE_ID);

    expect(history).toEqual([{ version: 2 }, { version: 1 }]);
    expect(query.mock.calls[1][0]).toContain('ORDER BY h.version DESC, h.created_at DESC');
  });

  it('throws NotFoundError for a missing article', async () => {
    query.mockResolvedValueOnce({ rows: [] });

    await expect(knowledgeService.getArticleHistory('acme', ARTICLE_ID)).rejects.toThrow(NotFoundError);
  });
});

describe('feedback and history routes', () => {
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

  it('POST /:articleId/feedback needs kb:read and passes the signed-in user', async () => {
    const submit = vi.spyOn(knowledgeService, 'submitFeedback').mockResolvedValue({} as any);

    const res = await app.inject({
      method: 'POST',
      url: `/v1/kb/${ARTICLE_ID}/feedback`,
      payload: { isHelpful: true, comment: 'Thanks', userId: 'someone-else' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['x-required-permission']).toBe('kb:read');
    expect(submit).toHaveBeenCalledWith('acme', ARTICLE_ID, 'user-1', { isHelpful: true, comment: 'Thanks' });
    submit.mockRestore();
  });

  it.each([
    [ARTICLE_ID, {}],
    [ARTICLE_ID, { isHelpful: 'true' }],
    [ARTICLE_ID, { isHelpful: true, comment: 'x'.repeat(2001) }],
    ['not-a-uuid', { isHelpful: true }],
  ])('POST /%s/feedback rejects invalid input with 400', async (id, payload) => {
    const submit = vi.spyOn(knowledgeService, 'submitFeedback');

    const res = await app.inject({ method: 'POST', url: `/v1/kb/${id}/feedback`, payload });

    expect(res.statusCode).toBe(400);
    expect(submit).not.toHaveBeenCalled();
    submit.mockRestore();
  });

  it('GET /:articleId/history needs kb:read and returns an array', async () => {
    const history = vi.spyOn(knowledgeService, 'getArticleHistory').mockResolvedValue([{ version: 1 }]);

    const res = await app.inject({ method: 'GET', url: `/v1/kb/${ARTICLE_ID}/history` });

    expect(res.statusCode).toBe(200);
    expect(res.headers['x-required-permission']).toBe('kb:read');
    expect(res.json()).toEqual([{ version: 1 }]);
    history.mockRestore();
  });

  it('PUT /:articleId records the signed-in user as the editor', async () => {
    const update = vi.spyOn(knowledgeService, 'updateArticle').mockResolvedValue({} as any);

    await app.inject({ method: 'PUT', url: `/v1/kb/${ARTICLE_ID}`, payload: { title: 'New title' } });

    expect(update).toHaveBeenCalledWith('acme', ARTICLE_ID, { title: 'New title' }, 'user-1');
    update.mockRestore();
  });
});
