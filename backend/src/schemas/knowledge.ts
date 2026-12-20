import { z } from 'zod';

export const createArticleSchema = z.object({
  title: z.string().min(5).max(500),
  content: z.string().min(1),
  summary: z.string().max(1000).optional(),
  type: z.enum(['how_to', 'faq', 'troubleshooting', 'policy', 'best_practice']).optional(),
  status: z.enum(['draft', 'published', 'archived']).optional(),
  visibility: z.enum(['internal', 'public', 'restricted']).optional(),
  categoryId: z.string().uuid().optional(),
  tags: z.array(z.string()).optional(),
  keywords: z.array(z.string()).optional(),
  relatedProblemId: z.string().uuid().optional(),
  relatedIssueId: z.string().uuid().optional(),
});

export const updateArticleSchema = z.object({
  title: z.string().min(5).max(500).optional(),
  content: z.string().min(1).optional(),
  summary: z.string().max(1000).optional(),
  type: z.enum(['how_to', 'faq', 'troubleshooting', 'policy', 'best_practice']).optional(),
  status: z.enum(['draft', 'published', 'archived']).optional(),
  visibility: z.enum(['internal', 'public', 'restricted']).optional(),
  categoryId: z.string().uuid().optional(),
  reviewerId: z.string().uuid().optional(),
  tags: z.array(z.string()).optional(),
  keywords: z.array(z.string()).optional(),
});

/**
 * One helpful / not helpful vote with an optional comment.
 * `is_helpful` is the canonical key (the kb_article_feedback column); `isHelpful` is
 * accepted as an alias because the web client sends it. The parsed value always has `is_helpful`.
 */
export const feedbackSchema = z
  .object({
    is_helpful: z.boolean().optional(),
    isHelpful: z.boolean().optional(),
    comment: z.string().max(2000).nullish(),
  })
  .superRefine((value, ctx) => {
    if (value.is_helpful === undefined && value.isHelpful === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['is_helpful'], message: 'is_helpful is required' });
    } else if (
      value.is_helpful !== undefined &&
      value.isHelpful !== undefined &&
      value.is_helpful !== value.isHelpful
    ) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['isHelpful'], message: 'isHelpful conflicts with is_helpful' });
    }
  })
  .transform(({ is_helpful, isHelpful, comment }) => ({
    is_helpful: (is_helpful ?? isHelpful) as boolean,
    comment,
  }));

export type CreateArticleInput = z.infer<typeof createArticleSchema>;
export type UpdateArticleInput = z.infer<typeof updateArticleSchema>;
export type FeedbackInput = z.infer<typeof feedbackSchema>;
