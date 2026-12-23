/**
 * Who may see which ticket. Every path that returns issue or request data asks here:
 * issue and request routes, attachments, search, live updates, notifications and email replies.
 *
 * An account whose only role is `requester` reaches the tickets it reported, requested or
 * was requested for. Everything else behaves as if the record did not exist (404).
 * Accounts with any other role keep the access their permissions give them.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import { pool } from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { NotFoundError } from '../utils/errors.js';
import { tenantService } from './tenant.js';

export type TicketKind = 'issue' | 'request';

export interface TicketUser {
  userId: string;
  tenantSlug: string;
  roles?: string[];
}

const TICKETS = {
  issue: { table: 'issues', number: 'issue_number', label: 'Issue' },
  request: { table: 'service_requests', number: 'request_number', label: 'Service request' },
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True when `requester` is the only role the account has. */
export function isPortalUser(user: { roles?: string[] }): boolean {
  const roles = user.roles ?? [];
  return roles.length > 0 && roles.every((role) => role === 'requester');
}

/** SQL condition for "this row belongs to the user in `param`". */
export function ownedTicketSql(kind: TicketKind, alias: string, param: string): string {
  return kind === 'issue'
    ? `${alias}.reporter_id = ${param}`
    : `(${alias}.requester_id = ${param} OR ${alias}.requested_for_id = ${param})`;
}

/** The record's id when the user owns it. Accepts an id or a ticket number. */
export async function findOwnedTicket(
  tenantSlug: string,
  kind: TicketKind,
  idOrNumber: string,
  userId: string,
): Promise<string | null> {
  const schema = tenantService.getSchemaName(tenantSlug);
  const { table, number } = TICKETS[kind];
  const key = UUID.test(idOrNumber) ? 'id' : number;
  const result = await pool.query<{ id: string }>(
    `SELECT t.id FROM ${schema}.${table} t WHERE t.${key} = $1 AND ${ownedTicketSql(kind, 't', '$2')}`,
    [idOrNumber, userId],
  );
  return result.rows[0]?.id ?? null;
}

export async function assertOwnTicket(user: TicketUser, kind: TicketKind, idOrNumber: string): Promise<string> {
  const id = await findOwnedTicket(user.tenantSlug, kind, idOrNumber, user.userId);
  if (!id) throw new NotFoundError(TICKETS[kind].label, idOrNumber);
  return id;
}

/** No-op for staff; their access is decided by permissions alone. */
export async function assertTicketAccess(user: TicketUser, kind: TicketKind, idOrNumber: string): Promise<void> {
  if (isPortalUser(user)) await assertOwnTicket(user, kind, idOrNumber);
}

/** Whether a portal user is one of the approvers of a request. */
export async function isRequestApprover(tenantSlug: string, requestId: string, userId: string): Promise<boolean> {
  if (!UUID.test(requestId)) return false;
  const schema = tenantService.getSchemaName(tenantSlug);
  const result = await pool.query(
    `SELECT 1 FROM ${schema}.request_approvals ra WHERE ra.request_id = $1 AND (ra.approver_id = $2 OR EXISTS
       (SELECT 1 FROM ${schema}.group_members gm WHERE gm.group_id = ra.approver_group_id AND gm.user_id = $2))`,
    [requestId, userId],
  );
  return result.rows.length > 0;
}

/**
 * Attachments hang off a ticket or off one of its comments. A portal user reaches them only
 * through an own ticket, and never through an internal comment.
 */
export async function assertAttachmentTargetAccess(user: TicketUser, entityType: string, entityId: string): Promise<void> {
  if (!isPortalUser(user)) return;
  if (entityType === 'issue' || entityType === 'request') {
    await assertOwnTicket(user, entityType, entityId);
    return;
  }
  if (entityType !== 'comment') return;
  if (UUID.test(entityId)) {
    const schema = tenantService.getSchemaName(user.tenantSlug);
    const result = await pool.query(
      `SELECT 1 FROM ${schema}.issue_comments c JOIN ${schema}.issues t ON t.id = c.issue_id
        WHERE c.id = $1 AND c.is_internal IS NOT TRUE AND ${ownedTicketSql('issue', 't', '$2')}
       UNION ALL
       SELECT 1 FROM ${schema}.request_comments c JOIN ${schema}.service_requests t ON t.id = c.request_id
        WHERE c.id = $1 AND c.is_internal IS NOT TRUE AND ${ownedTicketSql('request', 't', '$2')}`,
      [entityId, user.userId],
    );
    if (result.rows.length) return;
  }
  throw new NotFoundError('Comment', entityId);
}

/**
 * preHandler for a ticket plugin: every route with `:id` answers 404 to a portal user for a
 * record that is not theirs, before any permission check could reveal that it exists.
 */
export function ownTicketGuard(
  kind: TicketKind,
  allow?: (request: FastifyRequest, id: string) => Promise<boolean>,
) {
  return async function guardOwnTicket(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { id } = (request.params ?? {}) as { id?: string };
    if (!id) return;
    await authenticate(request, reply);
    if (!isPortalUser(request.user)) return;
    if (allow && (await allow(request, id))) return;
    await assertOwnTicket(request.user, kind, id);
  };
}
