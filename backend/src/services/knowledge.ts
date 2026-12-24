import { pool } from '../config/database.js';
import { tenantService } from './tenant.js';
import { NotFoundError, BadRequestError, ConflictError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import type { PaginationParams } from '../types/index.js';
import { getOffset } from '../utils/pagination.js';
import { sanitizeMarkdown } from '../utils/contentSanitization.js';
import { cacheService } from '../utils/cache.js';
import { visibleArticleSql, type ArticleAccess } from '../lib/knowledge-access.js';

interface CreateArticleParams {
  title: string;
  content: string;
  summary?: string;
  type?: string;
  status?: string;
  visibility?: string;
  categoryId?: string;
  authorId: string;
  tags?: string[];
  keywords?: string[];
  relatedProblemId?: string;
  relatedIssueId?: string;
}

interface UpdateArticleParams {
  expectedVersion?: number;
  title?: string;
  content?: string;
  summary?: string;
  type?: string;
  status?: string;
  visibility?: string;
  categoryId?: string | null;
  reviewerId?: string;
  tags?: string[];
  keywords?: string[];
}

interface SearchFilters {
  q?: string;
  author?: string;
  category?: string;
  status?: string;
  type?: string;
  visibility?: string;
  tags?: string[];
  limit?: number;
  offset?: number;
}

class KnowledgeService {
  async listArticles(
    tenantSlug: string,
    filters: SearchFilters = {},
    pagination: PaginationParams = { page: 1, perPage: 20 },
    access?: ArticleAccess
  ) {
    const fetch = () => this.queryArticles(tenantSlug, filters, pagination, access);
    // Full-access editors share a tenant cache. All other readers need the current
    // publication, reviewer and visibility for each matching row.
    if (!access?.manage) return fetch();
    const key = `${tenantSlug}:kb:articles:editorial:${JSON.stringify({ filters, pagination })}`;
    return cacheService.getOrSet(key, fetch, { ttl: 300 });
  }

  private async queryArticles(tenantSlug: string, filters: SearchFilters, pagination: PaginationParams, access?: ArticleAccess) {
    const schema = tenantService.getSchemaName(tenantSlug);
    const { page = 1, perPage = 20 } = pagination;
    const offset = getOffset({ page, perPage });

    // Build optimized query with LEFT JOINs for category
    let query = `
      SELECT
        a.id,
        a.article_number,
        a.title,
        a.slug,
        a.content,
        a.summary,
        a.type,
        a.status,
        a.visibility,
        a.author_id,
        a.reviewer_id,
        a.published_at,
        a.published_by,
        a.last_reviewed_at,
        a.next_review_at,
        a.view_count,
        a.helpful_count,
        a.not_helpful_count,
        a.tags,
        a.keywords,
        a.version,
        a.created_at,
        a.updated_at,
        c.id as category_id,
        c.name as category_name,
        c.slug as category_slug,
        c.icon as category_icon,
        COUNT(*) OVER() as total_count
      FROM ${schema}.kb_articles a
      LEFT JOIN ${schema}.kb_categories c ON a.category_id = c.id
      WHERE 1=1
    `;

    const params: any[] = [];
    let paramCount = 0;

    // Apply filters
    if (filters.author) {
      query += ` AND a.author_id = $${++paramCount}`;
      params.push(filters.author);
    }

    if (filters.category) {
      paramCount++;
      query += ` AND a.category_id = $${paramCount}`;
      params.push(filters.category);
    }

    if (filters.status) {
      paramCount++;
      query += ` AND a.status = $${paramCount}`;
      params.push(filters.status);
    }

    if (filters.type) {
      paramCount++;
      query += ` AND a.type = $${paramCount}`;
      params.push(filters.type);
    }

    if (filters.visibility) {
      paramCount++;
      query += ` AND a.visibility = $${paramCount}`;
      params.push(filters.visibility);
    }

    if (filters.q) {
      paramCount++;
      query += ` AND (
        to_tsvector('english', COALESCE(a.title, '') || ' ' || COALESCE(a.summary, '') || ' ' || COALESCE(a.content, ''))
        @@ plainto_tsquery('english', $${paramCount})
      )`;
      params.push(filters.q);
    }

    if (filters.tags && filters.tags.length > 0) {
      paramCount++;
      query += ` AND a.tags && $${paramCount}`;
      params.push(filters.tags);
    }

    query += ' AND ' + visibleArticleSql('a', access, value => '$' + params.push(value));
    paramCount = params.length;

    // Order and paginate
    query += ` ORDER BY a.created_at DESC`;

    paramCount++;
    query += ` LIMIT $${paramCount}`;
    params.push(perPage);

    paramCount++;
    query += ` OFFSET $${paramCount}`;
    params.push(offset);

    const articlesResult = await pool.query(query, params);
    const articles = articlesResult.rows;
    const total = articles.length > 0 ? parseInt(articles[0].total_count, 10) : 0;

    // Remove total_count from each article
    articles.forEach((article: any) => {
      delete article.total_count;
    });

    // Batch fetch author and reviewer details if articles exist
    if (articles.length > 0) {
      const userIds = new Set<string>();
      articles.forEach((article: any) => {
        if (article.author_id) userIds.add(article.author_id);
        if (article.reviewer_id) userIds.add(article.reviewer_id);
        if (article.published_by) userIds.add(article.published_by);
      });

      if (userIds.size > 0) {
        const usersResult = await pool.query(
          `SELECT id, name, email, avatar_url AS avatar FROM ${schema}.users WHERE id = ANY($1)`,
          [Array.from(userIds)]
        );

        const usersMap = new Map();
        usersResult.rows.forEach((user: any) => {
          usersMap.set(user.id, user);
        });

        // Attach user details to articles
        articles.forEach((article: any) => {
          article.author = article.author_id ? usersMap.get(article.author_id) || null : null;
          article.reviewer = article.reviewer_id ? usersMap.get(article.reviewer_id) || null : null;
          article.publisher = article.published_by ? usersMap.get(article.published_by) || null : null;

          article.author_name = article.author?.name;
          article.reviewer_name = article.reviewer?.name;
          delete article.author_id;
          delete article.reviewer_id;
          delete article.published_by;
        });
      }
    }

    return {
      articles,
      total,
      page,
      perPage,
      pages: Math.ceil(total / perPage)
    };
  }

  async getArticleById(tenantSlug: string, articleId: string, access?: ArticleAccess) {
    const schema = tenantService.getSchemaName(tenantSlug);

    const values = [articleId];
    const visible = visibleArticleSql('a', access, value => '$' + values.push(value));
    const result = await pool.query(
      `SELECT
        a.*,
        (SELECT COALESCE(json_agg(json_build_object('id',i.id,'number',i.issue_number,'title',i.title) ORDER BY i.issue_number),'[]'::json)
           FROM ${schema}.issues i WHERE i.id = a.related_issue_id OR i.id IN
             (SELECT issue_id FROM ${schema}.kb_issue_links WHERE article_id = a.id)) AS related_issues,
        (SELECT COALESCE(json_agg(json_build_object('id',p.id,'number',p.problem_number,'title',p.title) ORDER BY p.problem_number),'[]'::json)
           FROM ${schema}.problems p WHERE p.id = a.related_problem_id OR p.id IN
             (SELECT problem_id FROM ${schema}.kb_problem_links WHERE article_id = a.id)) AS related_problems,
        c.id as category_id,
        c.name as category_name,
        c.slug as category_slug,
        c.icon as category_icon,
        c.description as category_description,
        au.id as author_id,
        au.name as author_name,
        au.email as author_email,
        au.avatar_url as author_avatar,
        rv.id as reviewer_id,
        rv.name as reviewer_name,
        rv.email as reviewer_email,
        pb.id as publisher_id,
        pb.name as publisher_name
      FROM ${schema}.kb_articles a
      LEFT JOIN ${schema}.kb_categories c ON a.category_id = c.id
      LEFT JOIN ${schema}.users au ON a.author_id = au.id
      LEFT JOIN ${schema}.users rv ON a.reviewer_id = rv.id
      LEFT JOIN ${schema}.users pb ON a.published_by = pb.id
      WHERE a.id = $1 AND ${visible}`,
      values
    );

    if (result.rows.length === 0) {
      throw new NotFoundError('Article', articleId);
    }

    const article = result.rows[0];

    // Restructure nested objects
    const formattedArticle = {
      ...article,
      category: article.category_id ? {
        id: article.category_id,
        name: article.category_name,
        slug: article.category_slug,
        icon: article.category_icon,
        description: article.category_description
      } : null,
      author: article.author_id ? {
        id: article.author_id,
        name: article.author_name,
        email: article.author_email,
        avatar: article.author_avatar
      } : null,
      reviewer: article.reviewer_id ? {
        id: article.reviewer_id,
        name: article.reviewer_name,
        email: article.reviewer_email
      } : null,
      publisher: article.publisher_id ? {
        id: article.publisher_id,
        name: article.publisher_name
      } : null
    };

    return formattedArticle;
  }

  /**
   * Create new article
   */
  async createArticle(tenantSlug: string, params: CreateArticleParams) {
    const schema = tenantService.getSchemaName(tenantSlug);

    // Sanitize content to prevent XSS attacks
    const sanitizedContent = sanitizeMarkdown(params.content);

    // Get next article number
    const seqResult = await pool.query(
      `UPDATE ${schema}.id_sequences
       SET current_value = current_value + 1
       WHERE entity_type = 'KB'
       RETURNING current_value`
    );
    const articleNumber = `KB${String(seqResult.rows[0].current_value).padStart(6, '0')}`;

    // Generate slug from title
    const slug = params.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || articleNumber.toLowerCase();

    const result = await pool.query(
      `WITH created AS (INSERT INTO ${schema}.kb_articles (
        article_number, title, slug, content, summary,
        type, status, visibility, category_id, author_id,
        tags, keywords, related_problem_id, related_issue_id
      ) VALUES ($1, $2, CASE WHEN EXISTS (SELECT 1 FROM ${schema}.kb_articles WHERE slug = $3) THEN $15 ELSE $3 END,
        $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
      RETURNING *), history AS (
        INSERT INTO ${schema}.kb_article_history (article_id,version,changed_by,action,content_snapshot)
        SELECT id,version,author_id,'Created',content FROM created
      ), issue_link AS (
        INSERT INTO ${schema}.kb_issue_links (article_id,issue_id,linked_by)
        SELECT id,related_issue_id,author_id FROM created WHERE related_issue_id IS NOT NULL
      ), problem_link AS (
        INSERT INTO ${schema}.kb_problem_links (article_id,problem_id,linked_by)
        SELECT id,related_problem_id,author_id FROM created WHERE related_problem_id IS NOT NULL
      ) SELECT * FROM created`,
      [
        articleNumber,
        params.title,
        slug,
        sanitizedContent,
        params.summary || null,
        params.type || 'how_to',
        params.status || 'draft',
        params.visibility || 'internal',
        params.categoryId || null,
        params.authorId,
        params.tags || [],
        params.keywords || [],
        params.relatedProblemId || null,
        params.relatedIssueId || null,
        // Titles repeat (every "Printer not working" fix), but slugs may not.
        `${slug.slice(0, 480)}-${articleNumber.toLowerCase()}`
      ]
    );

    logger.info(`Created KB article ${articleNumber} in tenant ${tenantSlug}`);

    // Invalidate knowledge base cache for this tenant
    await this.invalidateCache(tenantSlug);

    return result.rows[0];
  }

  /**
   * Update article
   */
  async updateArticle(tenantSlug: string, articleId: string, params: UpdateArticleParams, actor?: string, allowedFrom?: string[], access?: ArticleAccess) {
    const schema = tenantService.getSchemaName(tenantSlug);

    const updates: string[] = [];
    const values: any[] = [];
    let paramCount = 0;

    if (params.title !== undefined) {
      paramCount++;
      updates.push(`title = $${paramCount}`);
      values.push(params.title);
    }

    if (params.content !== undefined) {
      paramCount++;
      updates.push(`content = $${paramCount}`);
      // Sanitize content to prevent XSS attacks
      values.push(sanitizeMarkdown(params.content));
    }

    if (params.summary !== undefined) {
      paramCount++;
      updates.push(`summary = $${paramCount}`);
      values.push(params.summary);
    }

    if (params.type !== undefined) {
      paramCount++;
      updates.push(`type = $${paramCount}`);
      values.push(params.type);
    }

    if (params.status !== undefined) {
      paramCount++;
      updates.push(`status = $${paramCount}`);
      values.push(params.status);
    }

    if (params.visibility !== undefined) {
      paramCount++;
      updates.push(`visibility = $${paramCount}`);
      values.push(params.visibility);
    }

    if (params.categoryId !== undefined) {
      paramCount++;
      updates.push(`category_id = $${paramCount}`);
      values.push(params.categoryId);
    }

    if (params.reviewerId !== undefined) {
      paramCount++;
      updates.push(`reviewer_id = $${paramCount}`);
      values.push(params.reviewerId);
    }

    if (params.tags !== undefined) {
      paramCount++;
      updates.push(`tags = $${paramCount}`);
      values.push(params.tags);
    }

    if (params.keywords !== undefined) {
      paramCount++;
      updates.push(`keywords = $${paramCount}`);
      values.push(params.keywords);
    }

    if (updates.length === 0) {
      throw new BadRequestError('No fields to update');
    }

    updates.push('version = COALESCE(version, 0) + 1', 'updated_at = NOW()');

    paramCount++;
    values.push(articleId);

    const actorParameter = '$' + values.push(actor ?? null);
    const actionParameter = '$' + values.push(params.status ? 'Status: ' + params.status : 'Updated');
    const condition = allowedFrom ? ' AND status = ANY($' + values.push(allowedFrom) + '::text[])' : '';
    const versionGuard = params.expectedVersion === undefined ? '' : ' AND a.version = $' + values.push(params.expectedVersion);
    const visible = visibleArticleSql('a', access, value => '$' + values.push(value));
    if (params.status === 'published') updates.push('published_at = NOW()', 'last_reviewed_at = NOW()', 'published_by = ' + actorParameter);
    const result = await pool.query(`
      WITH changed AS (UPDATE ${schema}.kb_articles AS a SET ${updates.join(', ')}
        WHERE id = $${paramCount}${condition}${versionGuard} AND ${visible} RETURNING *),
      history AS (INSERT INTO ${schema}.kb_article_history (article_id,version,changed_by,action,content_snapshot)
        SELECT id,version,${actorParameter}::uuid,${actionParameter}::text,content FROM changed)
      SELECT * FROM changed`, values);
    if (!result.rows.length) {
      const checkValues = [articleId];
      const allowed = visibleArticleSql('a', access, value => '$' + checkValues.push(value));
      if ((allowedFrom || params.expectedVersion !== undefined) && (await pool.query(`SELECT 1 FROM ${schema}.kb_articles a WHERE id=$1 AND ${allowed}`, checkValues)).rowCount) {
        throw new ConflictError('The article has changed. Review the latest version before saving.');
      }
      throw new NotFoundError('Article', articleId);
    }

    logger.info(`Updated KB article ${articleId} in tenant ${tenantSlug}`);

    // Invalidate knowledge base cache for this tenant
    await this.invalidateCache(tenantSlug);

    return result.rows[0];
  }

  /**
   * Delete article
   */
  async deleteArticle(tenantSlug: string, articleId: string, access?: ArticleAccess) {
    const schema = tenantService.getSchemaName(tenantSlug);

    const values = [articleId];
    const visible = visibleArticleSql('a', access, value => '$' + values.push(value));
    const result = await pool.query(
      `DELETE FROM ${schema}.kb_articles AS a WHERE id = $1 AND ${visible} RETURNING article_number`,
      values
    );

    if (result.rows.length === 0) {
      throw new NotFoundError('Article', articleId);
    }

    logger.info(`Deleted KB article ${result.rows[0].article_number} in tenant ${tenantSlug}`);

    // Invalidate knowledge base cache for this tenant
    await this.invalidateCache(tenantSlug);

    return { success: true };
  }

  /**
   * Search articles using full-text search
   * Optimized with GIN index on tsvector
   */
  async getBySlug(tenant: string, slug: string, access?: ArticleAccess) {
    const schema = tenantService.getSchemaName(tenant);
    const result = await pool.query(`SELECT id FROM ${schema}.kb_articles WHERE slug=$1`, [slug]);
    if (!result.rows.length) throw new NotFoundError('Article', slug);
    return this.getArticleById(tenant, result.rows[0].id, access);
  }

  async history(tenant: string, id: string, access?: ArticleAccess) {
    const schema = tenantService.getSchemaName(tenant);
    const values = [id];
    const visible = visibleArticleSql('a', access, value => '$' + values.push(value));
    const result = await pool.query(`SELECT h.id,h.article_id,h.version,h.changed_by,h.action,h.created_at,u.name AS changed_by_name
      FROM ${schema}.kb_articles a LEFT JOIN ${schema}.kb_article_history h ON h.article_id = a.id
      LEFT JOIN ${schema}.users u ON u.id=h.changed_by
      WHERE a.id=$1 AND ${visible} ORDER BY h.version DESC,h.created_at DESC`, values);
    if (!result.rows.length) throw new NotFoundError('Article', id);
    return result.rows.filter(row => row.id);
  }

  async feedback(tenant: string, id: string, userId: string, helpful: boolean, comment?: string, access?: ArticleAccess) {
    const schema = tenantService.getSchemaName(tenant);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const values = [id];
      const visible = visibleArticleSql('a', access, value => '$' + values.push(value));
      const article = await client.query(`SELECT status FROM ${schema}.kb_articles a WHERE id=$1 AND ${visible} FOR UPDATE`, values);
      if (!article.rows.length) throw new NotFoundError('Article', id);
      if (article.rows[0].status !== 'published') throw new ConflictError('Feedback is available on published articles.');
      await client.query(`INSERT INTO ${schema}.kb_article_feedback (article_id,user_id,is_helpful,comment)
        VALUES ($1,$2,$3,$4) ON CONFLICT (article_id,user_id) DO UPDATE SET
        is_helpful=EXCLUDED.is_helpful,comment=EXCLUDED.comment`, [id, userId, helpful, comment ?? null]);
      const result = await client.query(`UPDATE ${schema}.kb_articles SET (helpful_count,not_helpful_count) = (
        SELECT COUNT(*) FILTER (WHERE is_helpful),COUNT(*) FILTER (WHERE NOT is_helpful)
        FROM ${schema}.kb_article_feedback WHERE article_id=$1)
        WHERE id=$1 RETURNING helpful_count,not_helpful_count`, [id]);
      await client.query('COMMIT');
      await this.invalidateCache(tenant);
      return result.rows[0];
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async link(tenant: string, id: string, kind: 'issue' | 'problem', target: string, actor: string, access?: ArticleAccess) {
    const values = [id, target, actor];
    const visible = visibleArticleSql('a', access, value => '$' + values.push(value));
    const schema = tenantService.getSchemaName(tenant);
    const result = await pool.query(`
      WITH article AS (SELECT id FROM ${schema}.kb_articles a WHERE id=$1 AND ${visible} FOR UPDATE),
      target AS (SELECT id FROM ${schema}.${kind}s WHERE id=$2::uuid),
      linked AS (INSERT INTO ${schema}.kb_${kind}_links (article_id,${kind}_id,linked_by)
        SELECT article.id,target.id,$3::uuid FROM article CROSS JOIN target ON CONFLICT DO NOTHING RETURNING article_id),
      changed AS (UPDATE ${schema}.kb_articles SET version=COALESCE(version,0)+1,updated_at=now()
        WHERE id IN (SELECT article_id FROM linked) RETURNING id,version),
      history AS (INSERT INTO ${schema}.kb_article_history(article_id,version,changed_by,action,changes)
        SELECT id,version,$3,'Linked ${kind}',jsonb_build_object('targetId',$2::uuid) FROM changed)
      SELECT EXISTS(SELECT FROM article) AS article, EXISTS(SELECT FROM target) AS target`, values);
    if (!result.rows[0].article) throw new NotFoundError('Article', id);
    if (!result.rows[0].target) throw new NotFoundError(kind, target);
    await this.invalidateCache(tenant);
    return { success: true };
  }

  async unlink(tenant: string, id: string, kind: 'issue' | 'problem', target: string, actor: string, access?: ArticleAccess) {
    const values = [id, target, actor];
    const visible = visibleArticleSql('a', access, value => '$' + values.push(value));
    const schema = tenantService.getSchemaName(tenant);
    // The single related_*_id column predates the link table and must be cleared too.
    const result = await pool.query(`
      WITH article AS (SELECT id FROM ${schema}.kb_articles a WHERE id=$1 AND ${visible} FOR UPDATE),
      removed AS (DELETE FROM ${schema}.kb_${kind}_links
        WHERE article_id IN (SELECT id FROM article) AND ${kind}_id=$2::uuid RETURNING article_id),
      changed AS (UPDATE ${schema}.kb_articles SET related_${kind}_id=NULLIF(related_${kind}_id,$2::uuid),
          version=COALESCE(version,0)+1,updated_at=now()
        WHERE id IN (SELECT id FROM article)
          AND (related_${kind}_id=$2::uuid OR id IN (SELECT article_id FROM removed)) RETURNING id,version),
      history AS (INSERT INTO ${schema}.kb_article_history(article_id,version,changed_by,action,changes)
        SELECT id,version,$3,'Unlinked ${kind}',jsonb_build_object('targetId',$2::uuid) FROM changed)
      SELECT EXISTS(SELECT FROM article) AS article`, values);
    if (!result.rows[0].article) throw new NotFoundError('Article', id);
    await this.invalidateCache(tenant);
    return { success: true };
  }

  async forEntity(tenant: string, kind: 'issue' | 'problem', id: string, access?: ArticleAccess) {
    const schema = tenantService.getSchemaName(tenant);
    const values = [id];
    const visible = visibleArticleSql('a', access, value => '$' + values.push(value));
    return (await pool.query(`SELECT a.id,a.article_number,a.title,a.summary,a.type,a.status,a.updated_at
      FROM ${schema}.kb_articles a WHERE ${visible} AND (a.related_${kind}_id=$1 OR EXISTS
        (SELECT 1 FROM ${schema}.kb_${kind}_links l WHERE l.article_id=a.id AND l.${kind}_id=$1))
      ORDER BY a.updated_at DESC`, values)).rows;
  }

  async searchArticles(tenantSlug: string, filters: SearchFilters, pagination?: PaginationParams, access?: ArticleAccess) {
    return this.listArticles(tenantSlug, filters, pagination, access);
  }

  async listCategories(tenantSlug: string, access?: ArticleAccess) {
    const schema = tenantService.getSchemaName(tenantSlug);

    const values: string[] = [];
    const visible = visibleArticleSql('a', access, value => '$' + values.push(value));
    const result = await pool.query(
      `SELECT
        c.*,
        p.id as parent_id,
        p.name as parent_name,
        p.slug as parent_slug,
        COUNT(a.id) as article_count
      FROM ${schema}.kb_categories c
      LEFT JOIN ${schema}.kb_categories p ON c.parent_id = p.id
      LEFT JOIN ${schema}.kb_articles a ON a.category_id = c.id AND ${visible}
      GROUP BY c.id, p.id, p.name, p.slug
      ORDER BY c.sort_order ASC, c.name ASC`, values
    );

    const categories = result.rows.map((cat: any) => ({
      ...cat,
      parent: cat.parent_id ? {
        id: cat.parent_id,
        name: cat.parent_name,
        slug: cat.parent_slug
      } : null
    }));

    // Clean up flattened fields
    categories.forEach((cat: any) => {
      delete cat.parent_id;
      delete cat.parent_name;
      delete cat.parent_slug;
    });

    return categories;
  }

  /**
   * Increment view count
   */
  async incrementViewCount(tenantSlug: string, articleId: string) {
    const schema = tenantService.getSchemaName(tenantSlug);

    await pool.query(
      `UPDATE ${schema}.kb_articles SET view_count = view_count + 1 WHERE id = $1`,
      [articleId]
    );
  }

  /**
   * Invalidate all knowledge base cache entries for a tenant
   * Called after create/update/delete operations to ensure cache consistency
   * Clears editorial article-list results after writes
   */
  private async invalidateCache(tenantSlug: string): Promise<void> {
    try {
      const deleted = await cacheService.invalidateTenant(tenantSlug, 'kb');
      logger.debug(
        { tenantSlug, deletedKeys: deleted },
        'Invalidated knowledge base cache'
      );
    } catch (error) {
      // Log error but don't fail the operation
      logger.error(
        { err: error, tenantSlug },
        'Failed to invalidate knowledge base cache'
      );
    }
  }
}

export const knowledgeService = new KnowledgeService();
