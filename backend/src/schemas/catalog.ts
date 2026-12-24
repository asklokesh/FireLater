import { z } from 'zod';
import { conditionOperators } from '../services/request-plan.js';

export const createCategorySchema = z.object({
  name: z.string().min(2).max(255),
  description: z.string().max(1000).optional(),
  icon: z.string().max(100).optional(),
  parentId: z.guid().optional(),
  sortOrder: z.number().int().optional(),
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
});

export const updateCategorySchema = z.object({
  name: z.string().min(2).max(255).optional(),
  description: z.string().max(1000).optional(),
  icon: z.string().max(100).optional(),
  parentId: z.guid().optional().nullable(),
  sortOrder: z.number().int().optional(),
  isActive: z.boolean().optional(),
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
});

export const fieldValidationSchema = z.object({
  minLength: z.number().int().min(0).max(10000).optional(),
  maxLength: z.number().int().min(0).max(10000).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  pattern: z.string().max(500).optional(), // Regex pattern
  customMessage: z.string().max(500).optional(),
}).strict();

export const defaultValueSchema = z.union([
  z.string().max(1000),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.string().max(255)).max(100), // For multi-select defaults
]);

export const formFieldSchema = z.object({
  name: z.string().min(1).max(255).regex(/^[a-zA-Z0-9_]+$/, 'Field name must be alphanumeric with underscores only'),
  label: z.string().min(1).max(255),
  type: z.enum([
    'text', 'textarea', 'email', 'phone', 'number', 'date', 'datetime',
    'select', 'multi_select', 'radio', 'checkbox', 'file',
    'user_picker', 'group_picker', 'application_picker'
  ]),
  required: z.boolean().optional(),
  options: z.array(z.object({
    value: z.string().max(500),
    label: z.string().max(500),
  })).max(500).optional(), // Limit to 500 options to prevent DoS
  placeholder: z.string().max(500).optional(),
  helpText: z.string().max(2000).optional(),
  defaultValue: defaultValueSchema.optional(),
  validation: fieldValidationSchema.optional(),
  conditional: z.object({
    field: z.string().min(1).max(255),
    operator: z.enum(['equals', 'not_equals', 'contains', 'not_empty']),
    value: z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]),
  }).optional(),
}).strict();

export const formSchemaSchema = z.object({
  fields: z.array(formFieldSchema).min(1).max(200), // Max 200 fields to prevent DoS
  sections: z.array(z.object({
    name: z.string().min(1).max(255).regex(/^[a-zA-Z0-9_]+$/, 'Section name must be alphanumeric with underscores only'),
    label: z.string().min(1).max(255),
    fields: z.array(z.string().max(255)).min(1).max(50), // Max 50 fields per section
  })).max(50).optional(), // Max 50 sections
}).strict();

const stepConditionSchema = z.object({
  source: z.enum(['field', 'cost']),
  field: z.string().min(1).max(255).optional(),
  operator: z.enum(conditionOperators),
  value: z.union([z.string().max(1000), z.number(), z.boolean()]),
}).strict().refine((c) => c.source === 'cost' || c.field !== undefined, {
  message: 'Choose the form field the condition reads', path: ['field'],
});

export const approvalStepSchema = z.object({
  name: z.string().trim().min(1).max(255),
  approverType: z.enum(['user', 'group', 'manager']),
  approverUserId: z.guid().optional().nullable(),
  approverGroupId: z.guid().optional().nullable(),
  mode: z.enum(['any', 'all']).optional(),
  condition: stepConditionSchema.optional().nullable(),
}).strict()
  .refine((step) => step.approverType !== 'user' || !!step.approverUserId, {
    message: 'Choose the approver', path: ['approverUserId'],
  })
  .refine((step) => step.approverType !== 'group' || !!step.approverGroupId, {
    message: 'Choose the approval group', path: ['approverGroupId'],
  });

export const itemTaskSchema = z.object({
  key: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/),
  name: z.string().trim().min(1).max(255),
  description: z.string().max(2000).optional().nullable(),
  groupId: z.guid(),
  dueOffsetDays: z.number().int().min(0).max(365).optional().nullable(),
  required: z.boolean().optional(),
  dependsOn: z.array(z.string().max(64)).max(50).optional(),
}).strict();

const planFields = {
  approvalSteps: z.array(approvalStepSchema).max(20).optional(),
  tasks: z.array(itemTaskSchema).max(50).optional(),
  fallbackGroupId: z.guid().optional().nullable(),
};

export const createItemSchema = z.object({
  ...planFields,
  name: z.string().min(2).max(255),
  shortDescription: z.string().max(500).optional(),
  description: z.string().max(5000).optional(),
  categoryId: z.guid().optional(),
  icon: z.string().max(100).optional(),
  imageUrl: z.string().url().max(2048).optional(),
  formSchema: formSchemaSchema,
  fulfillmentGroupId: z.guid().optional(),
  approvalRequired: z.boolean().optional(),
  approvalGroupId: z.guid().optional(),
  expectedCompletionDays: z.number().int().min(1).max(365).optional(),
  costCenter: z.string().max(100).optional(),
  price: z.number().min(0).max(999999999).optional(),
  tags: z.array(z.string().max(100)).max(50).optional(),
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
});

export const updateItemSchema = z.object({
  ...planFields,
  name: z.string().min(2).max(255).optional(),
  shortDescription: z.string().max(500).optional(),
  description: z.string().max(5000).optional(),
  categoryId: z.guid().optional().nullable(),
  icon: z.string().max(100).optional(),
  imageUrl: z.string().url().max(2048).optional(),
  formSchema: formSchemaSchema.optional(),
  fulfillmentGroupId: z.guid().optional().nullable(),
  approvalRequired: z.boolean().optional(),
  approvalGroupId: z.guid().optional().nullable(),
  expectedCompletionDays: z.number().int().min(1).max(365).optional(),
  costCenter: z.string().max(100).optional(),
  price: z.number().min(0).max(999999999).optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
  tags: z.array(z.string().max(100)).max(50).optional(),
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
});

export const categoryIdParamSchema = z.object({
  id: z.guid(),
});

export const itemIdParamSchema = z.object({
  id: z.guid(),
});

export const listCategoriesQuerySchema = z.object({
  include_inactive: z.enum(['true', 'false']).optional(),
});

export const listItemsQuerySchema = z.object({
  page: z.coerce.number().int().positive().optional(),
  per_page: z.coerce.number().int().min(1).max(100).optional(),
  category_id: z.guid().optional(),
  search: z.string().max(200).optional(),
  q: z.string().max(200).optional(),
  is_active: z.enum(['true', 'false']).optional(),
  tags: z.string().max(1000).optional(), // Comma-separated tags
});


export type CreateCategoryInput = z.infer<typeof createCategorySchema>;
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;
export type FieldValidationInput = z.infer<typeof fieldValidationSchema>;
export type DefaultValueInput = z.infer<typeof defaultValueSchema>;
export type FormFieldInput = z.infer<typeof formFieldSchema>;
export type FormSchemaInput = z.infer<typeof formSchemaSchema>;
export type CreateItemInput = z.infer<typeof createItemSchema>;
export type UpdateItemInput = z.infer<typeof updateItemSchema>;
export type CategoryIdParamInput = z.infer<typeof categoryIdParamSchema>;
export type ItemIdParamInput = z.infer<typeof itemIdParamSchema>;
export type ApprovalStepInput = z.infer<typeof approvalStepSchema>;
export type ItemTaskInput = z.infer<typeof itemTaskSchema>;
export type ListCategoriesQueryInput = z.infer<typeof listCategoriesQuerySchema>;
export type ListItemsQueryInput = z.infer<typeof listItemsQuerySchema>;
