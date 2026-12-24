import { invalidateOperationalData } from './operations-cache.js';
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
import {
  activateNextStep, buildPlan, closeSteps, createTasks, eligibleApprover, resolveLaterSteps, savePlan,
  type ApprovalTarget, type RequestPlan,
} from './request-plan.js';

type RequestStatus = 'submitted' | 'pending_approval' | 'approved' | 'rejected' | 'in_progress' | 'completed' | 'cancelled';

// A row that names a person belongs to that person, even when it came from a
// group ("all" creates one row per member). Once decided, the group may read it.
function assignedApproval(schema: string, actor: '$1' | '$2' | '$3') {
  return `(ra.approver_id = ${actor} OR ((ra.approver_id IS NULL OR ra.status <> 'pending') AND EXISTS (SELECT 1
    FROM ${schema}.group_members gm WHERE gm.group_id = ra.approver_group_id AND gm.user_id = ${actor})))`;
}

async function lockPendingApproval(client: PoolClient, schema: string, requestId: string, approvalId: string, actor: string) {
  const parent = await client.query(`SELECT id,status,plan FROM ${schema}.service_requests WHERE id=$1 FOR UPDATE`, [requestId]);
  if (!parent.rows.length) throw new NotFoundError('Service request', requestId);
  const find = () => client.query(`SELECT ra.status, ra.step_number, ${assignedApproval(schema, '$3')} AS assigned
    FROM ${schema}.request_approvals ra WHERE ra.id=$1 AND ra.request_id=$2 FOR UPDATE OF ra`, [approvalId, requestId, actor]);
  const forbidden = () => new ForbiddenError('This approval is assigned to a different approver.');
  if (parent.rows[0].status !== 'pending_approval') {
    // Someone who is not the approver gets 403 whatever state the request is in.
    const other = await find();
    if (other?.rows[0]?.assigned === false) throw forbidden();
    throw new BadRequestError('Request is not pending approval');
  }
  const approval = (await find()).rows[0];
  if (!approval) throw new NotFoundError('Approval', approvalId);
  if (!approval.assigned) throw forbidden();
  if (approval.status !== 'pending') throw new BadRequestError('Approval has already been processed');
  return { stepNumber: approval.step_number as number, plan: (parent.rows[0].plan ?? null) as RequestPlan | null };
}

const approvalEvents = (requestId: string, targets: ApprovalTarget[]) => targets.map((target) => ({
  ticketType: 'request' as const, ticketId: requestId, event: 'approval_pending' as const, ...target,
}));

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
  plan?: RequestPlan | null;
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
      { ttl: 300 } // 5 minutes - individual request details accessed frequently
    );
  }

  async create(tenantSlug: string, params: CreateRequestParams, requesterId: string): Promise<ServiceRequest> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      // Get catalog item
      const itemResult = await client.query(
        `SELECT i.*,
                (SELECT json_agg(s ORDER BY s.step_number) FROM ${schema}.catalog_item_approval_steps s
                  WHERE s.item_id = i.id) AS approval_steps,
                (SELECT json_agg(t ORDER BY t.sort_order) FROM ${schema}.catalog_item_tasks t
                  WHERE t.item_id = i.id) AS task_plan
           FROM ${schema}.catalog_items i WHERE i.id = $1 AND i.is_active = true`,
        [params.catalogItemId]
      );

      if (itemResult.rows.length === 0) {
        throw new NotFoundError('Catalog item', params.catalogItemId);
      }

      const catalogItem = itemResult.rows[0];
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

      // Copy the plan onto the request and determine the initial status
      const plan = buildPlan(catalogItem, params.formData);
      if (plan?.steps.some((s) => s.approverType === 'manager')) {
        const manager = await client.query(`SELECT manager_id FROM ${schema}.users WHERE id = $1`, [requesterId]);
        const managerId = manager.rows[0]?.manager_id;
        for (const step of plan.steps) {
          if (step.approverType === 'manager') step.approverUserId = managerId === requesterId ? null : managerId ?? null;
        }
      }
      let status: RequestStatus = 'submitted';
      if (catalogItem.approval_required) {
        status = plan?.steps.some((s) => s.state === 'upcoming') ? 'pending_approval' : 'approved';
      }
      if (plan) await resolveLaterSteps(client, schema, tenantSlug, plan);

      const result = await client.query(
        `INSERT INTO ${schema}.service_requests
         (request_number, catalog_item_id, requester_id, requested_for_id, status, priority,
          form_data, notes, cost_center, total_cost, fulfillment_group_id, due_date, plan)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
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
          plan ? JSON.stringify(plan) : null,
        ]
      );

      const request = result.rows[0];

      // Ask the first step's approvers, or create the tasks when nothing has to be approved.
      let targets: ApprovalTarget[] = [];
      if (plan) {
        const next = await activateNextStep(client, schema, tenantSlug, request.id, plan);
        targets = next.targets;
        if (next.done) await createTasks(client, schema, request.id, plan);
        else await savePlan(client, schema, request.id, plan);
      }

      // Record initial status
      await client.query(
        `INSERT INTO ${schema}.request_status_history (request_id, to_status, changed_by)
         VALUES ($1, $2, $3)`,
        [request.id, status, requesterId]
      );
      for (const step of plan?.steps.filter((s) => s.state === 'skipped') ?? []) {
        await client.query(
          `INSERT INTO ${schema}.request_status_history (request_id, from_status, to_status, changed_by, reason)
           VALUES ($1, $2, $2, $3, $4)`,
          [request.id, status, requesterId, `Skipped approval step "${step.name}". ${step.skipReason}`]
        );
      }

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
        ...approvalEvents(request.id, targets),
      ]);

      await invalidateOperationalData(tenantSlug, 'requests');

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
    // Conditions were evaluated on these answers; changing them would dodge an approval.
    if (params.formData !== undefined && existing.plan?.steps.some((s) => s.condition?.source === 'field')) {
      throw new BadRequestError('These answers decide the approval steps. Cancel this request and submit a new one.');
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

    await invalidateOperationalData(tenantSlug, 'requests');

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
    await invalidateOperationalData(tenantSlug, 'requests');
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
    let targets: ApprovalTarget[] = [];
    try {
      await client.query('BEGIN');
      const { stepNumber, plan } = await lockPendingApproval(client, schema, requestId, approvalId, actor);
      await client.query(`UPDATE ${schema}.request_approvals SET status=$1, decision=$1, comments=$2,
        decided_at=now(), approver_id=$4, updated_at=now() WHERE id=$3`, [decision, comments, approvalId, actor]);
      const step = plan?.steps.find((s) => s.stepNumber === stepNumber);
      const cancelPending = () => client.query(
        `UPDATE ${schema}.request_approvals SET status='cancelled', updated_at=now() WHERE request_id=$1 AND status='pending'`, [requestId]);
      let next: RequestStatus = decision;
      if (decision === 'approved') {
        // "Any one" closes the rest of the step; "all" (and requests without a plan) wait.
        if (step?.mode === 'any') await cancelPending();
        const pending = await client.query(`SELECT COUNT(*) AS count FROM ${schema}.request_approvals WHERE request_id=$1 AND status='pending'`, [requestId]);
        if (Number(pending.rows[0].count) > 0) next = 'pending_approval';
        else if (plan && step) {
          step.state = 'approved';
          step.completedAt = new Date().toISOString();
          const following = await activateNextStep(client, schema, tenantSlug, requestId, plan);
          targets = following.targets;
          if (following.done) await createTasks(client, schema, requestId, plan);
          else {
            next = 'pending_approval';
            await client.query(`INSERT INTO ${schema}.request_status_history(request_id,from_status,to_status,changed_by,reason)
              VALUES ($1,'pending_approval','pending_approval',$2,$3)`, [requestId, actor, `Approval step "${step.name}" approved`]);
          }
          await savePlan(client, schema, requestId, plan);
        }
      } else {
        await cancelPending();
        if (plan) {
          if (step) step.state = 'rejected';
          closeSteps(plan);
          await savePlan(client, schema, requestId, plan);
        }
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
    emitTicketEvents(tenantSlug, actor, [
      statusChange('request', requestId, 'pending_approval', decidedStatus), ...approvalEvents(requestId, targets),
    ]);
    await invalidateOperationalData(tenantSlug, 'requests');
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
    await invalidateOperationalData(tenant, 'requests');
    return this.findById(tenant, id) as Promise<ServiceRequest>;
  }

  async transitionInTransaction(
    client: Pick<PoolClient, 'query'>, tenant: string, id: string, next: 'in_progress' | 'completed' | 'cancelled',
    actor: string, reason?: string,
  ): Promise<{ id: string; from: RequestStatus }> {
    const schema = tenantService.getSchemaName(tenant);
    const key = id.startsWith('REQ-') ? 'request_number' : 'id';
    const { rows: [record] } = await client.query<{ id: string; status: RequestStatus; plan?: RequestPlan | null }>(
      `SELECT id, status, plan FROM ${schema}.service_requests WHERE ${key} = $1 FOR UPDATE`, [id],
    );
    if (!record) throw new NotFoundError('Service request', id);
    if (!VALID_STATUS_TRANSITIONS[record.status]?.includes(next)) {
      throw new BadRequestError(`Cannot move a request from ${record.status} to ${next}.`);
    }

    const fields = ['status = $1', 'updated_at = NOW()'];
    const values: unknown[] = [next, record.id];
    if (next === 'completed') {
      const open = await client.query(
        `SELECT 1 FROM ${schema}.request_tasks WHERE request_id = $1 AND required AND status <> 'completed' LIMIT 1`,
        [record.id],
      );
      if (open.rows.length) {
        throw new BadRequestError('This request completes when its required tasks are completed.');
      }
      await client.query(
        `UPDATE ${schema}.request_tasks SET status = 'cancelled', updated_at = NOW()
          WHERE request_id = $1 AND status IN ('waiting', 'open', 'in_progress')`,
        [record.id],
      );
      fields.push('completed_at = NOW()', 'completed_by = $3');
      values.push(actor);
    } else if (next === 'cancelled') {
      fields.push('cancelled_at = NOW()', 'cancelled_by = $3', 'cancellation_reason = $4');
      values.push(actor, reason);
      await client.query(
        `UPDATE ${schema}.request_approvals SET status = 'cancelled' WHERE request_id = $1 AND status = 'pending'`,
        [record.id],
      );
      await client.query(
        `UPDATE ${schema}.request_tasks SET status = 'cancelled', updated_at = NOW()
          WHERE request_id = $1 AND status IN ('waiting', 'open', 'in_progress')`,
        [record.id],
      );
      if (record.plan) {
        closeSteps(record.plan);
        await savePlan(client, schema, record.id, record.plan);
      }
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
              du.name as delegated_to_name,
              (SELECT step->>'name' FROM ${schema}.service_requests sr, jsonb_array_elements(sr.plan->'steps') step
                WHERE sr.id = ra.request_id AND (step->>'stepNumber')::int = ra.step_number) as step_name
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
        delegated_at=now(),comments=$2,approver_id=$4,updated_at=now() WHERE id=$3 RETURNING *`, [target, comments, approvalId, actor]);
      // A delegate who already has to approve this step decides it once.
      await client.query(`INSERT INTO ${schema}.request_approvals(request_id,approver_id,step_number,due_date,status)
        SELECT a.request_id,$1::uuid,a.step_number,a.due_date,'pending' FROM ${schema}.request_approvals a WHERE a.id=$2
          AND NOT EXISTS (SELECT 1 FROM ${schema}.request_approvals p WHERE p.request_id=a.request_id
            AND p.step_number=a.step_number AND p.status='pending' AND p.approver_id=$1::uuid)`, [target, approvalId]);
      await client.query(`INSERT INTO ${schema}.request_status_history(request_id,from_status,to_status,changed_by,reason,notes)
        VALUES($1,'pending_approval','pending_approval',$2,$3,$4)`, [requestId, actor, 'Approval delegated to ' + recipient.name, comments || null]);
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
