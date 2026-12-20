import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock dependencies before importing service
const mockQuery = vi.fn();
const mockConnect = vi.fn();

vi.mock('../../../src/config/database.js', () => ({
  pool: {
    query: (...args: unknown[]) => mockQuery(...args),
    connect: (...args: unknown[]) => mockConnect(...args),
  },
}));

vi.mock('../../../src/services/tenant.js', () => ({
  tenantService: {
    getSchemaName: (slug: string) => `tenant_${slug}`,
  },
}));

vi.mock('../../../src/utils/cache.js', () => ({
  cacheService: {
    getOrSet: vi.fn(async (_key: string, fetcher: () => Promise<unknown>) => fetcher()),
    invalidateTenant: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('../../../src/utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('../../../src/utils/contentSanitization.js', () => ({
  sanitizeMarkdown: (content: string) => content,
}));

import { knowledgeService } from '../../../src/services/knowledge.js';
import { NotFoundError, BadRequestError } from '../../../src/utils/errors.js';

describe('KnowledgeService', () => {
  const tenantSlug = 'test';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ==================
  // LIST ARTICLES
  // ==================
  describe('listArticles', () => {
    it('should list articles with pagination', async () => {
      mockQuery
        .mockResolvedValueOnce({
          rows: [
            { id: 'art-1', title: 'How to Reset Password', total_count: '10', author_id: 'user-1' },
            { id: 'art-2', title: 'VPN Setup Guide', total_count: '10', author_id: 'user-2' },
          ],
        })
        .mockResolvedValueOnce({
          rows: [
            { id: 'user-1', name: 'John', email: 'john@test.com' },
            { id: 'user-2', name: 'Jane', email: 'jane@test.com' },
          ],
        });

      const result = await knowledgeService.listArticles(tenantSlug, {}, { page: 1, perPage: 10 });

      expect(result.total).toBe(10);
      expect(result.articles).toHaveLength(2);
      expect(result.page).toBe(1);
      expect(result.perPage).toBe(10);
      expect(result.pages).toBe(1);
    });

    it('should filter by category', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await knowledgeService.listArticles(tenantSlug, { category: 'cat-1' });

      expect(mockQuery.mock.calls[0][0]).toContain('a.category_id = $1');
      expect(mockQuery.mock.calls[0][1]).toContain('cat-1');
    });

    it('should filter by status', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await knowledgeService.listArticles(tenantSlug, { status: 'published' });

      expect(mockQuery.mock.calls[0][0]).toContain('a.status = $1');
      expect(mockQuery.mock.calls[0][1]).toContain('published');
    });

    it('should filter by type', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await knowledgeService.listArticles(tenantSlug, { type: 'how_to' });

      expect(mockQuery.mock.calls[0][0]).toContain('a.type = $1');
    });

    it('should filter by visibility', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await knowledgeService.listArticles(tenantSlug, { visibility: 'public' });

      expect(mockQuery.mock.calls[0][0]).toContain('a.visibility = $1');
    });

    it('should search with full-text query', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await knowledgeService.listArticles(tenantSlug, { q: 'password reset' });

      expect(mockQuery.mock.calls[0][0]).toContain('to_tsvector');
      expect(mockQuery.mock.calls[0][0]).toContain('plainto_tsquery');
      expect(mockQuery.mock.calls[0][1]).toContain('password reset');
    });

    it('should filter by tags', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await knowledgeService.listArticles(tenantSlug, { tags: ['security', 'password'] });

      expect(mockQuery.mock.calls[0][0]).toContain('a.tags && $1');
      expect(mockQuery.mock.calls[0][1][0]).toEqual(['security', 'password']);
    });

    it('should combine multiple filters', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await knowledgeService.listArticles(
        tenantSlug,
        { status: 'published', type: 'how_to', visibility: 'public' }
      );

      expect(mockQuery.mock.calls[0][0]).toContain('a.status = $1');
      expect(mockQuery.mock.calls[0][0]).toContain('a.type = $2');
      expect(mockQuery.mock.calls[0][0]).toContain('a.visibility = $3');
    });

    it('should batch fetch users for articles', async () => {
      mockQuery
        .mockResolvedValueOnce({
          rows: [
            { id: 'art-1', author_id: 'user-1', reviewer_id: 'user-2', published_by: 'user-1', total_count: '1' },
          ],
        })
        .mockResolvedValueOnce({
          rows: [
            { id: 'user-1', name: 'Author', email: 'author@test.com' },
            { id: 'user-2', name: 'Reviewer', email: 'reviewer@test.com' },
          ],
        });

      const result = await knowledgeService.listArticles(tenantSlug);

      expect(result.articles[0]).toHaveProperty('author');
      expect(result.articles[0]).toHaveProperty('reviewer');
      expect(result.articles[0]).toHaveProperty('publisher');
      // Raw IDs should be cleaned up
      expect(result.articles[0]).not.toHaveProperty('author_id');
    });

    it('should return empty results correctly', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      const result = await knowledgeService.listArticles(tenantSlug);

      expect(result.total).toBe(0);
      expect(result.articles).toHaveLength(0);
    });
  });

  // ==================
  // GET ARTICLE BY ID
  // ==================
  describe('getArticleById', () => {
    it('should get article by ID with related data', async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [{
          id: 'art-1',
          title: 'How to Reset Password',
          category_id: 'cat-1',
          category_name: 'Security',
          category_slug: 'security',
          category_icon: 'shield',
          category_description: 'Security articles',
          author_id: 'user-1',
          author_name: 'John',
          author_email: 'john@test.com',
          author_avatar: 'avatar.png',
          reviewer_id: 'user-2',
          reviewer_name: 'Jane',
          reviewer_email: 'jane@test.com',
          publisher_id: 'user-1',
          publisher_name: 'John',
        }],
      });

      const result = await knowledgeService.getArticleById(tenantSlug, 'art-1');

      expect(result).toHaveProperty('title', 'How to Reset Password');
      expect(result.category).toEqual({
        id: 'cat-1',
        name: 'Security',
        slug: 'security',
        icon: 'shield',
        description: 'Security articles',
      });
      expect(result.author).toEqual({
        id: 'user-1',
        name: 'John',
        email: 'john@test.com',
        avatar: 'avatar.png',
      });
      expect(result.reviewer).toEqual({
        id: 'user-2',
        name: 'Jane',
        email: 'jane@test.com',
      });
      expect(result.publisher).toEqual({
        id: 'user-1',
        name: 'John',
      });
    });

    it('should throw NotFoundError if article not found', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await expect(knowledgeService.getArticleById(tenantSlug, 'nonexistent')).rejects.toThrow(
        NotFoundError
      );
    });

    it('should handle article without category', async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [{
          id: 'art-1',
          title: 'Uncategorized Article',
          category_id: null,
          author_id: 'user-1',
          author_name: 'John',
          author_email: 'john@test.com',
          author_avatar: null,
          reviewer_id: null,
          publisher_id: null,
        }],
      });

      const result = await knowledgeService.getArticleById(tenantSlug, 'art-1');

      expect(result.category).toBeNull();
      expect(result.reviewer).toBeNull();
      expect(result.publisher).toBeNull();
    });
  });

  // ==================
  // CREATE ARTICLE
  // ==================
  describe('createArticle', () => {
    it('should create article with all fields', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [{ current_value: 1 }] }) // sequence
        .mockResolvedValueOnce({
          rows: [{
            id: 'art-1',
            article_number: 'KB000001',
            title: 'New Article',
            slug: 'new-article',
            status: 'draft',
          }],
        });

      const result = await knowledgeService.createArticle(tenantSlug, {
        title: 'New Article',
        content: 'Article content here',
        summary: 'Brief summary',
        type: 'how_to',
        status: 'draft',
        visibility: 'internal',
        categoryId: 'cat-1',
        authorId: 'user-1',
        tags: ['tag1', 'tag2'],
        keywords: ['keyword1'],
        relatedProblemId: 'prob-1',
        relatedIssueId: 'issue-1',
      });

      expect(result).toHaveProperty('article_number', 'KB000001');
      expect(mockQuery.mock.calls[1][0]).toContain('INSERT INTO tenant_test.kb_articles');
    });

    it('should generate slug from title', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [{ current_value: 2 }] })
        .mockResolvedValueOnce({
          rows: [{ id: 'art-2', slug: 'how-to-reset-password' }],
        });

      const result = await knowledgeService.createArticle(tenantSlug, {
        title: 'How to Reset Password!',
        content: 'Content',
        authorId: 'user-1',
      });

      // Slug is generated from title
      expect(mockQuery.mock.calls[1][1][2]).toBe('how-to-reset-password');
    });

    it('should use default values when not provided', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [{ current_value: 3 }] })
        .mockResolvedValueOnce({
          rows: [{ id: 'art-3', type: 'how_to', status: 'draft', visibility: 'internal' }],
        });

      await knowledgeService.createArticle(tenantSlug, {
        title: 'Simple Article',
        content: 'Content',
        authorId: 'user-1',
      });

      // Default type, status, visibility
      expect(mockQuery.mock.calls[1][1][5]).toBe('how_to');
      expect(mockQuery.mock.calls[1][1][6]).toBe('draft');
      expect(mockQuery.mock.calls[1][1][7]).toBe('internal');
    });

    it('should generate correct article number format', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [{ current_value: 42 }] })
        .mockResolvedValueOnce({ rows: [{ id: 'art-4' }] });

      await knowledgeService.createArticle(tenantSlug, {
        title: 'Test',
        content: 'Content',
        authorId: 'user-1',
      });

      // KB000042 format
      expect(mockQuery.mock.calls[1][1][0]).toBe('KB000042');
    });
  });

  // ==================
  // UPDATE ARTICLE
  // ==================
  describe('updateArticle', () => {
    it('should update article fields', async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [{ id: 'art-1', title: 'Updated Title', status: 'published' }],
      });

      const result = await knowledgeService.updateArticle(tenantSlug, 'art-1', {
        title: 'Updated Title',
        status: 'published',
      });

      expect(result).toHaveProperty('title', 'Updated Title');
      expect(mockQuery.mock.calls[0][0]).toContain('title = $1');
      expect(mockQuery.mock.calls[0][0]).toContain('status = $2');
    });

    it('should update content with sanitization', async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [{ id: 'art-1', content: 'New content' }],
      });

      await knowledgeService.updateArticle(tenantSlug, 'art-1', {
        content: 'New content',
      });

      expect(mockQuery.mock.calls[0][0]).toContain('content = $1');
    });

    it('should throw BadRequestError if no fields to update', async () => {
      await expect(
        knowledgeService.updateArticle(tenantSlug, 'art-1', {})
      ).rejects.toThrow(BadRequestError);
    });

    it('should throw NotFoundError if article not found', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await expect(
        knowledgeService.updateArticle(tenantSlug, 'nonexistent', { title: 'New' })
      ).rejects.toThrow(NotFoundError);
    });

    it('should update all supported fields', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [{ id: 'art-1' }] });

      await knowledgeService.updateArticle(tenantSlug, 'art-1', {
        title: 'New Title',
        content: 'New Content',
        summary: 'New Summary',
        type: 'troubleshooting',
        status: 'review',
        visibility: 'public',
        categoryId: 'cat-2',
        reviewerId: 'user-2',
        tags: ['new-tag'],
        keywords: ['new-keyword'],
      });

      const query = mockQuery.mock.calls[0][0];
      expect(query).toContain('title = $1');
      expect(query).toContain('content = $2');
      expect(query).toContain('summary = $3');
      expect(query).toContain('type = $4');
      expect(query).toContain('status = $5');
      expect(query).toContain('visibility = $6');
      expect(query).toContain('category_id = $7');
      expect(query).toContain('reviewer_id = $8');
      expect(query).toContain('tags = $9');
      expect(query).toContain('keywords = $10');
    });
  });

  // ==================
  // DELETE ARTICLE
  // ==================
  describe('deleteArticle', () => {
    it('should delete article', async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [{ article_number: 'KB000001' }],
      });

      const result = await knowledgeService.deleteArticle(tenantSlug, 'art-1');

      expect(result).toEqual({ success: true });
      expect(mockQuery.mock.calls[0][0]).toContain('DELETE FROM tenant_test.kb_articles');
    });

    it('should throw NotFoundError if article not found', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await expect(knowledgeService.deleteArticle(tenantSlug, 'nonexistent')).rejects.toThrow(
        NotFoundError
      );
    });
  });

  // ==================
  // SEARCH ARTICLES
  // ==================
  describe('searchArticles', () => {
    it('should search articles (delegates to listArticles)', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      const result = await knowledgeService.searchArticles(tenantSlug, { q: 'password' });

      expect(mockQuery.mock.calls[0][0]).toContain('to_tsvector');
    });
  });

  // ==================
  // LIST CATEGORIES
  // ==================
  describe('listCategories', () => {
    it('should list all categories with parent info', async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [
          {
            id: 'cat-1',
            name: 'Security',
            slug: 'security',
            parent_id: null,
            parent_name: null,
            parent_slug: null,
            article_count: '5',
          },
          {
            id: 'cat-2',
            name: 'Password',
            slug: 'password',
            parent_id: 'cat-1',
            parent_name: 'Security',
            parent_slug: 'security',
            article_count: '3',
          },
        ],
      });

      const result = await knowledgeService.listCategories(tenantSlug);

      expect(result).toHaveLength(2);
      expect(result[0].parent).toBeNull();
      expect(result[1].parent).toEqual({
        id: 'cat-1',
        name: 'Security',
        slug: 'security',
      });
      // Raw parent fields should be cleaned up
      expect(result[0]).not.toHaveProperty('parent_id');
      expect(result[0]).not.toHaveProperty('parent_name');
    });

    it('should include article count per category', async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [
          { id: 'cat-1', name: 'General', article_count: '10', parent_id: null },
        ],
      });

      const result = await knowledgeService.listCategories(tenantSlug);

      expect(result[0]).toHaveProperty('article_count', '10');
    });

    it('should order by sort_order and name', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await knowledgeService.listCategories(tenantSlug);

      expect(mockQuery.mock.calls[0][0]).toContain('ORDER BY c.sort_order ASC, c.name ASC');
    });
  });

  // ==================
  // INCREMENT VIEW COUNT
  // ==================
  describe('incrementViewCount', () => {
    it('should increment view count', async () => {
      mockQuery.mockResolvedValueOnce({ rowCount: 1 });

      await knowledgeService.incrementViewCount(tenantSlug, 'art-1');

      expect(mockQuery.mock.calls[0][0]).toContain('view_count = view_count + 1');
      expect(mockQuery.mock.calls[0][1]).toEqual(['art-1']);
    });
  });

  // ==================
  // HISTORY WRITTEN BY CREATE / UPDATE
  // ==================
  describe('article history entries', () => {
    const articleId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const userId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const squash = (sql: string) => sql.replace(/\s+/g, ' ').trim();

    it('createArticle writes a history entry in the same statement as the insert', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [{ current_value: 7 }] })
        .mockResolvedValueOnce({ rows: [{ id: articleId, article_number: 'KB000007', version: 1 }] });

      await knowledgeService.createArticle(tenantSlug, {
        title: 'Reset your password',
        content: 'Steps',
        summary: 'Short',
        tags: ['pw'],
        authorId: userId,
      });

      // sequence + one combined insert: article and history cannot diverge
      expect(mockQuery).toHaveBeenCalledTimes(2);
      const [sql, params] = mockQuery.mock.calls[1];
      const text = squash(sql);
      expect(text).toContain('INSERT INTO tenant_test.kb_articles');
      expect(text).toContain(
        'INSERT INTO tenant_test.kb_article_history ( article_id, version, changed_by, action, content_snapshot, changes )'
      );
      expect(text).toContain("SELECT id, version, author_id, 'created', content, $15::jsonb FROM inserted");
      // the user is the article author, the version is the one the article was created with
      expect(params[9]).toBe(userId);
      expect(JSON.parse(params[14])).toEqual(
        expect.arrayContaining(['title', 'content', 'type', 'status', 'visibility', 'summary', 'tags'])
      );
      expect(JSON.parse(params[14])).not.toContain('keywords');
      expect(JSON.parse(params[14])).not.toContain('category_id');
    });

    it('createArticle returns the article row, not the history row', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [{ current_value: 8 }] })
        .mockResolvedValueOnce({ rows: [{ id: articleId, article_number: 'KB000008', version: 1 }] });

      const result = await knowledgeService.createArticle(tenantSlug, {
        title: 'Another article',
        content: 'Body',
        authorId: userId,
      });

      expect(result).toMatchObject({ id: articleId, version: 1 });
    });

    it('updateArticle increments the version and writes a history entry with user, action and changed fields', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [{ id: articleId, title: 'New', version: 2 }] });

      const result = await knowledgeService.updateArticle(
        tenantSlug,
        articleId,
        { title: 'A new title', status: 'published', tags: ['a'] },
        userId
      );

      expect(mockQuery).toHaveBeenCalledTimes(1);
      const [sql, params] = mockQuery.mock.calls[0];
      const text = squash(sql);
      // version increments inside the same UPDATE
      expect(text).toContain('version = COALESCE(version, 1) + 1');
      expect(text).toContain('UPDATE tenant_test.kb_articles SET title = $1, status = $2, tags = $3');
      expect(text).toContain(
        "SELECT id, version, $5::uuid, 'updated', content, $6::jsonb FROM updated"
      );
      // history carries the version the row has after the update (read from the UPDATE's own result)
      expect(text).toContain('INSERT INTO tenant_test.kb_article_history');
      expect(params).toEqual(['A new title', 'published', ['a'], articleId, userId, JSON.stringify(['title', 'status', 'tags'])]);
      expect(result).toMatchObject({ id: articleId, version: 2 });
    });

    it('updateArticle records only the fields in the update', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [{ id: articleId }] });

      await knowledgeService.updateArticle(
        tenantSlug,
        articleId,
        { categoryId: 'cat-9', reviewerId: 'rev-1', keywords: ['k'] },
        userId
      );

      const params = mockQuery.mock.calls[0][1];
      expect(JSON.parse(params[params.length - 1])).toEqual(['category_id', 'reviewer_id', 'keywords']);
    });

    it('updateArticle without a user records no user', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [{ id: articleId }] });

      await knowledgeService.updateArticle(tenantSlug, articleId, { title: 'Titled again' });

      const params = mockQuery.mock.calls[0][1];
      expect(params).toEqual(['Titled again', articleId, null, JSON.stringify(['title'])]);
    });

    it('updateArticle on a missing article throws NotFoundError and the statement writes nothing', async () => {
      // the history insert reads from the UPDATE's RETURNING rows, so no row updated means no history
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await expect(
        knowledgeService.updateArticle(tenantSlug, articleId, { title: 'Nothing here' }, userId)
      ).rejects.toThrow(NotFoundError);
      expect(mockQuery).toHaveBeenCalledTimes(1);
    });

    it('updateArticle with no fields throws before touching the database', async () => {
      await expect(knowledgeService.updateArticle(tenantSlug, articleId, {}, userId)).rejects.toThrow(
        BadRequestError
      );
      expect(mockQuery).not.toHaveBeenCalled();
    });
  });

  // ==================
  // AUTHOR AVATAR COLUMN
  // ==================
  describe('author avatar', () => {
    // users has avatar_url, not avatar: reading a column that does not exist fails every list and detail call
    it('listArticles reads the author avatar from users.avatar_url', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [{ id: 'art-1', author_id: 'user-1', total_count: '1' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'user-1', name: 'John', email: 'john@test.com', avatar: null }] });

      await knowledgeService.listArticles(tenantSlug, {}, { page: 1, perPage: 10 });

      const usersSql = mockQuery.mock.calls[1][0] as string;
      expect(usersSql).toContain('avatar_url AS avatar');
      expect(usersSql).not.toMatch(/SELECT id, name, email, avatar FROM/);
    });

    it('getArticleById reads the author avatar from users.avatar_url', async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [{ id: 'art-1', author_id: 'user-1', author_name: 'John', author_email: 'j@test.com', author_avatar: 'a.png' }],
      });

      const article = await knowledgeService.getArticleById(tenantSlug, 'art-1');

      expect(mockQuery.mock.calls[0][0]).toContain('au.avatar_url as author_avatar');
      expect(article.author).toMatchObject({ id: 'user-1', avatar: 'a.png' });
    });
  });

  // ==================
  // GET ARTICLE HISTORY
  // ==================
  describe('getArticleHistory', () => {
    const articleId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

    it('returns the entries newest first', async () => {
      const entries = [
        { id: 'h3', version: 3, action: 'updated', created_at: '2026-03-01T00:00:00Z' },
        { id: 'h2', version: 2, action: 'updated', created_at: '2026-02-01T00:00:00Z' },
        { id: 'h1', version: 1, action: 'created', created_at: '2026-01-01T00:00:00Z' },
      ];
      mockQuery.mockResolvedValueOnce({ rows: [{ id: articleId }] }).mockResolvedValueOnce({ rows: entries });

      const result = await knowledgeService.getArticleHistory(tenantSlug, articleId);

      expect(result).toEqual(entries);
      const [sql, params] = mockQuery.mock.calls[1];
      expect(sql).toContain('FROM tenant_test.kb_article_history h');
      expect(sql).toMatch(/ORDER BY h\.created_at DESC, h\.version DESC/);
      expect(sql).toContain('u.name AS changed_by_name');
      expect(params).toEqual([articleId]);
    });

    it('returns an empty list for an article with no entries', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [{ id: articleId }] }).mockResolvedValueOnce({ rows: [] });

      expect(await knowledgeService.getArticleHistory(tenantSlug, articleId)).toEqual([]);
    });

    it('throws NotFoundError for an article that does not exist', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await expect(knowledgeService.getArticleHistory(tenantSlug, articleId)).rejects.toThrow(NotFoundError);
      // only the existence check ran
      expect(mockQuery).toHaveBeenCalledTimes(1);
    });

    it('treats an id that is not a UUID as a missing article without querying', async () => {
      await expect(knowledgeService.getArticleHistory(tenantSlug, 'not-a-uuid')).rejects.toThrow(NotFoundError);
      expect(mockQuery).not.toHaveBeenCalled();
    });
  });

  // ==================
  // SUBMIT FEEDBACK
  // ==================
  describe('submitFeedback', () => {
    const articleId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const alice = '11111111-1111-4111-8111-111111111111';
    const bob = '22222222-2222-4222-8222-222222222222';
    const carol = '33333333-3333-4333-8333-333333333333';
    const squash = (sql: string) => sql.replace(/\s+/g, ' ').trim();

    /**
     * A small stand-in for one tenant's feedback table and article counters. It reads the SQL the
     * service sends: the vote statement writes the votes, the counter statement recomputes the two
     * counts from the votes that are stored at that moment.
     */
    function fakeDatabase(article: { id: string; status: string } | null) {
      const votes = new Map<string, { is_helpful: boolean; comment: string | null }>();
      const counters = { helpful_count: 0, not_helpful_count: 0 };
      const statements: string[] = [];

      const client = {
        release: vi.fn(),
        query: vi.fn(async (sql: string, params: unknown[] = []) => {
          const text = squash(sql);
          statements.push(text);
          if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [] };
          if (text.startsWith('SELECT id, status FROM tenant_test.kb_articles') && text.endsWith('FOR UPDATE')) {
            return { rows: article && params[0] === article.id ? [article] : [] };
          }
          if (text.startsWith('INSERT INTO tenant_test.kb_article_feedback')) {
            const [, user, isHelpful, comment] = params as [string, string, boolean, string | null];
            votes.set(user, { is_helpful: isHelpful, comment }); // ON CONFLICT (article_id, user_id) DO UPDATE
            return { rows: [{ article_id: articleId, user_id: user, is_helpful: isHelpful, comment }] };
          }
          if (text.startsWith('UPDATE tenant_test.kb_articles SET helpful_count')) {
            const stored = [...votes.values()];
            counters.helpful_count = stored.filter((v) => v.is_helpful).length;
            counters.not_helpful_count = stored.filter((v) => !v.is_helpful).length;
            return { rows: [{ ...counters }] };
          }
          throw new Error(`unexpected statement: ${text}`);
        }),
      };
      mockConnect.mockResolvedValue(client);
      return { client, votes, counters, statements };
    }

    it('stores a vote with its comment and reports the counts', async () => {
      const db = fakeDatabase({ id: articleId, status: 'published' });

      const result = await knowledgeService.submitFeedback(tenantSlug, articleId, alice, {
        isHelpful: true,
        comment: 'Worked for me',
      });

      expect(db.votes.get(alice)).toEqual({ is_helpful: true, comment: 'Worked for me' });
      expect(result).toMatchObject({
        article_id: articleId,
        user_id: alice,
        is_helpful: true,
        comment: 'Worked for me',
        helpful_count: 1,
        not_helpful_count: 0,
      });
    });

    it('stores a vote without a comment as a null comment', async () => {
      const db = fakeDatabase({ id: articleId, status: 'published' });

      await knowledgeService.submitFeedback(tenantSlug, articleId, alice, { isHelpful: false });
      await knowledgeService.submitFeedback(tenantSlug, articleId, bob, { isHelpful: true, comment: '' });

      expect(db.votes.get(alice)).toEqual({ is_helpful: false, comment: null });
      expect(db.votes.get(bob)).toEqual({ is_helpful: true, comment: null });
    });

    it('lets a second vote from the same user replace the first', async () => {
      const db = fakeDatabase({ id: articleId, status: 'published' });

      await knowledgeService.submitFeedback(tenantSlug, articleId, alice, { isHelpful: true, comment: 'good' });
      const second = await knowledgeService.submitFeedback(tenantSlug, articleId, alice, {
        isHelpful: false,
        comment: 'changed my mind',
      });

      expect(db.votes.size).toBe(1);
      expect(db.votes.get(alice)).toEqual({ is_helpful: false, comment: 'changed my mind' });
      expect(second).toMatchObject({ is_helpful: false, helpful_count: 0, not_helpful_count: 1 });
    });

    it('upserts on (article_id, user_id) so the replacement is a single stored vote', async () => {
      const db = fakeDatabase({ id: articleId, status: 'published' });

      await knowledgeService.submitFeedback(tenantSlug, articleId, alice, { isHelpful: true });

      const insert = db.statements.find((s) => s.startsWith('INSERT INTO tenant_test.kb_article_feedback'))!;
      expect(insert).toContain('ON CONFLICT (article_id, user_id) DO UPDATE SET');
      expect(insert).toContain('is_helpful = EXCLUDED.is_helpful');
      expect(insert).toContain('comment = EXCLUDED.comment');
      const call = db.client.query.mock.calls.find(([s]) => squash(s).startsWith('INSERT INTO'))!;
      expect(call[1]).toEqual([articleId, alice, true, null]);
    });

    it('keeps helpful_count and not_helpful_count equal to the stored votes across inserts and replacements', async () => {
      const db = fakeDatabase({ id: articleId, status: 'published' });
      const storedCounts = () => ({
        helpful_count: [...db.votes.values()].filter((v) => v.is_helpful).length,
        not_helpful_count: [...db.votes.values()].filter((v) => !v.is_helpful).length,
      });

      const steps: Array<[string, boolean]> = [
        [alice, true],
        [bob, true],
        [carol, false],
        [alice, false], // replaces alice's helpful vote
        [bob, true], // same vote again: still one vote
        [carol, true], // replaces carol's not helpful vote
        [alice, true],
      ];
      for (const [user, isHelpful] of steps) {
        const result = await knowledgeService.submitFeedback(tenantSlug, articleId, user, { isHelpful });
        expect(result).toMatchObject(storedCounts());
        expect(db.counters).toEqual(storedCounts());
      }

      expect(db.votes.size).toBe(3);
      expect(db.counters).toEqual({ helpful_count: 3, not_helpful_count: 0 });
    });

    it('recomputes the counts from the stored votes instead of incrementing them', async () => {
      const db = fakeDatabase({ id: articleId, status: 'published' });

      await knowledgeService.submitFeedback(tenantSlug, articleId, alice, { isHelpful: true });

      const counter = db.statements.find((s) => s.startsWith('UPDATE tenant_test.kb_articles SET helpful_count'))!;
      expect(counter).toContain('SELECT COUNT(*)::int FROM tenant_test.kb_article_feedback WHERE article_id = $1 AND is_helpful');
      expect(counter).toContain('SELECT COUNT(*)::int FROM tenant_test.kb_article_feedback WHERE article_id = $1 AND NOT is_helpful');
      expect(counter).not.toMatch(/helpful_count \+ 1|helpful_count - 1/);
    });

    it('runs the vote and the recount in one transaction on a locked article row', async () => {
      const db = fakeDatabase({ id: articleId, status: 'published' });

      await knowledgeService.submitFeedback(tenantSlug, articleId, alice, { isHelpful: true });

      const order = db.statements.map((s) => s.split(' ').slice(0, 3).join(' '));
      expect(order).toEqual([
        'BEGIN',
        'SELECT id, status',
        'INSERT INTO tenant_test.kb_article_feedback',
        'UPDATE tenant_test.kb_articles SET',
        'COMMIT',
      ]);
      expect(db.statements[1]).toMatch(/FOR UPDATE$/);
      expect(db.client.release).toHaveBeenCalledTimes(1);
    });

    it('throws NotFoundError for an article that does not exist and stores nothing', async () => {
      const db = fakeDatabase(null);

      await expect(
        knowledgeService.submitFeedback(tenantSlug, articleId, alice, { isHelpful: true })
      ).rejects.toThrow(NotFoundError);

      expect(db.votes.size).toBe(0);
      expect(db.statements).toEqual([
        'BEGIN',
        expect.stringContaining('FOR UPDATE'),
        'ROLLBACK',
      ]);
      expect(db.client.release).toHaveBeenCalledTimes(1);
    });

    it('treats an id that is not a UUID as a missing article without connecting', async () => {
      await expect(
        knowledgeService.submitFeedback(tenantSlug, 'not-a-uuid', alice, { isHelpful: true })
      ).rejects.toThrow(NotFoundError);
      expect(mockConnect).not.toHaveBeenCalled();
    });

    it.each(['draft', 'archived', 'review'])(
      'throws BadRequestError for a %s article and stores nothing',
      async (status) => {
        const db = fakeDatabase({ id: articleId, status });

        await expect(
          knowledgeService.submitFeedback(tenantSlug, articleId, alice, { isHelpful: true })
        ).rejects.toThrow(BadRequestError);

        expect(db.votes.size).toBe(0);
        expect(db.statements).toEqual([
          'BEGIN',
          expect.stringContaining('FOR UPDATE'),
          'ROLLBACK',
        ]);
        expect(db.client.release).toHaveBeenCalledTimes(1);
      }
    );

    it('rolls back and releases the connection when a statement fails', async () => {
      const db = fakeDatabase({ id: articleId, status: 'published' });
      const original = db.client.query.getMockImplementation()!;
      db.client.query.mockImplementation(async (sql: string, params?: unknown[]) => {
        if (squash(sql).startsWith('UPDATE tenant_test.kb_articles SET helpful_count')) {
          throw new Error('counter update failed');
        }
        return original(sql, params);
      });

      await expect(
        knowledgeService.submitFeedback(tenantSlug, articleId, alice, { isHelpful: true })
      ).rejects.toThrow('counter update failed');

      const sent = db.client.query.mock.calls.map(([s]) => squash(s));
      expect(sent[sent.length - 1]).toBe('ROLLBACK');
      expect(sent).not.toContain('COMMIT');
      expect(db.client.release).toHaveBeenCalledTimes(1);
    });

    it('invalidates the tenant knowledge base cache after a vote', async () => {
      fakeDatabase({ id: articleId, status: 'published' });
      const { cacheService } = await import('../../../src/utils/cache.js');

      await knowledgeService.submitFeedback(tenantSlug, articleId, alice, { isHelpful: true });

      expect(cacheService.invalidateTenant).toHaveBeenCalledWith(tenantSlug, 'kb');
    });
  });
});
