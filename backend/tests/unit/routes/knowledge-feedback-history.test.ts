import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import { ZodError } from 'zod';

const currentUser = {
  userId: '11111111-1111-4111-8111-111111111111',
  tenantSlug: 'acme',
  tenantId: 't',
  email: 'u@acme.test',
  roles: ['agent'] as string[],
};
let grantedPermissions: string[] = ['kb:read'];
const guardCalls: string[][] = [];

// A requirePermission with the real contract: any one of the listed permissions lets the request in,
// otherwise 403. The permissions the caller holds are set per test.
vi.mock('../../../src/middleware/auth.js', () => ({
  requirePermission: vi.fn((...perms: string[]) => {
    guardCalls.push(perms);
    return async (request: { user: unknown }) => {
      request.user = currentUser;
      if (!perms.some((p) => grantedPermissions.includes(p))) {
        throw Object.assign(new Error('You do not have permission to perform this action'), { statusCode: 403 });
      }
    };
  }),
}));

vi.mock('../../../src/services/knowledge.js', () => ({
  knowledgeService: {
    listArticles: vi.fn().mockResolvedValue({ articles: [], total: 0 }),
    searchArticles: vi.fn().mockResolvedValue({ articles: [], total: 0 }),
    getArticleById: vi.fn().mockResolvedValue({}),
    createArticle: vi.fn().mockResolvedValue({}),
    updateArticle: vi.fn().mockResolvedValue({}),
    deleteArticle: vi.fn().mockResolvedValue({ success: true }),
    incrementViewCount: vi.fn().mockResolvedValue(undefined),
    listCategories: vi.fn().mockResolvedValue([]),
    submitFeedback: vi.fn().mockResolvedValue({}),
    getArticleHistory: vi.fn().mockResolvedValue([]),
  },
}));

import knowledgeRoutes from '../../../src/routes/knowledge.js';
import { knowledgeService } from '../../../src/services/knowledge.js';
import { NotFoundError, BadRequestError } from '../../../src/utils/errors.js';

const ARTICLE_ID = '33333333-3333-4333-8333-333333333333';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  app.decorateRequest('user', null);
  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof ZodError) return reply.status(400).send({ error: 'Validation', issues: error.issues });
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    return reply.status(status).send({ error: error.message });
  });
  await app.register(knowledgeRoutes, { prefix: '/v1/kb' });
  await app.ready();
  return app;
}

describe('knowledge routes: feedback and history', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    grantedPermissions = ['kb:read'];
    app = await buildApp();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('POST /v1/kb/:articleId/feedback', () => {
    const post = (payload: unknown, id = ARTICLE_ID) =>
      app.inject({ method: 'POST', url: `/v1/kb/${id}/feedback`, payload: payload as object });

    it('stores a helpful vote with a comment for the calling user', async () => {
      const stored = { id: 'f1', article_id: ARTICLE_ID, is_helpful: true, comment: 'Clear steps', helpful_count: 1, not_helpful_count: 0 };
      vi.mocked(knowledgeService.submitFeedback).mockResolvedValueOnce(stored);

      const res = await post({ is_helpful: true, comment: 'Clear steps' });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(stored);
      expect(knowledgeService.submitFeedback).toHaveBeenCalledWith('acme', ARTICLE_ID, currentUser.userId, {
        isHelpful: true,
        comment: 'Clear steps',
      });
    });

    it('stores a not helpful vote without a comment', async () => {
      const res = await post({ is_helpful: false });

      expect(res.statusCode).toBe(200);
      expect(knowledgeService.submitFeedback).toHaveBeenCalledWith('acme', ARTICLE_ID, currentUser.userId, {
        isHelpful: false,
        comment: undefined,
      });
    });

    it('accepts isHelpful, the key the web client sends', async () => {
      const res = await post({ isHelpful: false, comment: 'Out of date' });

      expect(res.statusCode).toBe(200);
      expect(knowledgeService.submitFeedback).toHaveBeenCalledWith('acme', ARTICLE_ID, currentUser.userId, {
        isHelpful: false,
        comment: 'Out of date',
      });
    });

    it('takes the user from the token, not from the body', async () => {
      await post({ is_helpful: true, user_id: '99999999-9999-4999-8999-999999999999' });

      const call = vi.mocked(knowledgeService.submitFeedback).mock.calls[0];
      expect(call[2]).toBe(currentUser.userId);
    });

    it.each([
      ['no body fields', {}],
      ['a string vote', { is_helpful: 'yes' }],
      ['a numeric vote', { is_helpful: 1 }],
      ['a non-string comment', { is_helpful: true, comment: 42 }],
      ['an over-long comment', { is_helpful: true, comment: 'x'.repeat(2001) }],
      ['conflicting vote keys', { is_helpful: true, isHelpful: false }],
    ])('rejects %s with 400 and stores nothing', async (_name, payload) => {
      const res = await post(payload);

      expect(res.statusCode).toBe(400);
      expect(knowledgeService.submitFeedback).not.toHaveBeenCalled();
    });

    it('answers 404 when the article does not exist', async () => {
      vi.mocked(knowledgeService.submitFeedback).mockRejectedValueOnce(new NotFoundError('Article', ARTICLE_ID));

      const res = await post({ is_helpful: true });

      expect(res.statusCode).toBe(404);
    });

    it('answers 400 when the article is not published', async () => {
      vi.mocked(knowledgeService.submitFeedback).mockRejectedValueOnce(
        new BadRequestError('Feedback can only be given on published articles')
      );

      const res = await post({ is_helpful: true });

      expect(res.statusCode).toBe(400);
    });

    it('needs only kb:read, not a write permission', async () => {
      grantedPermissions = ['kb:read'];
      expect((await post({ is_helpful: true })).statusCode).toBe(200);

      grantedPermissions = ['kb:create', 'kb:update', 'kb:delete'];
      expect((await post({ is_helpful: true })).statusCode).toBe(403);
      expect(guardCalls).toContainEqual(['kb:read']);
    });
  });

  describe('GET /v1/kb/:articleId/history', () => {
    const get = (id = ARTICLE_ID) => app.inject({ method: 'GET', url: `/v1/kb/${id}/history` });

    it('returns the entries in the order the service gives them (newest first)', async () => {
      const entries = [
        { id: 'h2', version: 2, action: 'updated', changed_by: currentUser.userId, changes: ['title'], created_at: '2026-02-01T00:00:00.000Z' },
        { id: 'h1', version: 1, action: 'created', changed_by: currentUser.userId, changes: ['title', 'content'], created_at: '2026-01-01T00:00:00.000Z' },
      ];
      vi.mocked(knowledgeService.getArticleHistory).mockResolvedValueOnce(entries);

      const res = await get();

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(entries);
      expect(knowledgeService.getArticleHistory).toHaveBeenCalledWith('acme', ARTICLE_ID);
    });

    it('answers 404 for an article that does not exist', async () => {
      vi.mocked(knowledgeService.getArticleHistory).mockRejectedValueOnce(new NotFoundError('Article', ARTICLE_ID));

      expect((await get()).statusCode).toBe(404);
    });

    it('is rejected with 403 without kb:read and does not reach the service', async () => {
      grantedPermissions = ['kb:create', 'kb:update', 'kb:delete'];

      const res = await get();

      expect(res.statusCode).toBe(403);
      expect(knowledgeService.getArticleHistory).not.toHaveBeenCalled();
    });

    it('is allowed with kb:read', async () => {
      grantedPermissions = ['kb:read'];

      expect((await get()).statusCode).toBe(200);
      expect(guardCalls).toContainEqual(['kb:read']);
    });
  });

  describe('PUT /v1/kb/:articleId', () => {
    it('passes the calling user to the service so the history entry names them', async () => {
      grantedPermissions = ['kb:update'];

      const res = await app.inject({
        method: 'PUT',
        url: `/v1/kb/${ARTICLE_ID}`,
        payload: { title: 'A better title' },
      });

      expect(res.statusCode).toBe(200);
      expect(knowledgeService.updateArticle).toHaveBeenCalledWith(
        'acme',
        ARTICLE_ID,
        { title: 'A better title' },
        currentUser.userId
      );
    });
  });

  describe('GET /v1/kb pagination', () => {
    it.each(['page=1.5', 'per_page=10.5', 'page=2&per_page=2.2'])(
      'rejects a fractional value in %s with 400',
      async (qs) => {
        const res = await app.inject({ method: 'GET', url: `/v1/kb?${qs}` });

        expect(res.statusCode).toBe(400);
        expect(knowledgeService.listArticles).not.toHaveBeenCalled();
      }
    );

    it('keeps accepting whole numbers', async () => {
      const res = await app.inject({ method: 'GET', url: '/v1/kb?page=2&per_page=10' });

      expect(res.statusCode).toBe(200);
      expect(knowledgeService.listArticles).toHaveBeenCalledWith(
        'acme',
        expect.any(Object),
        expect.objectContaining({ page: 2, perPage: 10 })
      );
    });
  });
});
