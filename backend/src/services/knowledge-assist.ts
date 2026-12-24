import { pool } from '../config/database.js';
import { tenantService } from './tenant.js';
import { ConflictError, NotFoundError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { visibleArticleSql, type ArticleAccess } from '../lib/knowledge-access.js';
import { SEARCH_ENTITIES, SEARCH_LANGUAGE } from '../lib/search/entities.js';
import { normalizeQuery } from '../lib/search/query-parser.js';
import { articleAccess } from '../lib/knowledge-access.js';
import { authService } from './auth.js';
import { notificationBaseUrl } from './notification-url.js';
import { RANK_WEIGHTS } from './search.js';

export const SUGGESTION_LIMIT = 5;
/** Suggestions are optional help, so a slow lookup is abandoned rather than awaited. */
const SUGGEST_STATEMENT_TIMEOUT_MS = 2000;
/** Most article bodies that are parsed to rank one lookup. */
const BODY_CANDIDATES = 100;
const MAX_TITLE_TERMS = 12;
const MAX_DESCRIPTION_TERMS = 20;
/** Stems that describe having a problem rather than which problem it is. */
const GENERIC_TERMS = new Set(['anymor', 'broken', 'cannot', 'error', 'fail', 'get', 'help', 'issu', 'keep', 'need', 'new',
  'pleas', 'problem', 'tri', 'unabl', 'use', 'work']);

export interface SuggestionInput {
  title: string;
  description?: string;
  category?: string;
}

export interface SuggestedArticle {
  id: string;
  article_number: string;
  title: string;
  summary: string;
  type: string;
  visibility: string;
}

type EntityKind = 'issue' | 'problem';

/** Must match idx_kb_articles_suggest (migration 060) for the index to be used. */
const headVector = `(setweight(to_tsvector('${SEARCH_LANGUAGE}'::regconfig, coalesce(a.title, '')), 'A') ||
  setweight(to_tsvector('${SEARCH_LANGUAGE}'::regconfig, coalesce(a.summary, '')), 'B'))`;

const quoted = (term: string) => `'${term.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
/** Queries over already stemmed terms. */
const anyOf = (terms: string[]) => terms.map(quoted).join(' | ');
const allOf = (terms: string[]) => terms.map(quoted).join(' & ');

export function reportRange(from?: string, to?: string) {
  const end = to ?? new Date().toISOString().slice(0, 10);
  const start = from ?? new Date(Date.parse(end) - 29 * 86_400_000).toISOString().slice(0, 10);
  return { from: start, to: end };
}

class KnowledgeAssistService {
  /** Published articles the caller may read, best match first. */
  async suggest(tenant: string, input: SuggestionInput, access: ArticleAccess, excludeIds: string[] = []): Promise<SuggestedArticle[]> {
    const schema = tenantService.getSchemaName(tenant);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL statement_timeout = ${SUGGEST_STATEMENT_TIMEOUT_MS}`);
      const lexemes = await client.query(
        `SELECT tsvector_to_array(to_tsvector('${SEARCH_LANGUAGE}', $1)) AS title,
                tsvector_to_array(to_tsvector('${SEARCH_LANGUAGE}', $2)) AS description`,
        [input.title, input.description ?? '']
      );
      let titleTerms: string[] = lexemes.rows[0].title;
      let descriptionTerms: string[] = lexemes.rows[0].description.filter((term: string) => !titleTerms.includes(term));
      // Generic words only decide the match when the text has nothing more specific.
      if ([...titleTerms, ...descriptionTerms].some(term => !GENERIC_TERMS.has(term))) {
        titleTerms = titleTerms.filter(term => !GENERIC_TERMS.has(term));
        descriptionTerms = descriptionTerms.filter(term => !GENERIC_TERMS.has(term));
      }
      titleTerms = titleTerms.slice(0, MAX_TITLE_TERMS);
      descriptionTerms = descriptionTerms.slice(0, MAX_DESCRIPTION_TERMS);
      const terms = [...titleTerms, ...descriptionTerms];
      if (!terms.length) {
        await client.query('COMMIT');
        return [];
      }

      const run = async (source: 'head' | 'body', exclude: string[], limit: number) => {
        const values: unknown[] = [];
        const add = (value: unknown) => '$' + values.push(value);
        const match = `${add(anyOf(terms))}::tsquery`;
        const title = add(anyOf(titleTerms));
        const description = add(anyOf(descriptionTerms));
        const category = add(input.category ?? '');
        const excluded = add(exclude);
        const where = `a.status = 'published' AND ${visibleArticleSql('a', access, add)}
          AND NOT (a.id = ANY(${excluded}::uuid[]))`;
        const columns = `a.id, a.article_number, a.title, a.type, a.visibility, a.category_id, a.updated_at,
          left(coalesce(nullif(a.summary, ''), a.content), 240) AS summary`;
        const categoryBoost = `CASE WHEN lower(c.name) = lower(${category}) THEN 0.1 ELSE 0 END`;
        const limitParam = add(limit);
        const sql = source === 'head'
          // Title and summary matches: cheap to rank however many there are.
          ? `SELECT ${columns}, 3 * ts_rank(${RANK_WEIGHTS}, ${headVector}, ${title}::tsquery)
                 + ts_rank(${RANK_WEIGHTS}, ${headVector}, ${description}::tsquery) + ${categoryBoost} AS rank
             FROM ${schema}.kb_articles a LEFT JOIN ${schema}.kb_categories c ON c.id = a.category_id
             WHERE ${headVector} @@ ${match} AND ${where}
             ORDER BY rank DESC, a.updated_at DESC LIMIT ${limitParam}`
          // Body matches, found through the search index. Only a bounded set is ranked.
          // No ORDER BY in the candidates: a word found in most articles would parse them all to sort them.
          // Articles holding every title term are taken first so they cannot be crowded out.
          : `WITH candidates AS MATERIALIZED (
               (SELECT a.id FROM ${schema}.kb_articles a
                WHERE ${SEARCH_ENTITIES.knowledge.vector('a')} @@ ${add(allOf(titleTerms.length ? titleTerms : descriptionTerms))}::tsquery AND ${where}
                LIMIT ${BODY_CANDIDATES})
               UNION
               (SELECT a.id FROM ${schema}.kb_articles a
                WHERE ${SEARCH_ENTITIES.knowledge.vector('a')} @@ ${match} AND ${where}
                LIMIT ${BODY_CANDIDATES}))
             SELECT ${columns}, 3 * ts_rank_cd(${RANK_WEIGHTS}, ${SEARCH_ENTITIES.knowledge.vector('a')}, ${title}::tsquery)
                 + ts_rank_cd(${RANK_WEIGHTS}, ${SEARCH_ENTITIES.knowledge.vector('a')}, ${description}::tsquery) + ${categoryBoost} AS rank
             FROM candidates k JOIN ${schema}.kb_articles a ON a.id = k.id
             LEFT JOIN ${schema}.kb_categories c ON c.id = a.category_id
             ORDER BY rank DESC, a.updated_at DESC LIMIT ${limitParam}`;
        return (await client.query(sql, values)).rows;
      };

      const rows = await run('head', excludeIds, SUGGESTION_LIMIT);
      if (rows.length < SUGGESTION_LIMIT) {
        // A sequential scan would parse every article body; the GIN index does not.
        await client.query('SET LOCAL enable_seqscan = off');
        rows.push(...await run('body', [...excludeIds, ...rows.map(row => row.id)], SUGGESTION_LIMIT - rows.length));
      }
      await client.query('COMMIT');
      return rows.map(({ id, article_number, title, summary, type, visibility }) =>
        ({ id, article_number, title, summary, type, visibility }));
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Keeps the zero-result report to what a person searched for, not every pause
   * while typing it: a longer version of a recent miss replaces it.
   * Never fails the lookup it describes.
   */
  async recordSearch(tenant: string, userId: string, query: string, found: boolean, source: string): Promise<void> {
    const normalized = normalizeQuery(query).slice(0, 500);
    if (!normalized) return;
    try {
      const schema = tenantService.getSchemaName(tenant);
      await pool.query(
        `DELETE FROM ${schema}.kb_search_misses
         WHERE user_id = $1 AND source = $3 AND created_at > now() - interval '10 minutes'
           AND (starts_with($2, normalized_query) OR (NOT $4::boolean AND starts_with(normalized_query, $2)))`,
        [userId, normalized, source, found]
      );
      if (!found) {
        await pool.query(
          `INSERT INTO ${schema}.kb_search_misses (user_id, normalized_query, source) VALUES ($1, $2, $3)`,
          [userId, normalized, source]
        );
      }
    } catch (error) {
      logger.warn({ err: error, tenant }, 'Failed to record a knowledge search');
    }
  }

  async deflect(tenant: string, articleId: string, userId: string, searchText: string, source: string, access: ArticleAccess) {
    const schema = tenantService.getSchemaName(tenant);
    const values: unknown[] = [articleId, userId, searchText, source];
    const visible = visibleArticleSql('a', access, value => '$' + values.push(value));
    const result = await pool.query(
      `INSERT INTO ${schema}.kb_deflections (article_id, user_id, search_text, source)
       SELECT a.id, $2::uuid, $3, $4 FROM ${schema}.kb_articles a
       WHERE a.id = $1 AND a.status = 'published' AND ${visible}
       RETURNING id`,
      values
    );
    if (!result.rowCount) throw new NotFoundError('Article', articleId);
    return { id: result.rows[0].id as string };
  }

  /** Suggestions for a ticket, leaving out the articles already linked to it. */
  async forTicket(tenant: string, kind: EntityKind, id: string, access: ArticleAccess) {
    const schema = tenantService.getSchemaName(tenant);
    const ticket = await pool.query(
      `SELECT t.title, t.description, c.name AS category
       FROM ${schema}.${kind}s t LEFT JOIN ${schema}.issue_categories c ON c.id = t.category_id
       WHERE t.id = $1`,
      [id]
    );
    if (!ticket.rows.length) throw new NotFoundError(kind, id);
    const linked = await pool.query(
      `SELECT article_id AS id FROM ${schema}.kb_${kind}_links WHERE ${kind}_id = $1
       UNION SELECT id FROM ${schema}.kb_articles WHERE related_${kind}_id = $1`,
      [id]
    );
    const { title, description, category } = ticket.rows[0];
    return this.suggest(tenant, {
      title,
      description: (description ?? '').slice(0, 2000),
      category: category ?? undefined,
    }, access, linked.rows.map(row => row.id));
  }

  /**
   * The public comment that sends an article to the person who raised an issue.
   * Refuses when they could not open it, so its title is not disclosed to them.
   */
  async replyText(tenant: string, articleId: string, reporterId: string | null, access: ArticleAccess) {
    const schema = tenantService.getSchemaName(tenant);
    let reader: ArticleAccess | undefined;
    if (reporterId) {
      const roles = (await pool.query(
        `SELECT r.name FROM ${schema}.user_roles u JOIN ${schema}.roles r ON r.id = u.role_id WHERE u.user_id = $1`,
        [reporterId]
      )).rows.map(row => row.name as string);
      const permissions = await authService.getUserPermissions(reporterId, schema);
      if (roles.includes('admin') || permissions.includes('kb:read')) {
        reader = articleAccess({ userId: reporterId, roles }, permissions);
      }
    }
    const values: unknown[] = [articleId];
    const forAgent = visibleArticleSql('a', access, value => '$' + values.push(value));
    const forReader = visibleArticleSql('a', reader, value => '$' + values.push(value));
    const result = await pool.query(
      `SELECT a.title, (a.status = 'published' AND ${forReader}) AS readable
       FROM ${schema}.kb_articles a WHERE a.id = $1 AND ${forAgent}`,
      values
    );
    if (!result.rows.length) throw new NotFoundError('Article', articleId);
    if (!result.rows[0].readable) {
      throw new ConflictError('The person who raised this issue cannot open this article. Publish it as public, or link it without replying.');
    }
    const title = (result.rows[0].title as string).replace(/[\\`*_[\]]/g, '\\$&');
    const url = `${notificationBaseUrl('http://localhost:3000')}/knowledge-base/${articleId}`;
    return `This article may help: **${title}**\n\n[${url}](${url})`;
  }

  async report(tenant: string, range: { from: string; to: string }, access: ArticleAccess) {
    const schema = tenantService.getSchemaName(tenant);
    const dates = [range.from, range.to];
    // Both days are included, read as UTC.
    const within = (column: string) =>
      `${column} >= ($1::date)::timestamp AT TIME ZONE 'UTC' AND ${column} < ($2::date + 1)::timestamp AT TIME ZONE 'UTC'`;
    const visibleTo = (values: unknown[]) => visibleArticleSql('a', access, value => '$' + values.push(value));

    const deflectionValues: unknown[] = [...dates];
    const deflectionArticles = `SELECT a.id, a.title, COUNT(*)::int AS count
      FROM ${schema}.kb_deflections d JOIN ${schema}.kb_articles a ON a.id = d.article_id
      WHERE ${within('d.created_at')} AND ${visibleTo(deflectionValues)}
      GROUP BY a.id, a.title ORDER BY count DESC, a.title LIMIT 10`;
    const linkValues: unknown[] = [];
    const mostLinked = `SELECT a.id, a.title,
        COUNT(*) FILTER (WHERE l.kind = 'issue')::int AS issues,
        COUNT(*) FILTER (WHERE l.kind = 'problem')::int AS problems
      FROM (
        SELECT k.article_id, 'issue' AS kind FROM ${schema}.kb_issue_links k JOIN ${schema}.issues i ON i.id = k.issue_id
        UNION ALL
        SELECT k.article_id, 'problem' FROM ${schema}.kb_problem_links k JOIN ${schema}.problems p ON p.id = k.problem_id
      ) l JOIN ${schema}.kb_articles a ON a.id = l.article_id
      WHERE ${visibleTo(linkValues)}
      GROUP BY a.id, a.title ORDER BY COUNT(*) DESC, a.title LIMIT 10`;
    // Suggestion and knowledge base misses, plus global searches that covered articles.
    const misses = `WITH misses AS (
        SELECT normalized_query AS query, created_at FROM ${schema}.kb_search_misses WHERE ${within('created_at')}
        UNION ALL
        SELECT normalized_query, created_at FROM ${schema}.search_history
        WHERE ${within('created_at')} AND result_count = 0 AND normalized_query <> ''
          AND filters = '{}'::jsonb AND 'knowledge' = ANY(entity_types)
      )
      SELECT query, COUNT(*)::int AS count, MAX(created_at) AS last_searched_at, (SUM(COUNT(*)) OVER ())::int AS total
      FROM misses GROUP BY query ORDER BY count DESC, query LIMIT 50`;

    const [totals, byArticle, linked, zero] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS total, COUNT(DISTINCT user_id)::int AS users
        FROM ${schema}.kb_deflections WHERE ${within('created_at')}`, dates),
      pool.query(deflectionArticles, deflectionValues),
      pool.query(mostLinked, linkValues),
      pool.query(misses, dates),
    ]);

    return {
      ...range,
      deflections: { total: totals.rows[0].total, users: totals.rows[0].users, byArticle: byArticle.rows },
      mostLinked: linked.rows,
      zeroResultSearches: {
        total: zero.rows[0]?.total ?? 0,
        queries: zero.rows.map(row => ({ query: row.query, count: row.count, lastSearchedAt: row.last_searched_at })),
      },
    };
  }
}

export const knowledgeAssistService = new KnowledgeAssistService();
