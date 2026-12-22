import { z } from 'zod';

export const jobIdParamSchema = z.object({ jobId: z.guid() });
export type JobIdParams = z.infer<typeof jobIdParamSchema>;
export const supportedSource = z.enum(['generic_csv', 'servicenow', 'jira', 'bmc_remedy']);
export const supportedEntity = z.enum(['incident', 'request','change']);
export const importField = z.enum([
  'external_id',
  'title',
  'description',
  'priority',
  'status',
  'created_at',
  'requester_email',
  'assigned_to_email','change_type','risk_level','implementation_plan','rollback_plan','planned_start','planned_end',
]);
const mapping = z.object({
  sourceField: z.string().trim().min(1).max(128),
  targetField: importField,
  required: z.boolean().default(false),
  transformation: z.enum(['trim', 'uppercase', 'lowercase']).optional(),
});
export const saveMappingTemplateSchema = z
  .object({
    tenantSlug: z.string().optional(),
    name: z.string().trim().min(1).max(255),
    sourceSystem: supportedSource,
    entityType: supportedEntity,
    fieldMappings: z.array(mapping).min(1).max(32),
  })
  .strict();
export const executeMigrationBodySchema = z.object({ continueOnError: z.boolean().optional() }).strict();
export type ExecuteMigrationBodyInput = z.infer<typeof executeMigrationBodySchema>;
export type SaveMappingTemplateInput = z.infer<typeof saveMappingTemplateSchema>;
