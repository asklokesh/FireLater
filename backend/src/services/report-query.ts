import { z } from 'zod';
import { pool } from '../config/database.js';
import { BadRequestError, ForbiddenError } from '../utils/errors.js';

const column = z.object({
  field: z.string(),
  label: z.string().max(100).optional(),
  aggregation: z.enum(['none', 'count', 'sum', 'avg', 'min', 'max']).default('none'),
});
const scalar = z.union([z.string().max(2000), z.number(), z.boolean()]);
const filter = z.object({
  field: z.string(),
  operator: z.enum(['equals', 'not_equals', 'contains', 'gt', 'lt', 'gte', 'lte', 'in', 'between']),
  value: z.union([scalar, z.array(scalar).max(100)]),
  value2: scalar.optional(),
});
const spec = z.object({
  dataSource: z.string().optional(),
  columns: z.array(column).max(40).optional(),
  filters: z.array(filter).max(40).optional(),
  sort: z.object({ field: z.string(), direction: z.enum(['asc', 'desc']) }).nullish(),
});

function sources(schema: string) {
  return {
    issues: {
      permission: 'issues',
      table: `${schema}.issues t LEFT JOIN ${schema}.users u ON t.assigned_to=u.id LEFT JOIN ${schema}.applications a ON a.id=t.application_id`,
      fields: {
        id: 't.issue_number',
        title: 't.title',
        priority: 't.priority',
        status: 't.status',
        assignee_name: 'u.name',
        application_name: 'a.name',
        created_at: 't.created_at',
        resolved_at: 't.resolved_at',
        resolution_time: '(EXTRACT(EPOCH FROM (t.resolved_at-t.created_at))/3600)::float8',
      },
      date: 't.created_at',
      groups: ['status', 'priority'],
    },
    changes: {
      permission: 'changes',
      table: `${schema}.change_requests t LEFT JOIN ${schema}.users u ON t.requester_id=u.id LEFT JOIN ${schema}.applications a ON t.application_id=a.id`,
      fields: {
        id: 't.change_number',
        title: 't.title',
        risk_level: 't.risk_level',
        status: 't.status',
        requester_name: 'u.name',
        application_name: 'a.name',
        scheduled_start: 't.planned_start',
        scheduled_end: 't.planned_end',
        success: "(t.outcome IN ('success','successful'))",
        success_rate: "CASE WHEN t.outcome IS NOT NULL THEN CASE WHEN t.outcome IN ('success','successful') THEN 100.0 ELSE 0.0 END END",
        failure_rate: "CASE WHEN t.outcome IS NOT NULL THEN CASE WHEN t.outcome IN ('failed','rolled_back') THEN 100.0 ELSE 0.0 END END",
        outcome: 't.outcome',
      },
      date: 't.created_at',
      groups: ['risk_level'],
    },
    applications: {
      permission: 'applications',
      table: `${schema}.applications t LEFT JOIN ${schema}.users u ON t.owner_user_id=u.id LEFT JOIN ${schema}.groups g ON t.support_group_id=g.id`,
      fields: {
        id: 't.app_id',
        name: 't.name',
        status: 't.status',
        criticality: 't.criticality',
        tier: 't.tier',
        environment: `(SELECT string_agg(DISTINCT e.type, ', ') FROM ${schema}.environments e WHERE e.application_id=t.id)`,
        health_score: `(SELECT h.overall_score FROM ${schema}.app_health_scores h WHERE h.application_id=t.id ORDER BY calculated_at DESC LIMIT 1)`,
        owner_name: 'u.name',
        support_group_name: 'g.name',
      },
      date: 't.created_at',
      groups: ['tier', 'status'],
    },
    requests: {
      permission: 'requests',
      table: `${schema}.service_requests t LEFT JOIN ${schema}.users u ON t.requester_id=u.id LEFT JOIN ${schema}.catalog_items i ON t.catalog_item_id=i.id`,
      fields: {
        id: 't.request_number',
        catalog_item_name: 'i.name',
        status: 't.status',
        requester_name: 'u.name',
        created_at: 't.created_at',
        completed_at: 't.completed_at',
        completion_rate: "CASE WHEN t.status = 'completed' THEN 100.0 ELSE 0.0 END",
        fulfillment_time: '(EXTRACT(EPOCH FROM (t.completed_at-t.created_at))/3600)::float8',
      },
      date: 't.created_at',
      groups: ['catalog_item_name'],
    },
    sla: {
      permission: 'issues',
      table: `${schema}.issues t`,
      fields: { id: 't.id', priority: 't.priority', breached: 't.sla_breached', breaches: 'CASE WHEN t.sla_breached THEN 1 ELSE 0 END', compliance: 'CASE WHEN t.sla_breached THEN 0.0 ELSE 100.0 END' },
      date: 't.created_at',
      groups: ['priority'],
    },
    health: {
      permission: 'applications',
      table: `${schema}.app_health_scores t JOIN ${schema}.applications a ON a.id=t.application_id`,
      fields: {
        id: 't.id',
        application: 'a.name',
        tier: 'a.tier',
        trend: 't.trend',
        score: 't.overall_score',
        date: 't.calculated_at::date',
      },
      date: 't.calculated_at',
      groups: ['date', 'tier', 'trend'],
    },
    oncall: {
      permission: 'oncall',
      table: `${schema}.oncall_shifts t JOIN ${schema}.oncall_schedules s ON s.id=t.schedule_id LEFT JOIN ${schema}.users u ON u.id=t.user_id`,
      fields: {
        id: 't.id',
        schedule: 's.name',
        responder: 'u.name',
        start: 't.start_time',
        end: 't.end_time',
        coverage_hours: '(EXTRACT(EPOCH FROM (t.end_time-t.start_time))/3600)::float8',
      },
      date: 't.start_time',
      groups: [],
    },
    cloud_costs: {
      permission: 'cloud',
      table: `${schema}.cloud_cost_reports t JOIN ${schema}.cloud_accounts a ON a.id=t.cloud_account_id`,
      fields: {
        id: 't.id',
        account: 'a.name',
        provider: 'a.provider',
        currency: 't.currency',
        period: 't.period_start',
        total_cost: 't.total_cost',
        by_service: 't.cost_by_service',
        period_type: 't.period_type',
      },
      date: 't.period_start',
      groups: [],
    },
  };
}
type Source = {
  permission: string;
  table: string;
  fields: Record<string, string>;
  date: string;
  groups: string[];
};
const aggregateMetrics: Record<string, z.infer<typeof column>[]> = {
  issues: [{ field: 'resolution_time', label: 'Mean resolution hours', aggregation: 'avg' }],
  changes: [
    { field: 'success_rate', label: 'Success rate (%)', aggregation: 'avg' },
    { field: 'failure_rate', label: 'Failure rate (%)', aggregation: 'avg' },
  ],
  requests: [
    { field: 'completion_rate', label: 'Completion rate (%)', aggregation: 'avg' },
    { field: 'fulfillment_time', label: 'Mean fulfillment hours', aggregation: 'avg' },
  ],
  sla: [
    { field: 'breaches', label: 'Breaches', aggregation: 'sum' },
    { field: 'compliance', label: 'Compliance (%)', aggregation: 'avg' },
  ],
  applications: [{ field: 'health_score', label: 'Mean health score', aggregation: 'avg' }],
  health: [{ field: 'score', label: 'Mean health score', aggregation: 'avg' }],
};
export type ReportRows = { columns: string[]; rows: Record<string, unknown>[]; truncated: boolean };

export async function queryReport(
  schema: string,
  userId: string,
  reportType: string,
  config: unknown,
  overrides: Record<string, unknown>,
  range: { start?: Date; end?: Date },
  limit: number,
): Promise<ReportRows> {
  const parsed = spec.safeParse(config ?? {});
  if (!parsed.success) throw new BadRequestError('Invalid report configuration');
  const query = parsed.data;
  const registry = sources(schema);
  const key = query.dataSource || reportType;
  if (!Object.hasOwn(registry, key)) throw new BadRequestError('Unsupported report data source');
  const source: Source = registry[key as keyof typeof registry];
  const allowed = await pool.query(
    `SELECT 1 FROM ${schema}.user_roles ur JOIN ${schema}.users u ON u.id=ur.user_id
    JOIN ${schema}.roles r ON r.id=ur.role_id LEFT JOIN ${schema}.role_permissions rp ON rp.role_id=r.id
    LEFT JOIN ${schema}.permissions p ON p.id=rp.permission_id
    WHERE ur.user_id=$1 AND u.status='active' AND (r.name='admin' OR (p.resource=$2 AND p.action='read')) LIMIT 1`,
    [userId, source.permission],
  );
  if (!allowed.rowCount) throw new ForbiddenError('You do not have access to this report data source');
  const field = (name: string) => {
    if (!Object.hasOwn(source.fields, name)) throw new BadRequestError(`Unknown report field: ${name}`);
    return source.fields[name];
  };
  const columns = query.columns?.length
    ? query.columns
    : source.groups.length
      ? [
          ...source.groups.map((name) => ({ field: name, label: name, aggregation: 'none' as const })),
          { field: 'id', label: 'Count', aggregation: 'count' as const },
          ...(aggregateMetrics[key] || []),
        ]
      : Object.keys(source.fields).map((name) => ({
          field: name,
          label: name,
          aggregation: 'none' as const,
        }));
  const labels = columns.map((c) => c.label || c.field);
  if (new Set(labels).size !== columns.length)
    throw new BadRequestError('Report column labels must be unique');
  const hasAggregate = columns.some((c) => c.aggregation !== 'none');
  const groupIndexes: number[] = [];
  const selections = columns.map((c, i) => {
    const expr = field(c.field);
    if (c.aggregation === 'none') {
      groupIndexes.push(i + 1);
      return expr + ' AS c' + i;
    }
    if (
      ['sum', 'avg'].includes(c.aggregation) &&
      ![
        'success_rate', 'failure_rate', 'completion_rate', 'compliance', 'breaches',
        'resolution_time',
        'total_cost',
        'coverage_hours',
        'fulfillment_time',
        'health_score',
        'score',
      ].includes(c.field)
    )
      throw new BadRequestError('Sum and average require numeric report fields');
    return `${c.aggregation}(${expr}) AS c${i}`;
  });
  const args: unknown[] = [];
  const param = (v: unknown) => {
    args.push(v);
    return '$' + args.length;
  };
  const where: string[] = [];
  if (range.start) where.push(`${source.date} >= ${param(range.start)}`);
  if (range.end) where.push(`${source.date} <= ${param(range.end)}`);
  const ops = { equals: '=', not_equals: '<>', gt: '>', lt: '<', gte: '>=', lte: '<=' };
  const filters = [...(query.filters || [])];
  for (const [k, v] of Object.entries(overrides)) {
    if (v == null || v === '') continue;
    const extra = filter.safeParse({ field: k, operator: 'equals', value: v });
    if (!extra.success) throw new BadRequestError('Invalid report filter');
    filters.push(extra.data);
  }
  for (const f of filters) {
    const expr = field(f.field);
    if (f.operator === 'contains')
      where.push(`strpos(lower((${expr})::text), lower(${param(f.value)}::text)) > 0`);
    else if (f.operator === 'in')
      where.push(
        `(${expr})::text = ANY(${param(
          Array.isArray(f.value)
            ? f.value.map(String)
            : String(f.value)
                .split(',')
                .map((v) => v.trim()),
        )}::text[])`,
      );
    else if (f.operator === 'between') {
      if (f.value2 == null) throw new BadRequestError('Between requires two values');
      where.push(`${expr} BETWEEN ${param(f.value)} AND ${param(f.value2)}`);
    } else where.push(`${expr} ${ops[f.operator]} ${param(f.value)}`);
  }
  let order = '1 ASC';
  if (query.sort) {
    const index = columns.findIndex((c) => c.field === query.sort!.field);
    if (index === -1 && hasAggregate) throw new BadRequestError('Sort grouped results by a selected column');
    order = `${index !== -1 ? index + 1 : field(query.sort.field)} ${query.sort.direction.toUpperCase()}`;
  }
  const sql = `SELECT ${selections.join(', ')} FROM ${source.table}
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ${hasAggregate && groupIndexes.length ? 'GROUP BY ' + groupIndexes.join(',') : ''}
    ORDER BY ${order} LIMIT ${param(limit + 1)}`;
  const result = await pool.query(sql, args);
  return {
    columns: labels,
    rows: result.rows
      .slice(0, limit)
      .map((row) => Object.fromEntries(labels.map((label, i) => [label, row['c' + i]]))),
    truncated: result.rows.length > limit,
  };
}
