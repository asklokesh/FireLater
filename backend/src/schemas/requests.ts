import { z } from 'zod';

export const createRequestSchema = z.object({
  catalogItemId: z.guid(),
  requestedForId: z.guid().optional(),
  priority: z.enum(['low', 'medium', 'high', 'critical']).optional(),
  formData: z.record(z.string(), z.unknown()),
  notes: z.string().max(2000).optional(),
  costCenter: z.string().max(100).optional(),
});

export const updateRequestSchema = z.object({
  priority: z.enum(['low', 'medium', 'high', 'critical']).optional(),
  formData: z.record(z.string(), z.unknown()).optional(),
  notes: z.string().max(2000).optional(),
  costCenter: z.string().max(100).optional(),
});

export const assignRequestSchema = z.object({
  assignedTo: z.guid(),
});

export const approvalActionSchema = z.object({
  comments: z.string().max(2000).optional(),
});

export const delegateApprovalSchema = z.object({ delegateTo: z.guid(), comments: z.string().max(2000).optional() });
export const approvalDelegatesQuerySchema = z.object({ q: z.string().max(200).optional() });

export const cancelRequestSchema = z.object({
  reason: z.string().min(1).max(2000),
});

export const completeRequestSchema = z.object({
  notes: z.string().max(2000).optional(),
});

export const addCommentSchema = z.object({
  content: z.string().min(1).max(5000),
  isInternal: z.boolean().optional(),
});

export const taskIdParamSchema = z.object({ taskId: z.guid() });
export const assignTaskSchema = z.object({ assignedTo: z.guid() });
export const completeTaskSchema = z.object({ notes: z.string().max(2000).optional() });

export const requestIdParamSchema = z.object({
  id: z.guid(),
});

export const requestApprovalParamSchema = z.object({
  id: z.guid(),
  approvalId: z.guid(),
});

export const listRequestsQuerySchema = z.object({
  page: z.coerce.number().int().positive().optional(),
  per_page: z.coerce.number().int().min(1).max(100).optional(),
  status: z.enum(['submitted', 'pending_approval', 'approved', 'rejected', 'in_progress', 'completed', 'cancelled']).optional(),
  priority: z.enum(['low', 'medium', 'high', 'critical']).optional(),
  requester_id: z.guid().optional(),
  requested_for_id: z.guid().optional(),
  assigned_to: z.guid().optional(),
  catalog_item_id: z.guid().optional(),
  search: z.string().max(200).optional(),
  q: z.string().max(200).optional(),
});


export type CreateRequestInput = z.infer<typeof createRequestSchema>;
export type UpdateRequestInput = z.infer<typeof updateRequestSchema>;
export type AssignRequestInput = z.infer<typeof assignRequestSchema>;
export type ApprovalActionInput = z.infer<typeof approvalActionSchema>;
export type CancelRequestInput = z.infer<typeof cancelRequestSchema>;
export type CompleteRequestInput = z.infer<typeof completeRequestSchema>;
export type AddCommentInput = z.infer<typeof addCommentSchema>;
export type RequestIdParamInput = z.infer<typeof requestIdParamSchema>;
export type RequestApprovalParamInput = z.infer<typeof requestApprovalParamSchema>;
export type ListRequestsQueryInput = z.infer<typeof listRequestsQuerySchema>;
