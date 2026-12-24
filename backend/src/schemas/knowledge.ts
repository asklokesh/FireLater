import { z } from 'zod';

export const createArticleSchema = z.object({
  title: z.string().min(5).max(500),
  content: z.string().min(1),
  summary: z.string().max(1000).optional(),
  type: z.enum(['how_to', 'faq', 'troubleshooting', 'policy', 'best_practice', 'reference', 'known_error']).optional(),
  status: z.enum(['draft', 'review', 'published', 'archived']).optional(),
  visibility: z.enum(['internal', 'public', 'restricted']).optional(),
  categoryId: z.guid().optional(),
  tags: z.array(z.string()).optional(),
  keywords: z.array(z.string()).optional(),
  relatedProblemId: z.guid().optional(),
  relatedIssueId: z.guid().optional(),
});

export const updateArticleSchema = z.object({
  expectedVersion: z.number().int().nonnegative().optional(),
  title: z.string().min(5).max(500).optional(),
  content: z.string().min(1).optional(),
  summary: z.string().max(1000).optional(),
  type: z.enum(['how_to', 'faq', 'troubleshooting', 'policy', 'best_practice', 'reference', 'known_error']).optional(),
  status: z.enum(['draft', 'review', 'published', 'archived']).optional(),
  visibility: z.enum(['internal', 'public', 'restricted']).optional(),
  categoryId: z.guid().nullable().optional(),
  reviewerId: z.guid().optional(),
  tags: z.array(z.string()).optional(),
  keywords: z.array(z.string()).optional(),
});


export type CreateArticleInput = z.infer<typeof createArticleSchema>;
export type UpdateArticleInput = z.infer<typeof updateArticleSchema>;

export const articleFeedbackSchema = z.object({ isHelpful: z.boolean(), comment: z.string().max(2000).optional() }).strict();
export const articleLinkSchema = z.union([
  z.object({ issueId: z.guid() }).strict(),
  z.object({ problemId: z.guid() }).strict(),
]);
export const articleIdSchema = z.object({ articleId: z.guid() });

export const suggestSources = z.enum(['issue_form', 'portal']);
export const suggestQuerySchema = z.object({
  title: z.string().max(500),
  description: z.string().max(2000).optional(),
  category: z.string().max(200).optional(),
  source: suggestSources,
});
export const deflectSchema = z.object({ searchText: z.string().trim().min(1).max(500), source: suggestSources }).strict();
export const reportQuerySchema = z.object({ from: z.iso.date().optional(), to: z.iso.date().optional() })
  .refine(range => !range.from || !range.to || range.from <= range.to, { message: 'The start date must not be after the end date.' });
export const entityIdSchema = z.object({ id: z.guid() });
export const unlinkParamsSchema = z.object({ articleId: z.guid(), kind: z.enum(['issue', 'problem']), targetId: z.guid() });
export const linkAndReplySchema = z.object({ issueId: z.guid() }).strict();
