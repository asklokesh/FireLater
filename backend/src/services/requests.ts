import { invalidateOperationalData } from './operations-cache.js';
import { requestTags } from './cache-dependencies.js';
import { pool } from '../config/database.js';
import { tenantService } from './tenant.js';
import type { PoolClient } from 'pg';
import { NotFoundError, BadRequestError, ForbiddenError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import type { PaginationParams } from '../types/index.js';
import { getOffset } from '../utils/pagination.js';
import { sanitizeMarkdown } from '../utils/contentSanitization.js';
import { cacheService } from '../utils/cache.js';
import { emitTicketEvents, assignmentChange, statusChange } from './ticket-events.js';
import { ownedTicketSql } from './ticket-access.js';

type RequestStatus = 'submitted' | 'pending_approval' | 'approved' | 'rejected' | 'in_progress' | 'completed' | 'cancelled';

function assignedApproval(schema: string, actor: '$1' | '$2' | '$3') {
  return `(ra.approver_id = ${actor} OR EXISTS (SELECT 1 FROM ${schema}.group_members gm
    WHERE gm.group_id = ra.approver_group_id AND gm.user_id = ${actor}))`;
}

function eligibleApprover(schema: string) {
  return `u.status='active' AND EXISTS (SELECT 1 FROM ${schema}.user_roles ur
    JOIN ${schema}.roles r ON r.id=ur.role_id LEFT JOIN ${schema}.role_permissions rp ON rp.role_id=r.id
    LEFT JOIN ${schema}.permissions p ON p.id=rp.permission_id
    WHERE ur.user_id=u.id AND (r.name='admin' OR (p.resource='approvals' AND p.action='approve')))`;
}

async function lockPendingApproval(client: PoolClient, schema: string, requestId: string, approvalId: string, actor: string) {
  const parent = await client.query(`SELECT id,status FROM ${schema}.service_requests WHERE id=$1 FOR UPDATE`, [requestId]);
  if (!parent.rows.length) throw new NotFoundError('Service request', requestId);
  if (parent.rows[0].status !== 'pending_approval') throw new BadRequestError('Request is not pending approval');
  const result = await client.query(`SELECT ra.status, ${assignedApproval(schema, '$3')} AS assigned
    FROM ${schema}.request_approvals ra WHERE ra.id=$1 AND ra.request_id=$2 FOR UPDATE OF ra`, [approvalId, requestId, actor]);
  const approval = result.rows[0];
  if (!approval) throw new NotFoundError('Approval', approvalId);
  if (!approval.assigned) throw new ForbiddenError('This approval is assigned to a different approver.');
  if (approval.status !== 'pending') throw new BadRequestError('Approval has already been processed');
}

interface CreateRequestParams {
  catalogItemId: string;
  requestedForId?: string;
  priority?: string;
  formData: Record<string, unknown>;
  notes?: string;
  costCenter?: string;
}

interface UpdateRequestParams {
  priority?: string;
  formData?: Record<string, unknown>;
  notes?: string;
  costCenter?: string;
}

interface ServiceRequest {
  id: string;
  request_number: string;
  catalog_item_id: string | null;
  bundle_id: string | null;
  requester_id: string;
  requested_for_id: string | null;
  status: RequestStatus;
  priority: string;
  form_data: Record<string, unknown>;
  notes: string | null;
  cost_center: string | null;
  total_cost: number | null;
  fulfillment_group_id: string | null;
  assigned_to: string | null;
  due_date: Date | null;
  completed_at: Date | null;
  completed_by: string | null;
  cancelled_at: Date | null;
  cancelled_by: string | null;
  cancellation_reason: string | null;
  metadata: Record<string, unknown>;
  created_at: Date;
  updated_at: Date;
}

const VALID_STATUS_TRANSITIONS: Record<RequestStatus, RequestStatus[]> = {
  submitted: ['pending_approval', 'approved', 'rejected', 'in_progress', 'cancelled'],
  pending_approval: ['approved', 'rejected', 'cancelled'],
  approved: ['in_progress', 'cancelled'],
  rejected: [],
  in_progress: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
};

export class RequestService {
  async list(tenantSlug: string, params: PaginationParams, filters?: {
    status?: string;
    priority?: string;
    requesterId?: string;
    requestedForId?: string;
    assignedTo?: string;
    catalogItemId?: string;
    search?: string;
    /** Requester or requested-for person. */
    ownerId?: string;
  }): Promise<{ requests: ServiceRequest[]; total: number }> {
    const cacheKey = `${tenantSlug}:requests:list:${JSON.stringify({ params, filters })}`;

    return cacheService.getOrSet(
      cacheKey,
      async () => {
        const schema = tenantService.getSchemaName(tenantSlug);
        const offset = getOffset(params);

        let whereClause = 'WHERE 1=1';
        const values: unknown[] = [];
        let paramIndex = 1;

        if (filters?.status) {
          whereClause += ` AND r.status = $${paramIndex++}`;
          values.push(filters.status);
        }
        if (filters?.priority) {
          whereClause += ` AND r.priority = $${paramIndex++}`;
          values.push(filters.priority);
        }
        if (filters?.ownerId) {
          whereClause += ` AND ${ownedTicketSql('request', 'r', `$${paramIndex++}`)}`;
          values.push(filters.ownerId);
        }
        if (filters?.requesterId) {
          whereClause += ` AND r.requester_id = $${paramIndex++}`;
          values.push(filters.requesterId);
        }
        if (filters?.requestedForId) {
          whereClause += ` AND r.requested_for_id = $${paramIndex++}`;
          values.push(filters.requestedForId);
        }
        if (filters?.assignedTo) {
          whereClause += ` AND r.assigned_to = $${paramIndex++}`;
          values.push(filters.assignedTo);
        }
        if (filters?.catalogItemId) {
          whereClause += ` AND r.catalog_item_id = $${paramIndex++}`;
          values.push(filters.catalogItemId);
        }
        if (filters?.search) {
          whereClause += ` AND (r.request_number ILIKE $${paramIndex} OR r.notes ILIKE $${paramIndex} OR EXISTS (SELECT 1 FROM ${schema}.catalog_items item WHERE item.id = r.catalog_item_id AND item.name ILIKE $${paramIndex}))`;
          values.push(`%${filters.search}%`);
          paramIndex++;
        }

        const countResult = await pool.query(
          `SELECT COUNT(*) FROM ${schema}.service_requests r ${whereClause}`,
          values
        );
        const total = parseInt(countResult.rows[0].count, 10);

        const result = await pool.query(
          `SELECT r.*,
                  req.name as requester_name, req.email as requester_email,
                  rf.name as requested_for_name, rf.email as requested_for_email,
                  a.name as assignee_name, a.email as assignee_email,
                  ci.name as catalog_item_name,
                  fg.name as fulfillment_group_name
           FROM ${schema}.service_requests r
           LEFT JOIN ${schema}.users req ON r.requester_id = req.id
           LEFT JOIN ${schema}.users rf ON r.requested_for_id = rf.id
           LEFT JOIN ${schema}.users a ON r.assigned_to = a.id
           LEFT JOIN ${schema}.catalog_items ci ON r.catalog_item_id = ci.id
           LEFT JOIN ${schema}.groups fg ON r.fulfillment_group_id = fg.id
           ${whereClause}
           ORDER BY r.created_at DESC, r.id DESC
           LIMIT $${paramIndex++} OFFSET $${paramIndex}`,
          [...values, params.perPage, offset]
        );

        return { requests: result.rows, total };
      },
      { ttl: 300 } // 5 minutes - request data changes frequently with lifecycle updates
    );
  }

  async findById(tenantSlug: string, requestId: string): Promise<ServiceRequest | null> {
    const cacheKey = `${tenantSlug}:requests:request:${requestId}`;

    return cacheService.getOrSet(
      cacheKey,
      async () => {
        const schema = tenantService.getSchemaName(tenantSlug);

        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId);
        const whereClause = isUuid ? 'WHERE r.id = $1' : 'WHERE r.request_number = $1';

        const result = await pool.query(
          `SELECT r.*,
                  req.name as requester_name, req.email as requester_email,
                  rf.name as requested_for_name, rf.email as requested_for_email,
                  a.name as assignee_name, a.email as assignee_email,
                  ci.name as catalog_item_name, ci.description AS catalog_item_description, ci.form_schema,
                  fg.name as fulfillment_group_name,
                  cb.name as completed_by_name
           FROM ${schema}.service_requests r
           LEFT JOIN ${schema}.users req ON r.requester_id = req.id
           LEFT JOIN ${schema}.users rf ON r.requested_for_id = rf.id
           LEFT JOIN ${schema}.users a ON r.assigned_to = a.id
           LEFT JOIN ${schema}.catalog_items ci ON r.catalog_item_id = ci.id
           LEFT JOIN ${schema}.groups fg ON r.fulfillment_group_id = fg.id
           LEFT JOIN ${schema}.users cb ON r.completed_by = cb.id
           ${whereClause}`,
          [requestId]
        );

        return result.rows[0] || null;
      },
      { ttl: 300, tags: requestTags } // 5 minutes - individual request details accessed frequently
    );
  }

  async create(tenantSlug: string, params: CreateRequestParams, requesterId: string): Promise<ServiceRequest> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      // Get catalog item
      const itemResult = await client.query(
        `SELECT * FROM ${schema}.catalog_items WHERE id = $1 AND is_active = true`,
        [params.catalogItemId]
      );

      if (itemResult.rows.length === 0) {
        throw new NotFoundError('Catalog item', params.catalogItemId);
      }

      const catalogItem = itemResult.rows[0];
      if (catalogItem.approval_required && !catalogItem.approval_group_id) {
        throw new BadRequestError('This catalog item requires an approval group before it can receive requests.');
      }

      // Generate request_number
      const requestNumberResult = await client.query(
        `SELECT ${schema}.next_id('request') as request_number`
      );
      if (!requestNumberResult.rows[0]) {
        throw new Error('Failed to generate request number - ID sequence not found');
      }
      const requestNumber = requestNumberResult.rows[0].request_number;

      // Calculate due date (default to 5 days if not configured)
      const dueDate = new Date();
      const completionDays = catalogItem.expected_completion_days ?? 5;
      dueDate.setDate(dueDate.getDate() + completionDays);

      // Determine initial status
      let status: RequestStatus = 'submitted';
      if (catalogItem.approval_required) {
        status = 'pending_approval';
      }

      const result = await client.query(
        `INSERT INTO ${schema}.service_requests
         (request_number, catalog_item_id, requester_id, requested_for_id, status, priority,
          form_data, notes, cost_center, total_cost, fulfillment_group_id, due_date)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING *`,
        [
          requestNumber,
          params.catalogItemId,
          requesterId,
          params.requestedForId || requesterId,
          status,
          params.priority || 'medium',
          JSON.stringify(params.formData),
          params.notes || null,
          params.costCenter || catalogItem.cost_center,
          catalogItem.price,
          catalogItem.fulfillment_group_id,
          dueDate,
        ]
      );

      const request = result.rows[0];

      // Create approval records if needed
      if (catalogItem.approval_required && catalogItem.approval_group_id) {
        await client.query(
          `INSERT INTO ${schema}.request_approvals (request_id, step_number, approver_group_id, status)
           VALUES ($1, 1, $2, 'pending')`,
          [request.id, catalogItem.approval_group_id]
        );
      }

      // Record initial status
      await client.query(
        `INSERT INTO ${schema}.request_status_history (request_id, to_status, changed_by)
         VALUES ($1, $2, $3)`,
        [request.id, status, requesterId]
      );

      // Log audit
      await client.query(
        `INSERT INTO ${schema}.audit_logs (user_id, action, entity_type, entity_id, changes)
         VALUES ($1, 'create', 'service_request', $2, $3)`,
        [requesterId, request.id, JSON.stringify({ requestNumber, catalogItemId: params.catalogItemId })]
      );

      await client.query('COMMIT');

      logger.info({ requestId: request.id, requestNumber }, 'Service request created');
      emitTicketEvents(tenantSlug, requesterId, [
        { ticketType: 'request', ticketId: request.id, event: 'created', groupId: catalogItem.fulfillment_group_id },
        catalogItem.approval_required && catalogItem.approval_group_id
          ? { ticketType: 'request', ticketId: request.id, event: 'approval_pending', approverGroupId: catalogItem.approval_group_id }
          : null,
      ]);

      await invalidateOperationalData(tenantSlug, 'requests', [request.id, requestNumber], 'create');

      return this.findById(tenantSlug, request.id) as Promise<ServiceRequest>;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async update(tenantSlug: string, requestId: string, params: UpdateRequestParams, _updatedBy: string): Promise<ServiceRequest> {
    const schema = tenantService.getSchemaName(tenantSlug);

    const existing = await this.findById(tenantSlug, requestId);
    if (!existing) {
      throw new NotFoundError('Service request', requestId);
    }

    if (['completed', 'cancelled', 'rejected'].includes(existing.status)) {
      throw new BadRequestError('Cannot update a completed, cancelled, or rejected request');
    }

    const updates: string[] = [];
    const values: unknown[] = [];
    let paramIndex = 1;

    if (params.priority !== undefined) {
      updates.push(`priority = $${paramIndex++}`);
      values.push(params.priority);
    }
    if (params.formData !== undefined) {
      updates.push(`form_data = $${paramIndex++}`);
      values.push(JSON.stringify(params.formData));
    }
    if (params.notes !== undefined) {
      updates.push(`notes = $${paramIndex++}`);
      values.push(params.notes);
    }
    if (params.costCenter !== undefined) {
      updates.push(`cost_center = $${paramIndex++}`);
      values.push(params.costCenter);
    }

    if (updates.length === 0) {
      return existing;
    }

    updates.push(`updated_at = NOW()`);
    values.push(existing.id);

    const result = await pool.query(
      `UPDATE ${schema}.service_requests SET ${updates.join(', ')} WHERE id = $${paramIndex}
       AND status NOT IN ('completed', 'cancelled', 'rejected')`,
      values
    );

    if (result.rowCount === 0) throw new BadRequestError('The request has closed.');

    logger.info({ requestId: existing.id }, 'Service request updated');

    await invalidateOperationalData(tenantSlug, 'requests', [existing.id]);

    return this.findById(tenantSlug, existing.id) as Promise<ServiceRequest>;
  }

  async assign(tenantSlug: string, requestId: string, assignedTo: string, _assignedBy: string): Promise<ServiceRequest> {
    const schema = tenantService.getSchemaName(tenantSlug);

    const existing = await this.findById(tenantSlug, requestId);
    if (!existing) {
      throw new NotFoundError('Service request', requestId);
    }

    await pool.query(
      `UPDATE ${schema}.service_requests SET assigned_to = $1, updated_at = NOW() WHERE id = $2`,
      [assignedTo, existing.id]
    );

    logger.info({ requestId: existing.id, assignedTo }, 'Service request assigned');
    emitTicketEvents(tenantSlug, _assignedBy, [assignmentChange(
      'request', existing.id, { assignee: existing.assigned_to }, { assignee: assignedTo },
    )]);
    await invalidateOperationalData(tenantSlug, 'requests', [existing.id]);
    return this.findById(tenantSlug, existing.id) as Promise<ServiceRequest>;
  }

  async approve(tenantSlug: string, requestId: string, approvalId: string, comments: string, actor: string): Promise<ServiceRequest> {
    return this.decideApproval(tenantSlug, requestId, approvalId, 'approved', comments, actor);
  }

  async reject(tenantSlug: string, requestId: string, approvalId: string, comments: string, actor: string): Promise<ServiceRequest> {
    return this.decideApproval(tenantSlug, requestId, approvalId, 'rejected', comments, actor);
  }

  private async decideApproval(tenantSlug: string, requestId: string, approvalId: string, decision: 'approved'|'rejected', comments: string, actor: string): Promise<ServiceRequest> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const client = await pool.connect();
    let decidedStatus: RequestStatus = decision;
    try {
      await client.query('BEGIN');
      await lockPendingApproval(client, schema, requestId, approvalId, actor);
      await client.query(`UPDATE ${schema}.request_approvals SET status=$1, decision=$1, comments=$2,
        decided_at=now(), approver_id=$4 WHERE id=$3`, [decision, comments, approvalId, actor]);
      let next: RequestStatus = decision;
      if (decision === 'approved') {
        const pending = await client.query(`SELECT COUNT(*) AS count FROM ${schema}.request_approvals WHERE request_id=$1 AND status='pending'`, [requestId]);
        if (Number(pending.rows[0].count) > 0) next = 'pending_approval';
      } else {
        await client.query(`UPDATE ${schema}.request_approvals SET status='cancelled' WHERE request_id=$1 AND status='pending'`, [requestId]);
      }
      decidedStatus = next;
      await client.query(`UPDATE ${schema}.service_requests SET status=$1,updated_at=now() WHERE id=$2`, [next, requestId]);
      if (next !== 'pending_approval') {
        await client.query(`INSERT INTO ${schema}.request_status_history(request_id,from_status,to_status,changed_by,reason)
          VALUES ($1,'pending_approval',$2,$3,$4)`, [requestId, next, actor, comments || decision]);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
    emitTicketEvents(tenantSlug, actor, [statusChange('request', requestId, 'pending_approval', decidedStatus)]);
    await invalidateOperationalData(tenantSlug, 'requests', [requestId]);
    return this.findById(tenantSlug, requestId) as Promise<ServiceRequest>;
  }

  async startWork(tenantSlug: string, requestId: string, startedBy: string): Promise<ServiceRequest> {
    return this.transitionFulfillment(tenantSlug, requestId, 'in_progress', startedBy);
  }

  async complete(tenantSlug: string, requestId: string, completedBy: string, notes?: string) {
    return this.transitionFulfillment(tenantSlug, requestId, 'completed', completedBy, notes);
  }

  async cancel(tenantSlug: string, requestId: string, reason: string, cancelledBy: string) {
    return this.transitionFulfillment(tenantSlug, requestId, 'cancelled', cancelledBy, reason);
  }

  /**
   * Reopening is the requester's action, outside the fulfillment transitions staff use.
   * Delivered work goes back to in progress; a cancelled request starts over, approval included.
   */
  async reopen(tenantSlug: string, requestId: string, actor: string): Promise<ServiceRequest> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const client = await pool.connect();
    let from: RequestStatus;
    let next: RequestStatus;
    let approverGroup: string | null = null;
    try {
      await client.query('BEGIN');
      const { rows: [record] } = await client.query<{ status: RequestStatus; catalog_item_id: string | null }>(
        `SELECT status, catalog_item_id FROM ${schema}.service_requests WHERE id = $1 FOR UPDATE`, [requestId],
      );
      if (!record) throw new NotFoundError('Service request', requestId);
      from = record.status;
      if (from === 'completed') {
        next = 'in_progress';
      } else if (from === 'cancelled') {
        const { rows: [item] } = await client.query<{ approval_required: boolean; approval_group_id: string | null }>(
          `SELECT approval_required, approval_group_id FROM ${schema}.catalog_items WHERE id = $1 AND is_active = true`,
          [record.catalog_item_id],
        );
        if (!item || (item.approval_required && !item.approval_group_id)) {
          throw new BadRequestError('This service is no longer offered. Submit a new request instead.');
        }
        approverGroup = item.approval_required ? item.approval_group_id : null;
        next = approverGroup ? 'pending_approval' : 'submitted';
      } else {
        throw new BadRequestError('Only a completed or cancelled request can be reopened.');
      }

      await client.query(
        `UPDATE ${schema}.service_requests SET status = $1, completed_at = NULL, completed_by = NULL,
           cancelled_at = NULL, cancelled_by = NULL, cancellation_reason = NULL, updated_at = NOW() WHERE id = $2`,
        [next, requestId],
      );
      if (approverGroup) {
        await client.query(
          `INSERT INTO ${schema}.request_approvals (request_id, step_number, approver_group_id, status)
           VALUES ($1, 1, $2, 'pending')`,
          [requestId, approverGroup],
        );
      }
      await client.query(
        `INSERT INTO ${schema}.request_status_history (request_id, from_status, to_status, changed_by, reason)
         VALUES ($1, $2, $3, $4, 'Reopened')`, [requestId, from, next, actor],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    emitTicketEvents(tenantSlug, actor, [
      statusChange('request', requestId, from, next),
      approverGroup
        ? { ticketType: 'request', ticketId: requestId, event: 'approval_pending', approverGroupId: approverGroup }
        : null,
    ]);
    await invalidateOperationalData(tenantSlug, 'requests', [requestId]);
    return this.findById(tenantSlug, requestId) as Promise<ServiceRequest>;
  }

  private async transitionFulfillment(
    tenant: string, id: string, next: 'in_progress' | 'completed' | 'cancelled', actor: string, reason?: string,
  ): Promise<ServiceRequest> {
    const client = await pool.connect();
    let moved: { id: string; from: RequestStatus };
    try {
      await client.query('BEGIN');
      moved = await this.transitionInTransaction(client, tenant, id, next, actor, reason);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    emitTicketEvents(tenant, actor, [statusChange('request', moved.id, moved.from, next)]);
    await invalidateOperationalData(tenant, 'requests', [moved.id]);
    return this.findById(tenant, id) as Promise<ServiceRequest>;
  }

  async transitionInTransaction(
    client: Pick<PoolClient, 'query'>, tenant: string, id: string, next: 'in_progress' | 'completed' | 'cancelled',
    actor: string, reason?: string,
  ): Promise<{ id: string; from: RequestStatus }> {
    const schema = tenantService.getSchemaName(tenant);
    const key = id.startsWith('REQ-') ? 'request_number' : 'id';
    const { rows: [record] } = await client.query<{ id: string; status: RequestStatus }>(
      `SELECT id, status FROM ${schema}.service_requests WHERE ${key} = $1 FOR UPDATE`, [id],
    );
    if (!record) throw new NotFoundError('Service request', id);
    if (!VALID_STATUS_TRANSITIONS[record.status]?.includes(next)) {
      throw new BadRequestError(`Cannot move a request from ${record.status} to ${next}.`);
    }

    const fields = ['status = $1', 'updated_at = NOW()'];
    const values: unknown[] = [next, record.id];
    if (next === 'completed') {
      fields.push('completed_at = NOW()', 'completed_by = $3');
      values.push(actor);
    } else if (next === 'cancelled') {
      fields.push('cancelled_at = NOW()', 'cancelled_by = $3', 'cancellation_reason = $4');
      values.push(actor, reason);
      await client.query(
        `UPDATE ${schema}.request_approvals SET status = 'cancelled' WHERE request_id = $1 AND status = 'pending'`,
        [record.id],
      );
    }
    await client.query(`UPDATE ${schema}.service_requests SET ${fields.join(', ')} WHERE id = $2`, values);
    await client.query(
      `INSERT INTO ${schema}.request_status_history (request_id, from_status, to_status, changed_by, reason)
       VALUES ($1, $2, $3, $4, $5)`, [record.id, record.status, next, actor, reason ?? null],
    );
    return { id: record.id, from: record.status };
  }

  // Approvals
  async getPendingApprovals(tenantSlug: string, userId: string): Promise<unknown[]> {
    const schema = tenantService.getSchemaName(tenantSlug);

    const result = await pool.query(
      `SELECT ra.*, sr.request_number, sr.priority, sr.notes, sr.created_at AS request_created_at, rf.name AS requested_for_name, ci.name as catalog_item_name,
              req.name as requester_name, req.email as requester_email
       FROM ${schema}.request_approvals ra
       JOIN ${schema}.service_requests sr ON ra.request_id = sr.id
       LEFT JOIN ${schema}.catalog_items ci ON sr.catalog_item_id = ci.id
       LEFT JOIN ${schema}.users req ON sr.requester_id = req.id
       LEFT JOIN ${schema}.users rf ON rf.id=sr.requested_for_id
       WHERE ra.status = 'pending' AND sr.status='pending_approval'
         AND ${assignedApproval(schema, '$1')}
       ORDER BY ra.created_at`,
      [userId]
    );

    return result.rows;
  }

  async getApprovals(tenantSlug: string, requestId: string, actor?: string): Promise<unknown[]> {
    const schema = tenantService.getSchemaName(tenantSlug);

    const request = await this.findById(tenantSlug, requestId);
    if (!request) {
      throw new NotFoundError('Service request', requestId);
    }

    const result = await pool.query(
      `SELECT ra.*, (ra.status='pending' AND $3::text='pending_approval' AND ${assignedApproval(schema, '$2')}) IS TRUE AS can_decide,
              u.name as approver_name, g.name as approver_group_name,
              du.name as delegated_to_name
       FROM ${schema}.request_approvals ra
       LEFT JOIN ${schema}.users u ON ra.approver_id = u.id
       LEFT JOIN ${schema}.groups g ON ra.approver_group_id = g.id
       LEFT JOIN ${schema}.users du ON ra.delegated_to = du.id
       WHERE ra.request_id = $1
       ORDER BY ra.step_number,ra.created_at`,
      [request.id, actor ?? null, request.status]
    );

    return result.rows;
  }

  // Comments
  async getComments(tenantSlug: string, requestId: string, includeInternal = false): Promise<unknown[]> {
    const schema = tenantService.getSchemaName(tenantSlug);

    const request = await this.findById(tenantSlug, requestId);
    if (!request) {
      throw new NotFoundError('Service request', requestId);
    }

    const result = await pool.query(
      `SELECT c.*, u.name as user_name, u.email as user_email, u.avatar_url
       FROM ${schema}.request_comments c
       LEFT JOIN ${schema}.users u ON c.user_id = u.id
       WHERE c.request_id = $1 AND ($2::boolean OR c.is_internal IS NOT TRUE)
       ORDER BY c.created_at`,
      [request.id, includeInternal]
    );

    return result.rows;
  }

  async addComment(tenantSlug: string, requestId: string, content: string, userId: string, isInternal: boolean = false): Promise<unknown> {
    const schema = tenantService.getSchemaName(tenantSlug);

    const request = await this.findById(tenantSlug, requestId);
    if (!request) {
      throw new NotFoundError('Service request', requestId);
    }

    // Sanitize comment content to prevent XSS attacks
    const sanitizedContent = sanitizeMarkdown(content);

    const result = await pool.query(
      `INSERT INTO ${schema}.request_comments (request_id, user_id, content, is_internal)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [request.id, userId, sanitizedContent, isInternal]
    );

    await pool.query(
      `UPDATE ${schema}.service_requests SET updated_at = NOW() WHERE id = $1`,
      [request.id]
    );
    // updated_at is part of the cached request and its lists
    await invalidateOperationalData(tenantSlug, 'requests', [request.id]);

    logger.info({ requestId: request.id }, 'Comment added to request');
    emitTicketEvents(tenantSlug, userId, [
      { ticketType: 'request', ticketId: request.id, event: 'commented', commentId: (result.rows[0] as { id: string }).id },
    ]);
    return result.rows[0];
  }

  async listApprovalDelegates(tenant: string, actor: string, search: string) {
    const schema = tenantService.getSchemaName(tenant);
    const result = await pool.query(`SELECT u.id,u.name,u.email FROM ${schema}.users u
      WHERE u.id<>$1 AND ${eligibleApprover(schema)}
      AND (strpos(lower(u.name),lower($2))>0 OR strpos(lower(u.email),lower($2))>0)
      ORDER BY u.name,u.id LIMIT 50`, [actor, search.trim()]);
    return result.rows;
  }

  async delegateApproval(tenant: string, requestId: string, approvalId: string, target: string, comments: string, actor: string) {
    if (target === actor) throw new BadRequestError('Choose a different approver.');
    const schema = tenantService.getSchemaName(tenant);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await lockPendingApproval(client, schema, requestId, approvalId, actor);
      const users = await client.query(`SELECT u.id,u.name,u.email FROM ${schema}.users u WHERE u.id=$1 AND ${eligibleApprover(schema)}`, [target]);
      const recipient = users.rows[0];
      if (!recipient) throw new NotFoundError('Eligible approver', target);
      const delegated = await client.query(`UPDATE ${schema}.request_approvals SET status='delegated',delegated_to=$1,
        delegated_at=now(),comments=$2,approver_id=$4 WHERE id=$3 RETURNING *`, [target, comments, approvalId, actor]);
      await client.query(`INSERT INTO ${schema}.request_approvals(request_id,approver_id,step_number,due_date,status)
        SELECT request_id,$1,step_number,due_date,'pending' FROM ${schema}.request_approvals WHERE id=$2`, [target, approvalId]);
      await client.query(`INSERT INTO ${schema}.request_status_history(request_id,from_status,to_status,changed_by,reason)
        VALUES($1,'pending_approval','pending_approval',$2,$3)`, [requestId, actor, 'Approval delegated to ' + recipient.name]);
      await client.query('COMMIT');
      emitTicketEvents(tenant, actor, [
        { ticketType: 'request', ticketId: requestId, event: 'approval_pending', approverId: target },
      ]);
      return { ...delegated.rows[0], delegated_to_name: recipient.name, delegated_to_email: recipient.email };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  // History
  async getStatusHistory(tenantSlug: string, requestId: string): Promise<unknown[]> {
    const schema = tenantService.getSchemaName(tenantSlug);

    const request = await this.findById(tenantSlug, requestId);
    if (!request) {
      throw new NotFoundError('Service request', requestId);
    }

    const result = await pool.query(
      `SELECT h.*, u.name as changed_by_name
       FROM ${schema}.request_status_history h
       LEFT JOIN ${schema}.users u ON h.changed_by = u.id
       WHERE h.request_id = $1
       ORDER BY h.created_at`,
      [request.id]
    );

    return result.rows;
  }
}

export const requestService = new RequestService();
