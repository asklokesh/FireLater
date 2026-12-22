import { z } from 'zod';

export const createTemplateSchema = z.object({
  name: z.string().min(1).max(255),
  description: z.string().max(1000).optional(),
  reportType: z.string().min(1),
  queryConfig: z.record(z.string(), z.unknown()).optional(),
  filters: z.record(z.string(), z.unknown()).optional(),
  groupings: z.array(z.string()).optional(),
  metrics: z.array(z.string()).optional(),
  chartConfig: z.record(z.string(), z.unknown()).optional(),
  outputFormat: z.enum(['json', 'csv', 'pdf', 'excel']).optional(),
  includeCharts: z.boolean().optional(),
  isPublic: z.boolean().optional(),
});

export const createScheduleSchema = z.object({
  templateId: z.guid(),
  name: z.string().min(1).max(255),
  description: z.string().max(1000).optional(),
  scheduleType: z.enum(['daily', 'weekly', 'monthly', 'custom']),
  cronExpression: z.string().optional(),
  timezone: z.string().optional(),
  deliveryMethod: z.enum(['workspace', 'email', 'webhook', 'slack']),
  recipients: z.array(z.string()),
  emailSubject: z.string().optional(),
  emailBody: z.string().optional(),
  webhookUrl: z.string().url().optional(),
  slackChannel: z.string().optional(),
  outputFormat: z.enum(['json', 'csv', 'pdf', 'excel']).optional(),
  customFilters: z.record(z.string(), z.unknown()).optional(),
  dateRangeType: z.string().optional(),
});

export const createWidgetSchema = z.object({
  widgetType: z.enum(['chart', 'stat', 'table', 'list']),
  title: z.string().max(255).optional(),
  positionX: z.number().int().min(0).optional(),
  positionY: z.number().int().min(0).optional(),
  width: z.number().int().min(1).max(12).optional(),
  height: z.number().int().min(1).max(12).optional(),
  dataSource: z.string().min(1),
  filters: z.record(z.string(), z.unknown()).optional(),
  refreshInterval: z.number().int().min(60).optional(),
  chartType: z.enum(['line', 'bar', 'pie', 'donut', 'area']).optional(),
  chartConfig: z.record(z.string(), z.unknown()).optional(),
  colorScheme: z.string().optional(),
  showLegend: z.boolean().optional(),
});

export const idParamSchema = z.object({
  id: z.guid(),
});


export type CreateTemplateInput = z.infer<typeof createTemplateSchema>;
export type CreateScheduleInput = z.infer<typeof createScheduleSchema>;
export type CreateWidgetInput = z.infer<typeof createWidgetSchema>;
export type IdParamInput = z.infer<typeof idParamSchema>;

export const executeReportSchema = z.object({
  templateId: z.guid(),
  outputFormat: z.string().max(50).optional(),
  dateRangeStart: z.string().max(64).optional(),
  dateRangeEnd: z.string().max(64).optional(),
  filters: z.record(z.string(), z.unknown()).optional(),
}).passthrough();

export const saveReportSchema = z.object({
  name: z.string().min(1).max(255),
  description: z.string().max(2000).optional(),
  reportType: z.string().min(1).max(100),
  filters: z.record(z.string(), z.unknown()).optional(),
  groupings: z.array(z.string().max(100)).max(50).optional(),
  dateRangeType: z.string().max(50).optional(),
  chartType: z.string().max(50).optional(),
  sortBy: z.string().max(100).optional(),
  sortOrder: z.string().max(10).optional(),
});

export const updateTemplateSchema = createTemplateSchema.partial();

export const updateScheduleSchema = createScheduleSchema.partial().extend({isActive: z.boolean().optional()});

export const updateWidgetSchema = createWidgetSchema.partial();
