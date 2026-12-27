import { sayIn } from '../i18n/index.js';
import { requestLanguage } from '../plugins/i18n.js';
import { FastifyInstance } from 'fastify';
import {
  complianceReportsService,
  REPORT_TYPE_META,
  type ReportType,
} from '../services/compliance-reports.js';
import { requirePermission } from '../middleware/auth.js';
import { validate } from '../middleware/validation.js';
import {
  createScheduleSchema,
  generateReportSchema,
  idParamSchema,
  updateScheduleSchema,
  type CreateScheduleInput,
  type GenerateReportInput,
  type IdParamInput,
  type UpdateScheduleInput,
} from '../schemas/compliance-reports.js';

// ============================================
// SCHEMAS
// ============================================






// ============================================
// ROUTES
// ============================================

async function registerRoutes(app: FastifyInstance) {
  // --------------------------------------------------
  // GET /compliance-reports/types
  // List all available report types with metadata
  // --------------------------------------------------
  app.get(
    '/types',
    { preHandler: [requirePermission('admin:read')] },
    async (request, reply) => {
      const say = sayIn(requestLanguage(request));
      const types = (Object.keys(REPORT_TYPE_META) as ReportType[]).map((key) => ({
        type: key,
        ...REPORT_TYPE_META[key],
        label: say(REPORT_TYPE_META[key].label),
        description: say(REPORT_TYPE_META[key].description),
      }));

      reply.send({ types });
    }
  );

  // --------------------------------------------------
  // POST /compliance-reports/generate
  // Generate a compliance report on-demand
  // --------------------------------------------------
  app.post(
    '/generate',
    { preHandler: [requirePermission('admin:read'), validate({ body: generateReportSchema })] },
    async (request, reply) => {
      const { tenantSlug } = request.user;
      const body = request.body as GenerateReportInput;

      const params = {
        from: new Date(body.from),
        to: new Date(body.to),
        format: body.format,
      };

      const result = await complianceReportsService.generateReport(
        tenantSlug,
        body.reportType as ReportType,
        params
      );

      // Record the ad-hoc run
      await complianceReportsService.recordRun(tenantSlug, null, body.reportType as ReportType, result).catch(() => {
        // Non-fatal: don't fail the response if audit recording fails
      });

      if (body.format === 'csv') {
        const csv = complianceReportsService.exportToCsv(result);
        reply
          .header('Content-Type', 'text/csv')
          .header(
            'Content-Disposition',
            `attachment; filename="compliance-${body.reportType}-${new Date().toISOString().slice(0, 10)}.csv"`
          )
          .send(csv);
        return;
      }

      reply.send({ report: result });
    }
  );

  // --------------------------------------------------
  // GET /compliance-reports/schedules
  // List all report schedules for this tenant
  // --------------------------------------------------
  app.get(
    '/schedules',
    { preHandler: [requirePermission('admin:read')] },
    async (request, reply) => {
      const { tenantSlug } = request.user;
      const schedules = await complianceReportsService.listSchedules(tenantSlug);
      reply.send({ schedules });
    }
  );

  // --------------------------------------------------
  // POST /compliance-reports/schedules
  // Create a new report schedule
  // --------------------------------------------------
  app.post(
    '/schedules',
    { preHandler: [requirePermission('admin:write'), validate({ body: createScheduleSchema })] },
    async (request, reply) => {
      const { tenantSlug } = request.user;
      const body = request.body as CreateScheduleInput;

      const schedule = await complianceReportsService.createSchedule(tenantSlug, {
        reportType: body.reportType as ReportType,
        name: body.name,
        description: body.description,
        cadence: body.cadence,
        recipients: body.recipients,
      });

      reply.code(201).send({ schedule });
    }
  );

  // --------------------------------------------------
  // PUT /compliance-reports/schedules/:id
  // Update an existing report schedule
  // --------------------------------------------------
  app.put(
    '/schedules/:id',
    { preHandler: [requirePermission('admin:write'), validate({ params: idParamSchema, body: updateScheduleSchema })] },
    async (request, reply) => {
      const { tenantSlug } = request.user;
      const { id } = request.params as IdParamInput;
      const body = request.body as UpdateScheduleInput;

      const schedule = await complianceReportsService.updateSchedule(tenantSlug, id, body);

      if (!schedule) {
        reply.code(404).send({ error: 'Schedule not found' });
        return;
      }

      reply.send({ schedule });
    }
  );

  // --------------------------------------------------
  // GET /compliance-reports/runs
  // List recent report runs
  // --------------------------------------------------
  app.get(
    '/runs',
    { preHandler: [requirePermission('admin:read')] },
    async (request, reply) => {
      const { tenantSlug } = request.user;
      const query = request.query as Record<string, string>;
      const limit = Math.min(parseInt(query.limit ?? '50', 10), 200);

      const runs = await complianceReportsService.listRuns(tenantSlug, limit);
      reply.send({ runs });
    }
  );
}

export default async function complianceReportRoutes(app: FastifyInstance) {
  await app.register(registerRoutes);
  // Previously published double-prefixed URLs continue to resolve.
  await app.register(registerRoutes, { prefix: '/compliance-reports' });
}
