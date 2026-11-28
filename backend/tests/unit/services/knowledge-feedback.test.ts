import { describe, it, expect, vi, beforeEach } from 'vitest';

// SQL behaviour is covered against PostgreSQL in
// tests/integration/knowledge-feedback.db.test.ts.

const { mockQuery, mockClientQuery, mockRelease, mockConnect } = vi.hoisted(() => {
  const mockClientQuery = vi.fn();
  const mockRelease = vi.fn();
  return {
    mockQuery: vi.fn(),
    mockClientQuery,
    mockRelease,
    mockConnect: vi.fn(async () => ({ query: mockClientQuery, release: mockRelease })),
  };
});

vi.mock('../../../src/config/database.js', () => ({
  pool: { query: mockQuery, connect: mockConnect },
}));

vi.mock('../../../src/services/tenant.js', () => ({
  tenantService: { getSchemaName: vi.fn((slug: string) => `tenant_${slug}`) },
}));

vi.mock('../../../src/utils/logger.js', () => ({
  logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../../../src/utils/cache.js', () => ({
  cacheService: {
    getOrSet: vi.fn((_key: string, fetcher: () => Promise<unknown>) => fetcher()),
    invalidateTenant: vi.fn().mockResolvedValue(0),
  },
}));

import { knowledgeService } from '../../../src/services/knowledge.js';
import { cacheService } from '../../../src/utils/cache.js';
import { NotFoundError, BadRequestError } from '../../../src/utils/errors.js';

const ARTICLE = '4f1b3b3e-8f52-4c53-9d0e-0d5c3b1f0a11';
const USER = '11111111-1111-4111-8111-111111111111';

/** The statements run on the transaction client, in order. */
const statements = () => mockClientQuery.mock.calls.map((call) => String(call[0]).trim());

function answer(status: string | null) {
  mockClientQuery.mockImplementation(async (sql: string) => {
    if (sql.includes('SELECT status')) return { rows: status ? [{ status }] : [] };
    if (sql.includes('INSERT INTO')) return { rows: [{ article_id: ARTICLE, user_id: USER, is_helpful: false }] };
    if (sql.includes('UPDATE')) return { rows: [{ helpful_count: 2, not_helpful_count: 1 }] };
    return { rows: [] };
  });
}

describe('KnowledgeService feedback', () => {
  beforeEach(() => vi.clearAllMocks());

  it('upserts the vote and recounts inside one transaction', async () => {
    answer('published');

    const result = await knowledgeService.submitFeedback('acme', ARTICLE, USER, {
      isHelpful: false,
      comment: 'Out of date',
    });

    expect(result).toMatchObject({ is_helpful: false, helpful_count: 2, not_helpful_count: 1 });
    const sql = statements();
    expect(sql).toHaveLength(5);
    expect(sql[0]).toBe('BEGIN');
    expect(sql[1]).toContain('FOR UPDATE');
    expect(sql[2]).toContain('INSERT INTO tenant_acme.kb_article_feedback');
    expect(sql[2]).toContain('ON CONFLICT (article_id, user_id) DO UPDATE');
    expect(sql[3]).toContain('helpful_count = f.helpful');
    expect(sql[4]).toBe('COMMIT');
    expect(mockClientQuery.mock.calls[2][1]).toEqual([ARTICLE, USER, false, 'Out of date']);
    expect(mockRelease).toHaveBeenCalledOnce();
    expect(cacheService.invalidateTenant).toHaveBeenCalledWith('acme', 'kb');
  });

  it.each([
    ['a missing article', null, NotFoundError],
    ['a draft article', 'draft', BadRequestError],
    ['an archived article', 'archived', BadRequestError],
  ])('rolls back and stores nothing for %s', async (_name, status, errorClass) => {
    answer(status);

    await expect(
      knowledgeService.submitFeedback('acme', ARTICLE, USER, { isHelpful: true })
    ).rejects.toThrow(errorClass);

    expect(statements().some((sql) => sql.includes('INSERT INTO'))).toBe(false);
    expect(statements().at(-1)).toBe('ROLLBACK');
    expect(mockRelease).toHaveBeenCalledOnce();
    expect(cacheService.invalidateTenant).not.toHaveBeenCalled();
  });

  it('treats a malformed article id as not found without querying', async () => {
    await expect(
      knowledgeService.submitFeedback('acme', 'nope', USER, { isHelpful: true })
    ).rejects.toThrow(NotFoundError);
    expect(mockConnect).not.toHaveBeenCalled();
  });
});

describe('KnowledgeService version history', () => {
  beforeEach(() => vi.clearAllMocks());

  it('writes the created entry in the same statement as the article', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ current_value: 1 }] })
      .mockResolvedValueOnce({ rows: [{ id: ARTICLE }] });

    await knowledgeService.createArticle('acme', { title: 'Title', content: 'Body', authorId: USER });

    const sql = String(mockQuery.mock.calls[1][0]);
    expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
    expect(sql).toContain("'created'");
  });

  it('increments the version and records the editing user in the update statement', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: ARTICLE, version: 2 }] });

    await knowledgeService.updateArticle('acme', ARTICLE, { title: 'New title' }, USER);

    expect(mockQuery).toHaveBeenCalledOnce();
    const [sql, values] = mockQuery.mock.calls[0];
    expect(sql).toContain('version = COALESCE(previous.version, 1) + 1');
    expect(sql).toContain('INSERT INTO tenant_acme.kb_article_history');
    expect(sql).toContain('$3::uuid');
    expect(values).toEqual(['New title', ARTICLE, USER]);
  });

  it('returns the entries of an existing article ordered newest first', async () => {
    const entries = [{ version: 2 }, { version: 1 }];
    mockQuery.mockResolvedValueOnce({ rows: [{ id: ARTICLE }] }).mockResolvedValueOnce({ rows: entries });

    await expect(knowledgeService.getArticleHistory('acme', ARTICLE)).resolves.toEqual(entries);

    const [sql, values] = mockQuery.mock.calls[1];
    expect(sql).toContain('ORDER BY h.version DESC, h.created_at DESC');
    expect(values).toEqual([ARTICLE]);
  });

  it('throws NotFoundError for the history of a missing article', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });

    await expect(knowledgeService.getArticleHistory('acme', ARTICLE)).rejects.toThrow(NotFoundError);
    expect(mockQuery).toHaveBeenCalledOnce();
  });
});
