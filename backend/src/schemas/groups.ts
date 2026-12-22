import { z } from 'zod';

export const createGroupSchema = z.object({
  name: z.string().min(2).max(255),
  description: z.string().max(1000).optional(),
  type: z.enum(['team', 'department', 'distribution']).optional(),
  parentId: z.guid().optional(),
  managerId: z.guid().optional(),
  email: z.string().email().optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
});

export const updateGroupSchema = z.object({
  name: z.string().min(2).max(255).optional(),
  description: z.string().max(1000).optional(),
  type: z.enum(['team', 'department', 'distribution']).optional(),
  parentId: z.guid().optional(),
  managerId: z.guid().optional(),
  email: z.string().email().optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
});

export const addMemberSchema = z.object({
  userId: z.guid(),
  role: z.enum(['member', 'lead']).optional(),
});

export const groupIdParamSchema = z.object({
  id: z.guid(),
});

export const groupMemberParamSchema = z.object({
  id: z.guid(),
  userId: z.guid(),
});

export const listGroupsQuerySchema = z.object({
  page: z.coerce.number().int().positive().optional(),
  per_page: z.coerce.number().int().min(1).max(100).optional(),
  type: z.enum(['team', 'department', 'distribution']).optional(),
  search: z.string().max(200).optional(),
  q: z.string().max(200).optional(),
});


export type CreateGroupInput = z.infer<typeof createGroupSchema>;
export type UpdateGroupInput = z.infer<typeof updateGroupSchema>;
export type AddMemberInput = z.infer<typeof addMemberSchema>;
export type GroupIdParamInput = z.infer<typeof groupIdParamSchema>;
export type GroupMemberParamInput = z.infer<typeof groupMemberParamSchema>;
export type ListGroupsQueryInput = z.infer<typeof listGroupsQuerySchema>;
