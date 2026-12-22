import { z } from 'zod';
import type { RouteSchemas } from '../../schemas/index.js';
import { supportedSource, supportedEntity } from '../../schemas/migration.js';

const titles: Record<string, string> = {
  'PUT /v1/settings': 'Edit private workspace settings',
  'PUT /v1/users/:id': 'Edit user profile details',
  'POST /v1/catalog/items': 'Create a service catalog item',
  'PUT /v1/catalog/items/:id': 'Edit a service catalog item',
  'POST /v1/applications/:id/environments': 'Create an application environment',
  'PUT /v1/applications/:id/environments/:envId': 'Edit an application environment',
  'PUT /v1/auth/password': 'Change my password',
  'POST /v1/users': 'Add a workspace user',
  'POST /v1/notifications/channels': 'Create a notification channel',
  'PUT /v1/notifications/channels/:id': 'Edit a notification channel',
  'PUT /v1/notifications/templates/:eventType/:channelType': 'Edit a notification template',
  'GET /v1/oncall/schedules/:scheduleId/ical': 'Download an on-call calendar',
  'POST /v1/oncall/schedules/:scheduleId/ical/subscribe': 'Create a private calendar subscription',
  'DELETE /v1/oncall/schedules/:scheduleId/ical/subscribe': 'Revoke a calendar subscription',
  'POST /v1/cloud/accounts': 'Add a cloud account',
  'PUT /v1/cloud/accounts/:id': 'Edit a cloud account',
  'POST /v1/cloud/accounts/:id/test': 'Test a cloud connection',
  'POST /v1/reports/schedules': 'Schedule report delivery',
  'PUT /v1/reports/schedules/:id': 'Edit report delivery',
  'POST /v1/reports/schedules/:id/dispatch-due': 'Dispatch a due report',
  'GET /v1/reports/executions/:id/download': 'Download a report',
  'GET /v1/attachments/file/:id/download': 'Download an attachment',
  'POST /v1/attachments/:entityType/:entityId': 'Upload an attachment',
  'GET /v1/audit/export': 'Download audit records',
  'POST /v1/audit/alert-rules': 'Create an audit alert rule',
  'PATCH /v1/audit/alert-rules/:id': 'Edit an audit alert rule',
  'POST /v1/workflows/rules': 'Create a workflow rule',
  'PATCH /v1/workflows/rules/:id': 'Edit a workflow rule',
  'POST /v1/workflows/rules/:id/toggle': 'Toggle a workflow rule',
  'POST /v1/workflows/rules/:id/test': 'Test a workflow rule',
  'POST /v1/email/configs': 'Create an inbound email configuration',
  'PATCH /v1/email/configs/:id': 'Edit an inbound email configuration',
  'GET /v1/email/logs': 'Inspect email processing history',
  'POST /v1/email/test': 'Test email processing',
  'GET /v1/email/webhook-urls': 'View inbound email URLs',
  'GET /v1/integrations/webhooks/events': 'List webhook event types',
  'GET /v1/integrations/api-keys': 'List workspace API keys',
  'GET /v1/integrations/api-keys/:id': 'Inspect an API key',
  'POST /v1/integrations/api-keys': 'Create a workspace API key',
  'PATCH /v1/integrations/api-keys/:id': 'Edit a workspace API key',
  'DELETE /v1/integrations/api-keys/:id': 'Revoke a workspace API key',
  'POST /v1/integrations/api-keys/validate': 'Validate a workspace API key',
  'GET /v1/integrations/webhooks': 'List outbound webhooks',
  'GET /v1/integrations/webhooks/:id': 'Inspect an outbound webhook',
  'POST /v1/integrations/webhooks': 'Create an outbound webhook',
  'PATCH /v1/integrations/webhooks/:id': 'Edit an outbound webhook',
  'DELETE /v1/integrations/webhooks/:id': 'Remove an outbound webhook',
  'POST /v1/integrations/webhooks/:id/test': 'Test webhook delivery',
  'GET /v1/integrations/webhooks/:id/deliveries': 'Inspect webhook deliveries',
  'POST /v1/integrations': 'Connect an integration',
  'PATCH /v1/integrations/:id': 'Edit an integration connection',
  'POST /v1/integrations/:id/test': 'Test an integration connection',
  'GET /v1/integrations/:id/logs': 'Inspect integration logs',
  'GET /v1/changes/:id/import-history': 'View imported change history',
  'GET /v1/issues/:id/import-history': 'View imported issue history',
  'GET /v1/requests/:id/import-history': 'View imported request history',
  'POST /v1/migration/upload': 'Upload records for import',
  'GET /v1/sso/providers': 'List identity providers',
  'POST /v1/sso/providers': 'Connect an identity provider',
  'PATCH /v1/sso/providers/:id': 'Edit an identity provider',
  'DELETE /v1/sso/providers/:id': 'Remove an identity provider',
  'POST /v1/data-security/unmask': 'Reveal a protected field',
  'POST /v1/compliance-reports/schedules': 'Schedule a compliance report',
  'PUT /v1/compliance-reports/schedules/:id': 'Edit a compliance report schedule',
  'GET /v1/vendor-risk/vendors/export': 'Download the vendor register',
  'POST /v1/jobs/queues/:queueName/jobs/:jobId/retry': 'Retry a failed workspace job',
};
const uploads = new Set(['POST /v1/migration/upload', 'POST /v1/attachments/:entityType/:entityId']);
const downloads = new Set(['GET /v1/oncall/schedules/:scheduleId/ical', 'GET /v1/reports/executions/:id/download',
  'GET /v1/attachments/file/:id/download', 'GET /v1/audit/export', 'GET /v1/vendor-risk/vendors/export']);
const noBody = new Set(['POST /v1/oncall/schedules/:scheduleId/ical/subscribe', 'POST /v1/cloud/accounts/:id/test', 'POST /v1/integrations/:id/test', 'POST /v1/integrations/webhooks/:id/test',
  'POST /v1/workflows/rules/:id/toggle', 'POST /v1/reports/schedules/:id/dispatch-due', 'POST /v1/jobs/queues/:queueName/jobs/:jobId/retry']);

export function privateDescriptor(method: string, template: string) {
  const operation = method + ' ' + template;
  if (!Object.hasOwn(titles, operation)) return undefined;
  const encoding = uploads.has(operation) ? 'multipart' : ['GET', 'DELETE'].includes(method) || noBody.has(operation) ? 'none' : 'json';
  const responseType = downloads.has(operation) ? 'download' : method === 'DELETE' && !template.endsWith('/ical/subscribe') ? 'empty' : 'json';
  return { operation, title: titles[operation], method, template, area: template.split('/')[2], encoding, responseType };
}

export function privateDetail(action: NonNullable<ReturnType<typeof privateDescriptor>>, sources: RouteSchemas) {
  const slots = { ...sources };
  if (action.encoding === 'none' || action.encoding === 'multipart') delete slots.body;
  if (action.operation === 'POST /v1/migration/upload') {
    slots.body = z.object({ sourceSystem: supportedSource, entityType: supportedEntity, mappingTemplateId: z.guid().optional() });
  }
  const schemas = Object.fromEntries(Object.entries(slots).filter(([key, schema]) => key !== 'alsoQuery' && schema)
    .map(([key, schema]) => [key, z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' })]));
  return { ...action, schemas, ...(action.encoding === 'multipart' ? { file: { field: 'file', required: true } } : {}) };
}
