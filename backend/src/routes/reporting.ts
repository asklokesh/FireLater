import { sayIn } from '../i18n/index.js';
import { requestLanguage } from '../plugins/i18n.js';
import { reportExportService, type ExportFormat } from '../services/report-export.js';
import { FastifyInstance, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  reportTemplateService,
  scheduledReportService,
  reportExecutionService,
  savedReportService,
  dashboardWidgetService,
} from '../services/reporting.js';
import { dashboardViews, dashboardViewInput, dashboardViewUpdate } from '../services/dashboard-views.js';
import { dashboardService } from '../services/dashboard.js';
import { requirePermission } from '../middleware/auth.js';
import { parsePagination, createPaginatedResponse } from '../utils/pagination.js';
import { validate } from '../middleware/validation.js';
import {
  createScheduleSchema,
  createTemplateSchema,
  createWidgetSchema,
  idParamSchema,
  type IdParamInput,
  updateTemplateSchema,
  updateScheduleSchema,
  updateWidgetSchema,
} from '../schemas/reporting.js';

// ============================================
// SCHEMAS
// ============================================




// Parameter validation schemas

// Export schemas for testing
export { createTemplateSchema, createScheduleSchema, createWidgetSchema };

const viewer = (request: FastifyRequest) => request.user.roles?.includes('admin') ? undefined : request.user.userId;

export default async function reportingRoutes(app: FastifyInstance) {
  // ============================================
  // REPORT TEMPLATES
  // ============================================

  // List report templates
  app.get('/templates', {
    preHandler: [requirePermission('reports:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const query = request.query as Record<string, string>;
    const pagination = parsePagination(query);

    const { templates, total } = await reportTemplateService.list(tenantSlug, pagination, {
      viewer: viewer(request),
      reportType: query.report_type,
      isPublic: query.is_public === 'true' ? true : query.is_public === 'false' ? false : undefined,
    });
    reply.send(createPaginatedResponse(templates, total, pagination));
  });

  // Get report template
  app.get<{ Params: { id: string } }>('/templates/:id', {
    preHandler: [requirePermission('reports:read'), validate({ params: idParamSchema })],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as IdParamInput;
    const template = await reportTemplateService.findById(tenantSlug, id, viewer(request));

    if (!template) {
      return reply.status(404).send({
        statusCode: 404,
        error: 'Not Found',
        message: `Report template '${id}' not found`,
      });
    }

    reply.send({ template });
  });

  // Create report template
  app.post('/templates', {
    preHandler: [requirePermission('reports:create')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const data = request.body as z.infer<typeof createTemplateSchema>;
    const template = await reportTemplateService.create(tenantSlug, userId, data);
    reply.status(201).send({ template });
  });

  // Update report template
  app.put<{ Params: { id: string } }>('/templates/:id', {
    preHandler: [requirePermission('reports:manage'), validate({ body: updateTemplateSchema, params: idParamSchema })],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as IdParamInput;
    const data = request.body as Partial<z.infer<typeof createTemplateSchema>>;
    const template = await reportTemplateService.update(tenantSlug, id, data);
    reply.send({ template });
  });

  // Delete report template
  app.delete<{ Params: { id: string } }>('/templates/:id', {
    preHandler: [requirePermission('reports:manage'), validate({ params: idParamSchema })],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as IdParamInput;
    await reportTemplateService.delete(tenantSlug, id);
    reply.status(204).send();
  });

  // ============================================
  // SCHEDULED REPORTS
  // ============================================

  // List scheduled reports
  app.get('/schedules', {
    preHandler: [requirePermission('reports:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const query = request.query as Record<string, string>;
    const pagination = parsePagination(query);

    const { schedules, total } = await scheduledReportService.list(tenantSlug, pagination, viewer(request));
    reply.send(createPaginatedResponse(schedules, total, pagination));
  });

  // Get scheduled report
  app.get<{ Params: { id: string } }>('/schedules/:id', {
    preHandler: [requirePermission('reports:read'), validate({ params: idParamSchema })],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as IdParamInput;
    const schedule = await scheduledReportService.findById(tenantSlug, id, viewer(request));

    if (!schedule) {
      return reply.status(404).send({
        statusCode: 404,
        error: 'Not Found',
        message: `Scheduled report '${id}' not found`,
      });
    }

    reply.send({ schedule });
  });

  app.post<{ Params: IdParamInput }>('/schedules/:id/dispatch-due', {
    preHandler: [requirePermission('reports:manage'), validate({ params: idParamSchema })],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const schedule = await scheduledReportService.findById(tenantSlug, request.params.id, viewer(request));
    if (!schedule) return reply.code(404).send({ message: 'Schedule not found.' });
    if (!schedule.is_active || !schedule.next_run_at || new Date(schedule.next_run_at).getTime() > Date.now()) return { queued: false };
    const { enqueueScheduledReport } = await import('../jobs/processors/scheduledReports.js');
    await enqueueScheduledReport(tenantSlug, { id: schedule.id, next_run_at: schedule.next_run_at });
    return { queued: true };
  });

  // Create scheduled report
  app.post('/schedules', {
    preHandler: [requirePermission('reports:manage')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const data = request.body as z.infer<typeof createScheduleSchema>;
    const schedule = await scheduledReportService.create(tenantSlug, userId, data);
    reply.status(201).send({ schedule });
  });

  // Update scheduled report
  app.put<{ Params: { id: string } }>('/schedules/:id', {
    preHandler: [requirePermission('reports:manage'), validate({ body: updateScheduleSchema, params: idParamSchema })],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as IdParamInput;
    const data = request.body as Partial<z.infer<typeof createScheduleSchema>>;
    const schedule = await scheduledReportService.update(tenantSlug, id, data);
    reply.send({ schedule });
  });

  // Delete scheduled report
  app.delete<{ Params: { id: string } }>('/schedules/:id', {
    preHandler: [requirePermission('reports:manage'), validate({ params: idParamSchema })],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as IdParamInput;
    await scheduledReportService.delete(tenantSlug, id);
    reply.status(204).send();
  });

  // ============================================
  // REPORT EXECUTIONS
  // ============================================

  // List report executions
  app.get('/executions', {
    preHandler: [requirePermission('reports:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const query = request.query as Record<string, string>;
    const pagination = parsePagination(query);

    const { executions, total } = await reportExecutionService.list(tenantSlug, pagination, {
      viewer: viewer(request),
      templateId: query.template_id,
      status: query.status,
    });
    reply.send(createPaginatedResponse(executions, total, pagination));
  });

  // Get report execution
  app.get<{ Params: { id: string } }>('/executions/:id', {
    preHandler: [requirePermission('reports:read'), validate({ params: idParamSchema })],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as IdParamInput;
    const execution = await reportExecutionService.findById(tenantSlug, id, viewer(request));

    if (!execution) {
      return reply.status(404).send({
        statusCode: 404,
        error: 'Not Found',
        message: `Report execution '${id}' not found`,
      });
    }

    reply.send({ execution });
  });

  app.post<{Params:{id:string};Body:{parameters?: Record<string,unknown>}}>('/templates/:id/preview', {
    preHandler: [requirePermission('reports:read'), validate({
      params: z.object({id:z.union([z.guid(), z.literal('custom')])}),
      body: z.object({parameters:z.record(z.string(),z.unknown()).optional()}).default({}),
    })],
  }, async request => reportExecutionService.preview(request.user.tenantSlug,request.user.userId,request.params.id,request.body.parameters??{},viewer(request)));

  app.get<{Params:{id:string}}>('/executions/:id/download', {
    preHandler: [requirePermission('reports:export'), validate({ params: idParamSchema })],
  }, async (request, reply) => {
    const row = await reportExecutionService.findById(request.user.tenantSlug,request.params.id,viewer(request));
    if (!row?.result_data) return reply.code(404).send({message:'Report output not found'});
    const format = (row.output_format === 'excel' ? 'xlsx' : row.output_format) as ExportFormat;
    const language = requestLanguage(request);
    const result = await reportExportService.export({title:sayIn(language)('Service operations report'),generatedAt:new Date(row.created_at),data:row.result_data.rows},format,language);
    return reply.type(result.mimeType).header('Content-Disposition',`attachment; filename="report-${row.id}${result.extension}"`).send(result.content);
  });

  // Execute report
  app.post('/execute', {
    preHandler: [requirePermission('reports:read'), validate({body:z.object({
      templateId:z.guid(),outputFormat:z.enum(['pdf','csv','json','xlsx','excel']).optional(),
      dateRangeStart:z.string().datetime().optional(),dateRangeEnd:z.string().datetime().optional(),
      filters:z.record(z.string(),z.unknown()).optional(),
    })})],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const body = request.body as {
      templateId: string;
      outputFormat?: string;
      dateRangeStart?: string;
      dateRangeEnd?: string;
      filters?: Record<string, unknown>;
    };

    const result = await reportExecutionService.execute(tenantSlug, userId, body.templateId, {
      viewer: viewer(request),
      outputFormat: body.outputFormat,
      dateRangeStart: body.dateRangeStart ? new Date(body.dateRangeStart) : undefined,
      dateRangeEnd: body.dateRangeEnd ? new Date(body.dateRangeEnd) : undefined,
      filters: body.filters,
    });

    reply.status(201).send(result);
  });

  // ============================================
  // SAVED REPORTS (User bookmarks)
  // ============================================

  // List saved reports
  app.get('/saved', {
    preHandler: [requirePermission('reports:read')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const saved = await savedReportService.list(tenantSlug, userId);
    reply.send({ saved });
  });

  // Create saved report
  app.post('/saved', {
    preHandler: [requirePermission('reports:read')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const data = request.body as {
      name: string;
      description?: string;
      reportType: string;
      filters?: Record<string, unknown>;
      groupings?: string[];
      dateRangeType?: string;
      chartType?: string;
      sortBy?: string;
      sortOrder?: string;
    };

    const saved = await savedReportService.create(tenantSlug, userId, data);
    reply.status(201).send({ saved });
  });

  // Delete saved report
  app.delete<{ Params: { id: string } }>('/saved/:id', {
    preHandler: [requirePermission('reports:read'), validate({ params: idParamSchema })],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { id } = request.params as IdParamInput;
    await savedReportService.delete(tenantSlug, userId, id);
    reply.status(204).send();
  });

  // ============================================
  // DASHBOARD WIDGETS
  // ============================================

  app.get('/views', { preHandler: requirePermission('dashboards:read') }, async request => ({
    views: await dashboardViews.list(request.user.tenantSlug, request.user.userId),
  }));
  app.get<{ Params: IdParamInput }>('/views/:id', {
    preHandler: [requirePermission('dashboards:read'), validate({ params: idParamSchema })],
  }, async request => ({ view: await dashboardViews.get(request.user.tenantSlug, request.user.userId, request.params.id) }));

  app.post<{ Body: z.infer<typeof dashboardViewInput> }>('/views', {
    preHandler: [requirePermission('dashboards:manage'), validate({ body: dashboardViewInput })],
  }, async (request, reply) => {
    const view = await dashboardViews.create(request.user.tenantSlug, request.user.userId, request.body);
    return reply.code(201).send({ view });
  });
  app.put<{ Params: IdParamInput; Body: z.infer<typeof dashboardViewUpdate> }>('/views/:id', {
    preHandler: [requirePermission('dashboards:manage'), validate({ params: idParamSchema, body: dashboardViewUpdate })],
  }, async request => ({
    view: await dashboardViews.update(request.user.tenantSlug, request.user.userId, request.params.id, request.body),
  }));
  app.delete<{ Params: IdParamInput }>('/views/:id', {
    preHandler: [requirePermission('dashboards:manage'), validate({ params: idParamSchema })],
  }, async (request, reply) => {
    await dashboardViews.remove(request.user.tenantSlug, request.user.userId, request.params.id);
    return reply.code(204).send();
  });

  // List dashboard widgets
  app.get('/widgets', {
    preHandler: [requirePermission('dashboards:read')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const widgets = await dashboardWidgetService.list(tenantSlug, userId);
    reply.send({ widgets });
  });

  // Create dashboard widget
  app.post('/widgets', {
    preHandler: [requirePermission('dashboards:manage')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const data = request.body as z.infer<typeof createWidgetSchema>;
    const widget = await dashboardWidgetService.create(tenantSlug, userId, data);
    reply.status(201).send({ widget });
  });

  // Update dashboard widget
  app.put<{ Params: { id: string } }>('/widgets/:id', {
    preHandler: [requirePermission('dashboards:manage'), validate({ body: updateWidgetSchema, params: idParamSchema })],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { id } = request.params as IdParamInput;
    const data = request.body as Partial<z.infer<typeof createWidgetSchema>>;
    const widget = await dashboardWidgetService.update(tenantSlug, userId, id, data);
    reply.send({ widget });
  });

  // Delete dashboard widget
  app.delete<{ Params: { id: string } }>('/widgets/:id', {
    preHandler: [requirePermission('dashboards:manage'), validate({ params: idParamSchema })],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { id } = request.params as IdParamInput;
    await dashboardWidgetService.delete(tenantSlug, userId, id);
    reply.status(204).send();
  });

  // ============================================
  // DASHBOARD DATA ENDPOINTS
  // ============================================

  // Get dashboard overview
  app.get('/dashboard/overview', {
    preHandler: [requirePermission('dashboards:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const overview = await dashboardService.getOverview(tenantSlug);
    reply.send(overview);
  });

  // Get issue trends
  app.get<{ Querystring: { days?: string } }>('/dashboard/issues/trends', {
    schema: { querystring: { type: 'object', properties: { days: { type: 'integer', minimum: 1, maximum: 366 } } } },
    preHandler: [requirePermission('dashboards:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const days = request.query.days ? parseInt(request.query.days, 10) : 30;
    const trends = await dashboardService.getIssueTrends(tenantSlug, days);
    reply.send({ trends });
  });

  // Get issues by priority
  app.get('/dashboard/issues/by-priority', {
    preHandler: [requirePermission('dashboards:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const data = await dashboardService.getIssuesByPriority(tenantSlug);
    reply.send({ data });
  });

  // Get issues by status
  app.get('/dashboard/issues/by-status', {
    preHandler: [requirePermission('dashboards:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const data = await dashboardService.getIssuesByStatus(tenantSlug);
    reply.send({ data });
  });

  // Get change success rate
  app.get<{ Querystring: { days?: string } }>('/dashboard/changes/success-rate', {
    preHandler: [requirePermission('dashboards:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const days = request.query.days ? parseInt(request.query.days, 10) : 30;
    const data = await dashboardService.getChangeSuccessRate(tenantSlug, days);
    reply.send({ data });
  });

  // Get health distribution
  app.get('/dashboard/health/distribution', {
    preHandler: [requirePermission('dashboards:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const distribution = await dashboardService.getHealthDistribution(tenantSlug);
    reply.send({ distribution });
  });

  // Get health by tier
  app.get('/dashboard/health/by-tier', {
    preHandler: [requirePermission('dashboards:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const data = await dashboardService.getHealthByTier(tenantSlug);
    reply.send({ data });
  });

  // Get critical applications
  app.get<{ Querystring: { limit?: string } }>('/dashboard/health/critical', {
    preHandler: [requirePermission('dashboards:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const limit = request.query.limit ? parseInt(request.query.limit, 10) : 5;
    const apps = await dashboardService.getCriticalApplications(tenantSlug, limit);
    reply.send({ apps });
  });

  // Get requests by item
  app.get<{ Querystring: { limit?: string } }>('/dashboard/requests/by-item', {
    preHandler: [requirePermission('dashboards:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const limit = request.query.limit ? parseInt(request.query.limit, 10) : 10;
    const data = await dashboardService.getRequestsByItem(tenantSlug, limit);
    reply.send({ data });
  });

  // Get upcoming changes
  app.get<{ Querystring: { days?: string } }>('/dashboard/changes/upcoming', {
    preHandler: [requirePermission('dashboards:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const days = request.query.days ? parseInt(request.query.days, 10) : 7;
    const changes = await dashboardService.getUpcomingChanges(tenantSlug, days);
    reply.send({ changes });
  });

  // Get recent activity
  app.get<{ Querystring: { limit?: string } }>('/dashboard/activity', {
    preHandler: [requirePermission('dashboards:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const limit = request.query.limit ? parseInt(request.query.limit, 10) : 20;
    const activity = await dashboardService.getRecentActivity(tenantSlug, limit);
    reply.send({ activity });
  });

  // Get SLA compliance
  app.get('/dashboard/sla', {
    preHandler: [requirePermission('dashboards:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const data = await dashboardService.getSlaCompliance(tenantSlug);
    reply.send({ data });
  });

  // Get cloud cost trends
  app.get<{ Querystring: { months?: string } }>('/dashboard/costs/trends', {
    preHandler: [requirePermission('dashboards:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const months = request.query.months ? parseInt(request.query.months, 10) : 6;
    const trends = await dashboardService.getCloudCostTrends(tenantSlug, months);
    reply.send({ trends });
  });

  // Get mobile summary
  app.get('/dashboard/mobile', {
    preHandler: [requirePermission('dashboards:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const summary = await dashboardService.getMobileSummary(tenantSlug);
    reply.send(summary);
  });
}
