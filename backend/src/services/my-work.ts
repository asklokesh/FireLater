import { pool } from '../config/database.js';
import { tenantService } from './tenant.js';
import { ownedTicketSql } from './ticket-access.js';

export const workTypes = ['issue', 'request', 'change'] as const;
export type WorkType = (typeof workTypes)[number];
export type WorkBucket = WorkType | 'all';

export async function getMyWork(
  tenantSlug: string,
  userId: string,
  allowed: WorkType[],
  bucket: WorkBucket,
  page: number,
  limit: number,
  ownTicketsOnly = false,
) {
  if (!allowed.length) return { items: [], counts: {}, total: 0, page, limit };
  const schema = tenantService.getSchemaName(tenantSlug);
  const sources: Record<WorkType, string> = {
    issue: `SELECT 'issue' AS kind, id, issue_number AS reference, title, priority, status,
                   resolution_due_at AS due_at, updated_at
            FROM ${schema}.issues
            WHERE assigned_to = $1 AND status NOT IN ('resolved','closed')
              ${ownTicketsOnly ? `AND ${ownedTicketSql('issue', 'issues', '$1')}` : ''}`,
    request: `SELECT 'request' AS kind, r.id, r.request_number AS reference,
                    COALESCE(c.name,'Service request') AS title, r.priority, r.status, r.due_date AS due_at, r.updated_at
             FROM ${schema}.service_requests r LEFT JOIN ${schema}.catalog_items c ON c.id = r.catalog_item_id
             WHERE r.assigned_to = $1 AND r.status NOT IN ('completed','fulfilled','cancelled','rejected','closed')
               ${ownTicketsOnly ? `AND ${ownedTicketSql('request', 'r', '$1')}` : ''}`,
    change: `SELECT 'change' AS kind, id, change_number AS reference, title, risk_level AS priority, status,
                    planned_start AS due_at, updated_at
             FROM ${schema}.change_requests
             WHERE implementer_id = $1 AND status NOT IN ('completed','closed','failed','cancelled','rejected','rolled_back')`,
  };
  const { rows } = await pool.query(
    `
    WITH work AS (${allowed.map((type) => sources[type]).join(' UNION ALL ')}),
    selected AS (SELECT * FROM work WHERE $2 = 'all' OR kind = $2),
    ordered AS (
      SELECT * FROM selected
      ORDER BY CASE priority WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END,
               due_at ASC NULLS LAST, updated_at DESC, id
      LIMIT $3 OFFSET $4
    )
    SELECT COALESCE((SELECT json_agg(ordered) FROM ordered), '[]'::json) AS items,
           COALESCE((SELECT json_object_agg(kind, n) FROM (SELECT kind, count(*) AS n FROM work GROUP BY kind) counts),
                    '{}'::json) AS counts,
           (SELECT count(*)::int FROM selected) AS total`,
    [userId, bucket, limit, (page - 1) * limit],
  );
  return { ...rows[0], page, limit };
}
