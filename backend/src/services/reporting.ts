import cron from 'cron-parser';
import { z } from 'zod';
import { pool } from '../config/database.js';
import { tenantService } from './tenant.js';
import { BadRequestError, NotFoundError } from '../utils/errors.js';
import { getOffset } from '../utils/pagination.js';
import type { PaginationParams } from '../types/index.js';
import {
  createTemplateSchema,
  createScheduleSchema,
  createWidgetSchema,
  saveReportSchema,
  updateWidgetSchema,
  updateScheduleSchema,
  updateTemplateSchema,
} from '../schemas/reporting.js';
import { queryReport, type ReportRows } from './report-query.js';

type Fields = Record<string, unknown>;
type ReportTemplate = {
  id: string;
  name: string;
  report_type: string;
  query_config: Fields;
  filters: Fields;
  output_format: string;
  created_by: string | null;
  is_public: boolean;
};
export interface ScheduledReport {
  id: string;
  name: string;
  template_id: string;
  created_by: string;
  is_active: boolean;
  schedule_type: string;
  cron_expression?: string;
  timezone?: string;
  recipients: string[];
  delivery_method: string;
  email_subject?: string;
  email_body?: string;
  webhook_url?: string;
  slack_channel?: string;
  output_format: string;
  custom_filters?: Fields;
  date_range_type?: string;
  next_run_at: Date;
  last_run_at?: Date;
}
type ReportExecution = {
  id: string;
  template_id: string;
  executed_by: string;
  status: string;
  output_format: string;
  row_count: number;
  result_data?: ReportRows;
  created_at: Date;
};
type Table = 'report_templates' | 'scheduled_reports' | 'saved_reports' | 'dashboard_widgets';

const schemaFor = (tenant: string) => tenantService.getSchemaName(tenant);
const jsonFields = new Set([
  'queryConfig',
  'filters',
  'groupings',
  'metrics',
  'chartConfig',
  'recipients',
  'customFilters',
]);
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    throw new BadRequestError(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(', '));
  return parsed.data;
}

// Field names here originate exclusively from the parsed Zod schemas and server-owned metadata.
function bindings(data: Fields) {
  const entries = Object.entries(data).filter(([, value]) => value !== undefined);
  return {
    columns: entries.map(([k]) => k.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase())),
    values: entries.map(([k, v]) => (jsonFields.has(k) ? JSON.stringify(v) : v)),
  };
}
async function insert<T>(schema: string, table: Table, data: Fields): Promise<T> {
  const { columns, values } = bindings(data);
  const row = await pool.query(
    `INSERT INTO ${schema}.${table} (${columns.join(',')}) VALUES (${values.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING *`,
    values,
  );
  return row.rows[0] as T;
}
async function edit<T>(schema: string, table: Table, id: string, data: Fields, owner?: string): Promise<T> {
  const { columns, values } = bindings(data);
  const assignments = columns.map((col, i) => `${col}=$${i + 1}`);
  assignments.push('updated_at=now()');
  values.push(id);
  let where = 'id=$' + values.length;
  if (owner) {
    values.push(owner);
    where += ' AND user_id=$' + values.length;
  }
  const r = await pool.query(
    `UPDATE ${schema}.${table} SET ${assignments.join(',')} WHERE ${where} RETURNING *`,
    values,
  );
  if (!r.rowCount) throw new NotFoundError(table, id);
  return r.rows[0] as T;
}
async function remove(schema: string, table: Table, id: string, owner?: string) {
  const r = await pool.query(
    `DELETE FROM ${schema}.${table} WHERE id=$1 ${owner ? 'AND user_id=$2' : ''}`,
    owner ? [id, owner] : [id],
  );
  if (!r.rowCount) throw new NotFoundError(table, id);
}
async function page<T>(
  select: string,
  predicate: string[],
  args: unknown[],
  order: string,
  pagination: PaginationParams,
) {
  const where = predicate.length ? ' WHERE ' + predicate.join(' AND ') : '';
  const [result, count] = await Promise.all([
    pool.query(
      `SELECT * FROM (${select}) t ${where} ORDER BY ${order} LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
      [...args, pagination.perPage, getOffset(pagination)],
    ),
    pool.query(`SELECT count(*)::int AS total FROM (${select}) t ${where}`, args),
  ]);
  return { rows: result.rows as T[], total: Number(count.rows[0].total) };
}

class ReportTemplateService {
  async list(
    tenant: string,
    pagination: PaginationParams,
    options?: { reportType?: string; isPublic?: boolean; viewer?: string },
  ) {
    const where: string[] = [],
      args: unknown[] = [];
    if (options?.reportType) {
      args.push(options.reportType);
      where.push('report_type=$' + args.length);
    }
    if (options?.isPublic !== undefined) {
      args.push(options.isPublic);
      where.push('is_public=$' + args.length);
    }
    if (options?.viewer) {
      args.push(options.viewer);
      where.push('(is_public OR created_by=$' + args.length + ')');
    }
    const r = await page<ReportTemplate>(
      `SELECT * FROM ${schemaFor(tenant)}.report_templates`,
      where,
      args,
      'name,id',
      pagination,
    );
    return { templates: r.rows, total: r.total };
  }
  async findById(tenant: string, id: string, viewer?: string): Promise<ReportTemplate | null> {
    const r = await pool.query(
      `SELECT * FROM ${schemaFor(tenant)}.report_templates WHERE id=$1 ${viewer ? 'AND (is_public OR created_by=$2)' : ''}`,
      viewer ? [id, viewer] : [id],
    );
    return r.rows[0] ?? null;
  }
  async create(tenant: string, userId: string, data: unknown) {
    return insert<ReportTemplate>(schemaFor(tenant), 'report_templates', {
      ...parse(createTemplateSchema, data),
      createdBy: userId,
    });
  }
  async update(tenant: string, id: string, data: unknown) {
    return edit<ReportTemplate>(schemaFor(tenant), 'report_templates', id, parse(updateTemplateSchema, data));
  }
  async delete(tenant: string, id: string) {
    await remove(schemaFor(tenant), 'report_templates', id);
  }
}

export function nextReportRun(type: string, expression?: string, timezone = 'UTC', now = new Date()): Date {
  const patterns: Record<string, string> = { daily: '0 8 * * *', weekly: '0 8 * * 1', monthly: '0 8 1 * *' };
  const pattern = type === 'custom' ? expression : patterns[type];
  if (!pattern) throw new BadRequestError('A valid schedule is required');
  try {
    return cron.parseExpression(pattern, { tz: timezone, currentDate: now }).next().toDate();
  } catch {
    throw new BadRequestError('Invalid schedule expression or timezone');
  }
}
class ScheduledReportService {
  async list(tenant: string, pagination: PaginationParams, viewer?: string) {
    const s = schemaFor(tenant);
    const r = await page<ScheduledReport>(
      `SELECT s.*,t.name AS template_name FROM ${s}.scheduled_reports s JOIN ${s}.report_templates t ON s.template_id=t.id`,
      viewer ? ['created_by=$1'] : [],
      viewer ? [viewer] : [],
      'created_at DESC,id',
      pagination,
    );
    return { schedules: r.rows, total: r.total };
  }
  async findById(tenant: string, id: string, viewer?: string): Promise<ScheduledReport | null> {
    const r = await pool.query(
      `SELECT * FROM ${schemaFor(tenant)}.scheduled_reports WHERE id=$1 ${viewer ? 'AND created_by=$2' : ''}`,
      viewer ? [id, viewer] : [id],
    );
    return r.rows[0] ?? null;
  }
  getById(tenant: string, id: string) {
    return this.findById(tenant, id);
  }
  async create(tenant: string, userId: string, data: unknown) {
    const d = parse(createScheduleSchema, data);
    const next = nextReportRun(d.scheduleType, d.cronExpression, d.timezone);
    return insert<ScheduledReport>(schemaFor(tenant), 'scheduled_reports', {
      ...d,
      createdBy: userId,
      nextRunAt: next,
    });
  }
  async update(tenant: string, id: string, data: unknown) {
    const d = parse(updateScheduleSchema, data);
    const prev = await this.findById(tenant, id);
    if (!prev) throw new NotFoundError('Report schedule', id);
    const changed =
      d.scheduleType !== undefined ||
      d.cronExpression !== undefined ||
      d.timezone !== undefined ||
      d.isActive === true;
    const next = changed
      ? nextReportRun(
          d.scheduleType ?? prev.schedule_type,
          d.cronExpression ?? prev.cron_expression,
          d.timezone ?? prev.timezone,
        )
      : undefined;
    return edit<ScheduledReport>(schemaFor(tenant), 'scheduled_reports', id, { ...d, nextRunAt: next });
  }
  async delete(tenant: string, id: string) {
    await remove(schemaFor(tenant), 'scheduled_reports', id);
  }
  async getDueReports(tenant: string): Promise<ScheduledReport[]> {
    return (
      await pool.query(
        `SELECT * FROM ${schemaFor(tenant)}.scheduled_reports WHERE is_active AND next_run_at <= NOW() ORDER BY next_run_at,id LIMIT 100`,
      )
    ).rows;
  }
  async updateLastRun(
    tenant: string,
    id: string,
    status: 'completed' | 'failed' = 'completed',
    error?: string,
    expectedRun?: Date | string,
  ) {
    const schedule = await this.findById(tenant, id);
    if (!schedule) throw new NotFoundError('Report schedule', id);
    const next = nextReportRun(schedule.schedule_type, schedule.cron_expression, schedule.timezone);
    await pool.query(
      `UPDATE ${schemaFor(tenant)}.scheduled_reports SET last_run_at=now(),last_run_status=$2,last_run_error=$3,next_run_at=$4,updated_at=now()
      WHERE id=$1 AND ($5::timestamptz IS NULL OR date_trunc('milliseconds',next_run_at)=$5)`,
      [id, status, error ?? null, next, expectedRun ?? null],
    );
  }
}

class ReportExecutionService {
  async list(
    tenant: string,
    pagination: PaginationParams,
    filters?: { templateId?: string; status?: string; viewer?: string },
  ) {
    const s = schemaFor(tenant),
      where: string[] = [],
      args: string[] = [];
    for (const [key, val] of Object.entries({
      template_id: filters?.templateId,
      status: filters?.status,
      executed_by: filters?.viewer,
    })) {
      if (val) {
        args.push(val);
        where.push(key + '=$' + args.length);
      }
    }
    const r = await page<ReportExecution>(
      `SELECT e.id,e.template_id,e.report_type,e.row_count,e.status,e.executed_by,e.created_at,e.completed_at,e.started_at,e.output_format,e.error_message,e.delivered,t.name AS template_name FROM ${s}.report_executions e LEFT JOIN ${s}.report_templates t ON t.id=e.template_id`,
      where,
      args,
      'created_at DESC,id',
      pagination,
    );
    return { executions: r.rows, total: r.total };
  }
  async findById(tenant: string, id: string, viewer?: string): Promise<ReportExecution | null> {
    const r = await pool.query(
      `SELECT * FROM ${schemaFor(tenant)}.report_executions WHERE id=$1 ${viewer ? 'AND executed_by=$2' : ''}`,
      viewer ? [id, viewer] : [id],
    );
    return r.rows[0] ?? null;
  }
  async preview(tenant: string, userId: string, id: string, params: Fields, viewer?: string) {
    const template = id === 'custom' ? null : await reportTemplateService.findById(tenant, id, viewer);
    if (id !== 'custom' && !template) throw new NotFoundError('Report template', id);
    return queryReport(
      schemaFor(tenant),
      userId,
      template?.report_type ?? '',
      template?.query_config ?? params,
      template ? { ...template.filters, ...params } : {},
      {},
      100,
    );
  }
  async execute(
    tenant: string,
    userId: string,
    id: string,
    options: {
      outputFormat?: string;
      dateRangeStart?: Date;
      dateRangeEnd?: Date;
      filters?: Fields;
      scheduledId?: string;
      viewer?: string;
    } = {},
  ) {
    const s = schemaFor(tenant),
      template = await reportTemplateService.findById(tenant, id, options.viewer);
    if (!template) throw new NotFoundError('Report template', id);
    const format = options.outputFormat ?? template.output_format,
      filters = { ...template.filters, ...options.filters };
    if (!['pdf', 'excel', 'xlsx', 'json', 'csv'].includes(format))
      throw new BadRequestError('Unsupported export format');
    const data = await queryReport(
      s,
      userId,
      template.report_type,
      template.query_config,
      filters,
      { start: options.dateRangeStart, end: options.dateRangeEnd },
      10000,
    );
    const r = await pool.query(
      `INSERT INTO ${s}.report_executions
      (template_id,scheduled_id,report_type,filters_used,date_range_start,date_range_end,output_format,row_count,status,started_at,completed_at,executed_by,result_data)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'completed',now(),now(),$9,$10) RETURNING id,template_id,executed_by,status,output_format,row_count,created_at,started_at,completed_at`,
      [
        id,
        options.scheduledId ?? null,
        template.report_type,
        JSON.stringify(filters),
        options.dateRangeStart,
        options.dateRangeEnd,
        format,
        data.rows.length,
        userId,
        JSON.stringify(data),
      ],
    );
    return { execution: r.rows[0] as ReportExecution, data };
  }
}

class SavedReportService {
  async list(tenant: string, userId: string) {
    return (
      await pool.query(
        `SELECT * FROM ${schemaFor(tenant)}.saved_reports WHERE user_id=$1 ORDER BY created_at DESC`,
        [userId],
      )
    ).rows;
  }
  async create(tenant: string, userId: string, data: unknown) {
    return insert(schemaFor(tenant), 'saved_reports', { ...parse(saveReportSchema, data), userId });
  }
  async delete(tenant: string, userId: string, id: string) {
    await remove(schemaFor(tenant), 'saved_reports', id, userId);
  }
}
class DashboardWidgetService {
  async list(tenant: string, userId: string) {
    return (
      await pool.query(
        `SELECT * FROM ${schemaFor(tenant)}.dashboard_widgets WHERE user_id=$1 ORDER BY position_y,position_x,id`,
        [userId],
      )
    ).rows;
  }
  async create(tenant: string, userId: string, data: unknown) {
    return insert(schemaFor(tenant), 'dashboard_widgets', { ...parse(createWidgetSchema, data), userId });
  }
  async update(tenant: string, userId: string, id: string, data: unknown) {
    return edit(schemaFor(tenant), 'dashboard_widgets', id, parse(updateWidgetSchema, data), userId);
  }
  async delete(tenant: string, userId: string, id: string) {
    await remove(schemaFor(tenant), 'dashboard_widgets', id, userId);
  }
}

export const reportTemplateService = new ReportTemplateService();
export const scheduledReportService = new ScheduledReportService();
export const reportExecutionService = new ReportExecutionService();
export const savedReportService = new SavedReportService();
export const dashboardWidgetService = new DashboardWidgetService();
