import { pool } from '../config/database.js';
import { tenantService } from './tenant.js';
import { ownedTicketSql, type TicketKind } from './ticket-access.js';

export type PortalState = 'open' | 'closed';

const CLOSED: Record<TicketKind, string> = {
  issue: "('resolved','closed','cancelled')",
  request: "('completed','cancelled','rejected')",
};

/** Newest of the record itself and the files on it. */
function activity(schema: string, kind: TicketKind) {
  return `GREATEST(t.updated_at, (SELECT max(a.uploaded_at) FROM ${schema}.attachments a
    WHERE a.entity_type = '${kind}' AND a.entity_id = t.id AND a.is_deleted = false))`;
}

/** The caller's own issues and requests as one list, newest activity first. */
export async function listPortalItems(
  tenantSlug: string,
  userId: string,
  kinds: TicketKind[],
  options: { state: PortalState; search?: string; page: number; perPage: number },
) {
  if (!kinds.length) return { items: [], total: 0 };
  const schema = tenantService.getSchemaName(tenantSlug);
  const not = options.state === 'open' ? 'NOT ' : '';
  const sources: Record<TicketKind, string> = {
    issue: `SELECT 'issue' AS type, t.id, t.issue_number AS number, t.title, t.status, t.created_at,
              ${activity(schema, 'issue')} AS updated_at
            FROM ${schema}.issues t
            WHERE ${ownedTicketSql('issue', 't', '$1')} AND t.status ${not}IN ${CLOSED.issue}`,
    request: `SELECT 'request' AS type, t.id, t.request_number AS number,
              COALESCE(ci.name, 'Service request') AS title, t.status, t.created_at,
              ${activity(schema, 'request')} AS updated_at
            FROM ${schema}.service_requests t LEFT JOIN ${schema}.catalog_items ci ON ci.id = t.catalog_item_id
            WHERE ${ownedTicketSql('request', 't', '$1')} AND t.status ${not}IN ${CLOSED.request}`,
  };
  // The count and the page come from one statement, so they cannot disagree.
  const result = await pool.query(
    `WITH mine AS (${kinds.map((kind) => sources[kind]).join(' UNION ALL ')}),
     found AS (SELECT * FROM mine
       WHERE $2 = '' OR strpos(lower(title), lower($2)) > 0 OR strpos(lower(number), lower($2)) > 0),
     page AS (SELECT * FROM found ORDER BY updated_at DESC, id LIMIT $3 OFFSET $4)
     SELECT (SELECT count(*) FROM found)::int AS total,
       COALESCE((SELECT json_agg(page ORDER BY updated_at DESC, id) FROM page), '[]'::json) AS items`,
    [userId, options.search?.trim() ?? '', options.perPage, (options.page - 1) * options.perPage],
  );
  return { items: result.rows[0].items as unknown[], total: result.rows[0].total as number };
}
