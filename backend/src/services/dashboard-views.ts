import { z } from 'zod';
import { pool } from '../config/database.js';
import { tenantService } from './tenant.js';
import { NotFoundError } from '../utils/errors.js';

const widget = z.enum(['volume', 'priorities', 'activity', 'changes']);
const sources = z.object({
  volume: z.enum(['issues', 'changes']).optional(),
  activity: z.enum(['all', 'issue', 'request', 'change']).optional(),
}).strict();
export const dashboardViewInput = z.object({
  name: z.string().trim().min(1).max(120),
  widgets: z.array(widget).min(1).max(4).refine(items => new Set(items).size === items.length, 'Choose each widget once.'),
  days: z.union([z.literal(7), z.literal(14), z.literal(30)]),
  shared: z.boolean().default(false),
  sources: sources.optional(),
}).strict();
export const dashboardViewUpdate = dashboardViewInput.omit({ shared: true }).partial().extend({ shared: z.boolean().optional() })
  .refine(input => Object.keys(input).length > 0, 'Choose at least one field to update.');

type Input = z.infer<typeof dashboardViewInput>;
const projection = `id, name, widgets, days, shared, owner_id = $1 AS owned,
  json_build_object('volume', volume_source, 'activity', activity_source) AS sources`;
function table(tenant: string) { return tenantService.getSchemaName(tenant) + '.dashboard_views'; }

export const dashboardViews = {
  async list(tenant: string, actor: string) {
    const result = await pool.query(`SELECT ${projection} FROM ${table(tenant)}
      WHERE owner_id=$1 OR shared ORDER BY owned DESC, lower(name), id`, [actor]);
    return result.rows;
  },
  async get(tenant: string, actor: string, id: string) {
    const result = await pool.query(`SELECT ${projection} FROM ${table(tenant)} WHERE id=$2 AND (owner_id=$1 OR shared)`, [actor, id]);
    if (!result.rows.length) throw new NotFoundError('Dashboard view', id);
    return result.rows[0];
  },
  async create(tenant: string, actor: string, input: Input) {
    const result = await pool.query(`INSERT INTO ${table(tenant)} (owner_id,name,widgets,days,shared,volume_source,activity_source)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${projection}`,
      [actor, input.name, input.widgets, input.days, input.shared, input.sources?.volume ?? 'issues', input.sources?.activity ?? 'all']);
    return result.rows[0];
  },
  async update(tenant: string, actor: string, id: string, input: Partial<Input>) {
    const result = await pool.query(`UPDATE ${table(tenant)} SET name=COALESCE($3, name), widgets=COALESCE($4, widgets),
      days=COALESCE($5, days), shared=COALESCE($6, shared), volume_source=COALESCE($7, volume_source),
      activity_source=COALESCE($8, activity_source) WHERE id=$2 AND owner_id=$1 RETURNING ${projection}`,
      [actor, id, input.name, input.widgets, input.days, input.shared, input.sources?.volume, input.sources?.activity]);
    if (!result.rows.length) throw new NotFoundError('Dashboard view', id);
    return result.rows[0];
  },
  async remove(tenant: string, actor: string, id: string) {
    const result = await pool.query(`DELETE FROM ${table(tenant)} WHERE id=$2 AND owner_id=$1`, [actor, id]);
    if (!result.rowCount) throw new NotFoundError('Dashboard view', id);
  },
};
