import { FastifyInstance, type FastifyRequest } from 'fastify';
import type { z } from 'zod';
import { knowledgeService } from '../services/knowledge.js';
import { knowledgeAssistService, reportRange } from '../services/knowledge-assist.js';
import { issueService } from '../services/issues.js';
import { ForbiddenError, NotFoundError } from '../utils/errors.js';
import { loadPermissions, requirePermission, userHasPermission } from '../middleware/auth.js';
import { articleAccess } from '../lib/knowledge-access.js';
import { parsePagination, createPaginatedResponse } from '../utils/pagination.js';
import { validate } from '../middleware/validation.js';
import {
  articleFeedbackSchema, articleLinkSchema, articleIdSchema,
  suggestQuerySchema, deflectSchema, reportQuerySchema, entityIdSchema, unlinkParamsSchema, linkAndReplySchema,
  createArticleSchema,
  updateArticleSchema,
  type CreateArticleInput,
  type UpdateArticleInput,
} from '../schemas/knowledge.js';



async function currentArticleAccess(request: FastifyRequest) {
  const { user } = request;
  const permissions = user.roles.includes('admin') ? [] : await loadPermissions(user.userId, user.tenantSlug);
  return articleAccess(user, permissions);
}

async function authorizePublication(request: FastifyRequest, status?: string) {
  if ((status === 'published' || status === 'archived') && !await userHasPermission(request, 'kb:publish')) {
    throw new ForbiddenError('Publishing or archiving an article requires publication access.');
  }
}

type ArticleRecord = Record<string, unknown>;

async function readableArticle(request: FastifyRequest, article: ArticleRecord) {
  if (request.user.roles.includes('admin')) return article;
  const view = { ...article };
  for (const kind of ['issue', 'problem']) {
    const records = view['related_' + kind + 's'];
    if ((view['related_' + kind + '_id'] || (Array.isArray(records) && records.length)) &&
        !await userHasPermission(request, kind + 's:read')) {
      view['related_' + kind + 's'] = [];
      view['related_' + kind + '_id'] = null;
    }
  }
  return view;
}

export default async function knowledgeRoutes(app: FastifyInstance) {
  for (const path of ['/', '/search']) {
    app.get(path, { preHandler: [requirePermission('kb:read')] }, async (request) => {
      const query = request.query as Record<string, string>;
      const pagination = parsePagination({ ...query, per_page: query.per_page ?? query.limit });
      const filters = {
        category: query.categoryId ?? query.category, author: query.authorId, tags: query.tag ? [query.tag] : undefined,
        status: ['true', '1'].includes(query.publishedOnly) ? 'published' : query.status,
        type: query.type, visibility: query.visibility, q: query.q ?? query.search,
      };
      const result = await knowledgeService.listArticles(request.user.tenantSlug, filters, pagination, await currentArticleAccess(request));
      // A plain text search; other filters narrowing it to nothing says nothing about the knowledge base.
      const plainSearch = filters.q && pagination.page === 1 && !filters.category && !filters.author && !filters.tags &&
        !filters.type && !filters.visibility && (!filters.status || filters.status === 'published');
      if (plainSearch) {
        await knowledgeAssistService.recordSearch(request.user.tenantSlug, request.user.userId, filters.q!, result.total > 0, 'kb_search');
      }
      return createPaginatedResponse(result.articles, result.total, pagination);
    });
  }

  app.get('/suggest', {
    preHandler: [requirePermission('kb:read'), validate({ query: suggestQuerySchema })],
  }, async (request) => {
    const { source, ...input } = request.query as z.infer<typeof suggestQuerySchema>;
    const { tenantSlug, userId } = request.user;
    // Three words are the least that describes a problem.
    if (input.title.trim().split(/\s+/).length < 3) return { data: [] };
    const data = await knowledgeAssistService.suggest(tenantSlug, input, await currentArticleAccess(request));
    await knowledgeAssistService.recordSearch(tenantSlug, userId, input.title, data.length > 0, source);
    return { data };
  });

  app.get('/report', {
    preHandler: [requirePermission('reports:read'), requirePermission('kb:read'), validate({ query: reportQuerySchema })],
  }, async (request) => {
    const { from, to } = request.query as { from?: string; to?: string };
    return knowledgeAssistService.report(request.user.tenantSlug, reportRange(from, to), await currentArticleAccess(request));
  });

  app.post('/:articleId/deflect', {
    preHandler: [requirePermission('kb:read'), validate({ params: articleIdSchema, body: deflectSchema })],
  }, async (request, reply) => {
    const { articleId } = request.params as { articleId: string };
    const { searchText, source } = request.body as z.infer<typeof deflectSchema>;
    const { tenantSlug, userId } = request.user;
    reply.status(201);
    return knowledgeAssistService.deflect(tenantSlug, articleId, userId, searchText, source, await currentArticleAccess(request));
  });

  app.post('/:articleId/link-and-reply', {
    preHandler: [requirePermission('kb:update'), requirePermission('issues:read'), requirePermission('issues:update'),
      validate({ params: articleIdSchema, body: linkAndReplySchema })],
  }, async (request) => {
    const { articleId } = request.params as { articleId: string };
    const { issueId } = request.body as z.infer<typeof linkAndReplySchema>;
    const { tenantSlug, userId } = request.user;
    const access = await currentArticleAccess(request);
    const issue = await issueService.findById(tenantSlug, issueId);
    if (!issue) throw new NotFoundError('Issue', issueId);
    const content = await knowledgeAssistService.replyText(tenantSlug, articleId, issue.reporter_id, access);
    await knowledgeService.link(tenantSlug, articleId, 'issue', issue.id, userId, access);
    await issueService.addComment(tenantSlug, issue.id, content, userId, false);
    return { success: true };
  });

  app.delete('/:articleId/link/:kind/:targetId', {
    preHandler: [requirePermission('kb:update'), validate({ params: unlinkParamsSchema })],
  }, async (request, reply) => {
    const { articleId, kind, targetId } = request.params as z.infer<typeof unlinkParamsSchema>;
    if (!await userHasPermission(request, kind + 's:read')) throw new ForbiddenError('You need access to the linked record.');
    await knowledgeService.unlink(request.user.tenantSlug, articleId, kind, targetId, request.user.userId, await currentArticleAccess(request));
    reply.status(204);
  });

  app.get('/slug/:slug', { preHandler: [requirePermission('kb:read')] }, async (request) => {
    const { slug } = request.params as { slug: string };
    return readableArticle(request, await knowledgeService.getBySlug(request.user.tenantSlug, slug, await currentArticleAccess(request)));
  });

  const transitions = [
    { action: 'submit-for-review', status: 'review', from: ['draft'], permissions: ['kb:update'] },
    { action: 'publish', status: 'published', from: ['review'], permissions: ['kb:publish'] },
    { action: 'archive', status: 'archived', from: ['published'], permissions: ['kb:publish'] },
    { action: 'revert-to-draft', status: 'draft', from: ['review', 'archived'], permissions: ['kb:review', 'kb:publish'] },
  ];
  for (const transition of transitions) {
    app.post('/:articleId/' + transition.action, {
      preHandler: [requirePermission(...transition.permissions), validate({ params: articleIdSchema })],
    }, async (request) => {
      const { articleId } = request.params as { articleId: string };
      return readableArticle(request, await knowledgeService.updateArticle(request.user.tenantSlug, articleId,
        { status: transition.status }, request.user.userId, transition.from, await currentArticleAccess(request)));
    });
  }

  app.get('/:articleId/history', {
    preHandler: [requirePermission('kb:read'), validate({ params: articleIdSchema })],
  }, async (request) => knowledgeService.history(request.user.tenantSlug, (request.params as { articleId: string }).articleId, await currentArticleAccess(request)));

  app.post('/:articleId/feedback', {
    preHandler: [requirePermission('kb:read'), validate({ params: articleIdSchema, body: articleFeedbackSchema })],
  }, async (request) => {
    const { articleId } = request.params as { articleId: string };
    const { isHelpful, comment } = request.body as { isHelpful: boolean; comment?: string };
    return knowledgeService.feedback(request.user.tenantSlug, articleId, request.user.userId, isHelpful, comment, await currentArticleAccess(request));
  });

  app.post('/:articleId/link', {
    preHandler: [requirePermission('kb:update'), validate({ params: articleIdSchema, body: articleLinkSchema })],
  }, async (request) => {
    const { articleId } = request.params as { articleId: string };
    const target = request.body as { issueId: string } | { problemId: string };
    const kind = 'issueId' in target ? 'issue' : 'problem';
    if (!await userHasPermission(request, kind + 's:read')) throw new ForbiddenError('You need access to the linked record.');
    return knowledgeService.link(request.user.tenantSlug, articleId, kind,
      'issueId' in target ? target.issueId : target.problemId, request.user.userId, await currentArticleAccess(request));
  });

  for (const kind of ['issue', 'problem'] as const) {
    app.get('/' + kind + '/:id', {
      preHandler: [requirePermission('kb:read'), requirePermission(kind + 's:read')],
    }, async (request) => ({
      data: await knowledgeService.forEntity(request.user.tenantSlug, kind, (request.params as { id: string }).id, await currentArticleAccess(request)),
    }));
    app.get('/' + kind + '/:id/suggestions', {
      preHandler: [requirePermission('kb:read'), requirePermission(kind + 's:read'), validate({ params: entityIdSchema })],
    }, async (request) => ({
      data: await knowledgeAssistService.forTicket(request.user.tenantSlug, kind, (request.params as { id: string }).id, await currentArticleAccess(request)),
    }));
  }

  // Get single article
  app.get('/:articleId', {
    preHandler: [requirePermission('kb:read'), validate({ params: articleIdSchema })],
  }, async (request, _reply) => {
    const { tenantSlug } = request.user;
    const { articleId } = request.params as { articleId: string };

    const article = await knowledgeService.getArticleById(tenantSlug, articleId, await currentArticleAccess(request));

    // Increment view count asynchronously
    knowledgeService.incrementViewCount(tenantSlug, articleId).catch(() => {});

    return readableArticle(request, article);
  });

  // Create article
  app.post('/', {
    preHandler: [requirePermission('kb:create'), validate({ body: createArticleSchema })],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const validatedBody = request.body as CreateArticleInput;

    await authorizePublication(request, validatedBody.status);
    if (validatedBody.relatedIssueId && !await userHasPermission(request, 'issues:read') ||
        validatedBody.relatedProblemId && !await userHasPermission(request, 'problems:read')) {
      throw new ForbiddenError('You need access to the linked record.');
    }
    const article = await knowledgeService.createArticle(tenantSlug, {
      ...validatedBody,
      authorId: userId,
    });

    reply.status(201);
    return readableArticle(request, article);
  });

  // Update article
  app.put('/:articleId', {
    preHandler: [requirePermission('kb:update'), validate({ params: articleIdSchema, body: updateArticleSchema })],
  }, async (request, _reply) => {
    const { tenantSlug } = request.user;
    const { articleId } = request.params as { articleId: string };
    const validatedBody = request.body as UpdateArticleInput;

    await authorizePublication(request, validatedBody.status);
    // Writers may submit drafts. Removing a reviewed or published status requires a reviewer.
    const limited = validatedBody.status && !await userHasPermission(request, 'kb:publish') && !await userHasPermission(request, 'kb:review');
    const article = await knowledgeService.updateArticle(
      tenantSlug,
      articleId,
      validatedBody, request.user.userId, limited ? ['draft'] : undefined, await currentArticleAccess(request)
    );

    return readableArticle(request, article);
  });

  // Delete article
  app.delete('/:articleId', {
    preHandler: [requirePermission('kb:delete'), validate({ params: articleIdSchema })],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { articleId } = request.params as { articleId: string };

    await knowledgeService.deleteArticle(tenantSlug, articleId, await currentArticleAccess(request));

    reply.status(204);
    return;
  });

  // List categories
  app.get('/categories', {
    preHandler: [requirePermission('kb:read')],
  }, async (request, _reply) => {
    const { tenantSlug } = request.user;

    const categories = await knowledgeService.listCategories(tenantSlug, await currentArticleAccess(request));

    return { categories };
  });
}
