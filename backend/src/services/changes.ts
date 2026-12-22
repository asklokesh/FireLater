import type { PoolClient } from 'pg';
import { invalidateOperationalData } from './operations-cache.js';
import { pool } from '../config/database.js';
import { tenantService } from './tenant.js';
import { NotFoundError, BadRequestError, ConflictError } from '../utils/errors.js';
import { getOffset } from '../utils/pagination.js';
import type { PaginationParams } from '../types/index.js';
import { sanitizeMarkdown } from '../utils/contentSanitization.js';
import { cacheService } from '../utils/cache.js';

interface ChangeWindowFilters {
  type?: string;
  status?: string;
}

interface ChangeFilters {
  status?: string;
  type?: string;
  applicationId?: string;
  requesterId?: string;
  implementerId?: string;
  riskLevel?: string;
  search?: string;
  startDate?: string;
  endDate?: string;
  activeOnly?: boolean;
}

// ============================================
// VALID STATUS TRANSITIONS FOR CHANGES
// ============================================

const changeTransitions = {
  submitted: ['draft'],
  approved: ['submitted', 'review'],
  rejected: ['submitted', 'review'],
  scheduled: ['approved'],
  implementing: ['scheduled'],
  completed: ['implementing'],
  failed: ['implementing'],
  rolled_back: ['implementing'],
  cancelled: ['draft', 'submitted', 'review', 'approved', 'scheduled'],
} satisfies Record<string, string[]>;

type ChangeDestination = keyof typeof changeTransitions;

// ============================================
// CHANGE WINDOW SERVICE
// ============================================

class ChangeWindowService {
  async list(
    tenantSlug: string,
    pagination: PaginationParams,
    filters: ChangeWindowFilters = {}
  ): Promise<{ windows: unknown[]; total: number }> {
    const cacheKey = `${tenantSlug}:changes:windows:list:${JSON.stringify({ pagination, filters })}`;

    return cacheService.getOrSet(
      cacheKey,
      async () => {
        const schema = tenantService.getSchemaName(tenantSlug);
        const offset = getOffset(pagination);

        let whereClause = 'WHERE 1=1';
        const params: unknown[] = [];
        let paramIndex = 1;

        if (filters.type) {
          whereClause += ` AND type = $${paramIndex++}`;
          params.push(filters.type);
        }

        if (filters.status) {
          whereClause += ` AND status = $${paramIndex++}`;
          params.push(filters.status);
        }

        const countQuery = `SELECT COUNT(*) FROM ${schema}.change_windows ${whereClause}`;
        const countResult = await pool.query(countQuery, params);
        const total = parseInt(countResult.rows[0].count, 10);

        const query = `
          SELECT * FROM ${schema}.change_windows
          ${whereClause}
          ORDER BY created_at DESC
          LIMIT $${paramIndex++} OFFSET $${paramIndex++}
        `;
        params.push(pagination.perPage, offset);

        const result = await pool.query(query, params);
        return { windows: result.rows, total };
      },
      { ttl: 600 } // 10 minutes - admin-configured data, accessed frequently
    );
  }

  async findById(tenantSlug: string, id: string): Promise<unknown | null> {
    const cacheKey = `${tenantSlug}:changes:windows:window:${id}`;

    return cacheService.getOrSet(
      cacheKey,
      async () => {
        const schema = tenantService.getSchemaName(tenantSlug);
        const result = await pool.query(
          `SELECT * FROM ${schema}.change_windows WHERE id = $1`,
          [id]
        );
        return result.rows[0] || null;
      },
      { ttl: 600 } // 10 minutes
    );
  }

  async create(
    tenantSlug: string,
    data: {
      name: string;
      description?: string;
      type: string;
      recurrence?: string;
      recurrenceRule?: string;
      startTime?: string;
      endTime?: string;
      startDate?: string;
      endDate?: string;
      dayOfWeek?: number[];
      timezone?: string;
      applications?: string[];
      tiers?: string[];
      notifyBeforeMinutes?: number;
    }
  ): Promise<unknown> {
    const schema = tenantService.getSchemaName(tenantSlug);

    const result = await pool.query(
      `INSERT INTO ${schema}.change_windows (
        name, description, type, recurrence, recurrence_rule,
        start_time, end_time, start_date, end_date, day_of_week,
        timezone, applications, tiers, notify_before_minutes
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
      RETURNING *`,
      [
        data.name,
        data.description || null,
        data.type,
        data.recurrence || null,
        data.recurrenceRule || null,
        data.startTime || null,
        data.endTime || null,
        data.startDate || null,
        data.endDate || null,
        data.dayOfWeek || null,
        data.timezone || 'UTC',
        data.applications || null,
        data.tiers || null,
        data.notifyBeforeMinutes || 60,
      ]
    );

    // Invalidate cache
    await cacheService.invalidateTenant(tenantSlug, 'changes');

    return result.rows[0];
  }

  async update(
    tenantSlug: string,
    id: string,
    data: Partial<{
      name: string;
      description: string;
      type: string;
      recurrence: string;
      recurrenceRule: string;
      startTime: string;
      endTime: string;
      startDate: string;
      endDate: string;
      dayOfWeek: number[];
      timezone: string;
      applications: string[];
      tiers: string[];
      status: string;
      notifyBeforeMinutes: number;
    }>
  ): Promise<unknown> {
    const schema = tenantService.getSchemaName(tenantSlug);

    const existing = await this.findById(tenantSlug, id);
    if (!existing) {
      throw new NotFoundError('Change window', id);
    }

    const fields: string[] = [];
    const values: unknown[] = [];
    let paramIndex = 1;

    const fieldMap: Record<string, string> = {
      name: 'name',
      description: 'description',
      type: 'type',
      recurrence: 'recurrence',
      recurrenceRule: 'recurrence_rule',
      startTime: 'start_time',
      endTime: 'end_time',
      startDate: 'start_date',
      endDate: 'end_date',
      dayOfWeek: 'day_of_week',
      timezone: 'timezone',
      applications: 'applications',
      tiers: 'tiers',
      status: 'status',
      notifyBeforeMinutes: 'notify_before_minutes',
    };

    for (const [key, column] of Object.entries(fieldMap)) {
      if (data[key as keyof typeof data] !== undefined) {
        fields.push(`${column} = $${paramIndex++}`);
        values.push(data[key as keyof typeof data]);
      }
    }

    if (fields.length === 0) {
      return existing;
    }

    fields.push(`updated_at = NOW()`);
    values.push(id);

    const result = await pool.query(
      `UPDATE ${schema}.change_windows SET ${fields.join(', ')} WHERE id = $${paramIndex} RETURNING *`,
      values
    );

    // Invalidate cache
    await cacheService.invalidateTenant(tenantSlug, 'changes');

    return result.rows[0];
  }

  async delete(tenantSlug: string, id: string): Promise<void> {
    const schema = tenantService.getSchemaName(tenantSlug);

    const existing = await this.findById(tenantSlug, id);
    if (!existing) {
      throw new NotFoundError('Change window', id);
    }

    await pool.query(`DELETE FROM ${schema}.change_windows WHERE id = $1`, [id]);

    // Invalidate cache
    await cacheService.invalidateTenant(tenantSlug, 'changes');
  }

  async getUpcoming(
    tenantSlug: string,
    days: number = 30
  ): Promise<unknown[]> {
    const cacheKey = `${tenantSlug}:changes:windows:upcoming:${days}`;

    return cacheService.getOrSet(
      cacheKey,
      async () => {
        const schema = tenantService.getSchemaName(tenantSlug);

        const result = await pool.query(
          `SELECT * FROM ${schema}.change_windows
           WHERE status = 'active'
           AND (
             (recurrence = 'one_time' AND start_date >= CURRENT_DATE AND start_date <= CURRENT_DATE + $1 * INTERVAL '1 day')
             OR recurrence != 'one_time'
           )
           ORDER BY start_date, start_time`,
          [days]
        );

        return result.rows;
      },
      { ttl: 300 } // 5 minutes - time-sensitive data
    );
  }
}

// ============================================
// CHANGE TEMPLATE SERVICE
// ============================================

class ChangeTemplateService {
  async list(tenantSlug: string, pagination: PaginationParams): Promise<{ templates: unknown[]; total: number }> {
    const cacheKey = `${tenantSlug}:changes:templates:list:${JSON.stringify(pagination)}`;

    return cacheService.getOrSet(
      cacheKey,
      async () => {
        const schema = tenantService.getSchemaName(tenantSlug);
        const offset = getOffset(pagination);

        const countResult = await pool.query(
          `SELECT COUNT(*) FROM ${schema}.change_templates WHERE is_active = true`
        );
        const total = parseInt(countResult.rows[0].count, 10);

        const result = await pool.query(
          `SELECT * FROM ${schema}.change_templates
           WHERE is_active = true
           ORDER BY name
           LIMIT $1 OFFSET $2`,
          [pagination.perPage, offset]
        );

        return { templates: result.rows, total };
      },
      { ttl: 900 } // 15 minutes - template data rarely changes
    );
  }

  async findById(tenantSlug: string, id: string): Promise<unknown | null> {
    const cacheKey = `${tenantSlug}:changes:templates:template:${id}`;

    return cacheService.getOrSet(
      cacheKey,
      async () => {
        const schema = tenantService.getSchemaName(tenantSlug);
        const result = await pool.query(
          `SELECT * FROM ${schema}.change_templates WHERE id = $1`,
          [id]
        );
        return result.rows[0] || null;
      },
      { ttl: 900 } // 15 minutes
    );
  }

  async create(
    tenantSlug: string,
    data: {
      name: string;
      description?: string;
      type?: string;
      category?: string;
      defaultRiskLevel?: string;
      implementationPlanTemplate?: string;
      rollbackPlanTemplate?: string;
      testPlanTemplate?: string;
      defaultTasks?: unknown[];
      approvalRequired?: boolean;
      approvalGroups?: string[];
    }
  ): Promise<unknown> {
    const schema = tenantService.getSchemaName(tenantSlug);

    const result = await pool.query(
      `INSERT INTO ${schema}.change_templates (
        name, description, type, category, default_risk_level,
        implementation_plan_template, rollback_plan_template, test_plan_template,
        default_tasks, approval_required, approval_groups
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING *`,
      [
        data.name,
        data.description || null,
        data.type || 'standard',
        data.category || null,
        data.defaultRiskLevel || 'low',
        data.implementationPlanTemplate || null,
        data.rollbackPlanTemplate || null,
        data.testPlanTemplate || null,
        JSON.stringify(data.defaultTasks || []),
        data.approvalRequired || false,
        data.approvalGroups || null,
      ]
    );

    // Invalidate cache
    await cacheService.invalidateTenant(tenantSlug, 'changes');

    return result.rows[0];
  }

  async update(
    tenantSlug: string,
    id: string,
    data: Partial<{
      name: string;
      description: string;
      type: string;
      category: string;
      defaultRiskLevel: string;
      implementationPlanTemplate: string;
      rollbackPlanTemplate: string;
      testPlanTemplate: string;
      defaultTasks: unknown[];
      approvalRequired: boolean;
      approvalGroups: string[];
      isActive: boolean;
    }>
  ): Promise<unknown> {
    const schema = tenantService.getSchemaName(tenantSlug);

    const existing = await this.findById(tenantSlug, id);
    if (!existing) {
      throw new NotFoundError('Change template', id);
    }

    const fields: string[] = [];
    const values: unknown[] = [];
    let paramIndex = 1;

    const fieldMap: Record<string, string> = {
      name: 'name',
      description: 'description',
      type: 'type',
      category: 'category',
      defaultRiskLevel: 'default_risk_level',
      implementationPlanTemplate: 'implementation_plan_template',
      rollbackPlanTemplate: 'rollback_plan_template',
      testPlanTemplate: 'test_plan_template',
      approvalRequired: 'approval_required',
      approvalGroups: 'approval_groups',
      isActive: 'is_active',
    };

    for (const [key, column] of Object.entries(fieldMap)) {
      if (data[key as keyof typeof data] !== undefined) {
        fields.push(`${column} = $${paramIndex++}`);
        values.push(data[key as keyof typeof data]);
      }
    }

    if (data.defaultTasks !== undefined) {
      fields.push(`default_tasks = $${paramIndex++}`);
      values.push(JSON.stringify(data.defaultTasks));
    }

    if (fields.length === 0) {
      return existing;
    }

    fields.push(`updated_at = NOW()`);
    values.push(id);

    const result = await pool.query(
      `UPDATE ${schema}.change_templates SET ${fields.join(', ')} WHERE id = $${paramIndex} RETURNING *`,
      values
    );

    // Invalidate cache
    await cacheService.invalidateTenant(tenantSlug, 'changes');

    return result.rows[0];
  }

  async delete(tenantSlug: string, id: string): Promise<void> {
    const schema = tenantService.getSchemaName(tenantSlug);

    const existing = await this.findById(tenantSlug, id);
    if (!existing) {
      throw new NotFoundError('Change template', id);
    }

    // Soft delete
    await pool.query(
      `UPDATE ${schema}.change_templates SET is_active = false, updated_at = NOW() WHERE id = $1`,
      [id]
    );

    // Invalidate cache
    await cacheService.invalidateTenant(tenantSlug, 'changes');
  }
}

// ============================================
// CHANGE REQUEST SERVICE
// ============================================

class ChangeRequestService {
  private async validateAssignment(schema: string, group?: string | null, implementer?: string | null) {
    if (!group && !implementer) return;
    const { rows } = await pool.query<{ valid_group: boolean; valid_user: boolean }>(
      `SELECT
         ($1::uuid IS NULL OR EXISTS (SELECT 1 FROM ${schema}.groups WHERE id = $1)) AS valid_group,
         ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM ${schema}.users WHERE id = $2 AND status = 'active')) AS valid_user`,
      [group ?? null, implementer ?? null],
    );
    if (!rows[0].valid_group) throw new BadRequestError('Choose a group from this workspace.');
    if (!rows[0].valid_user) throw new BadRequestError('Choose an active implementer from this workspace.');
  }

  async list(
    tenantSlug: string,
    pagination: PaginationParams,
    filters: ChangeFilters = {}
  ): Promise<{ changes: unknown[]; total: number }> {
    const cacheKey = `${tenantSlug}:changes:requests:list:${JSON.stringify({ pagination, filters })}`;

    return cacheService.getOrSet(
      cacheKey,
      async () => {
        const schema = tenantService.getSchemaName(tenantSlug);
        const offset = getOffset(pagination);

        let whereClause = 'WHERE 1=1';
        const params: unknown[] = [];
        let paramIndex = 1;

        if (filters.status) {
          whereClause += ` AND c.status = $${paramIndex++}`;
          params.push(filters.status);
        }

        if (filters.type) {
          whereClause += ` AND c.type = $${paramIndex++}`;
          params.push(filters.type);
        }

        if (filters.applicationId) {
          whereClause += ` AND c.application_id = $${paramIndex++}`;
          params.push(filters.applicationId);
        }

        if (filters.requesterId) {
          whereClause += ` AND c.requester_id = $${paramIndex++}`;
          params.push(filters.requesterId);
        }

        if (filters.implementerId) {
          whereClause += ` AND c.implementer_id = $${paramIndex++}`;
          params.push(filters.implementerId);
        }

        if (filters.riskLevel) {
          whereClause += ` AND c.risk_level = $${paramIndex++}`;
          params.push(filters.riskLevel);
        }

        if (filters.activeOnly) {
          whereClause += " AND c.status NOT IN ('completed', 'failed', 'rejected', 'rolled_back', 'cancelled')";
        }
        if (filters.search) {
          whereClause += ` AND (c.change_number ILIKE $${paramIndex} OR c.title ILIKE $${paramIndex})`;
          params.push('%' + filters.search + '%');
          paramIndex++;
        }
        if (filters.startDate) {
          whereClause += ` AND COALESCE(c.planned_end, c.planned_start) >= $${paramIndex++}::date`;
          params.push(filters.startDate);
        }
        if (filters.endDate) {
          whereClause += ` AND c.planned_start < ($${paramIndex++}::date + INTERVAL '1 day')`;
          params.push(filters.endDate);
        }

        const countQuery = `SELECT COUNT(*) FROM ${schema}.change_requests c ${whereClause}`;
        const countResult = await pool.query(countQuery, params);
        const total = parseInt(countResult.rows[0].count, 10);

        const query = `
          SELECT c.*,
                 a.name as application_name,
                 req.name as requester_name,
                 impl.name as implementer_name,
                 g.name as assigned_group_name,
                 t.name as template_name
          FROM ${schema}.change_requests c
          LEFT JOIN ${schema}.applications a ON c.application_id = a.id
          LEFT JOIN ${schema}.users req ON c.requester_id = req.id
          LEFT JOIN ${schema}.users impl ON c.implementer_id = impl.id
          LEFT JOIN ${schema}.groups g ON c.assigned_group = g.id
          LEFT JOIN ${schema}.change_templates t ON c.template_id = t.id
          ${whereClause}
          ORDER BY c.created_at DESC, c.id DESC
          LIMIT $${paramIndex++} OFFSET $${paramIndex++}
        `;
        params.push(pagination.perPage, offset);

        const result = await pool.query(query, params);
        return { changes: result.rows, total };
      },
      { ttl: 300 } // 5 minutes - change requests update frequently during lifecycle
    );
  }

  async findById(tenantSlug: string, id: string): Promise<unknown | null> {
    const schema = tenantService.getSchemaName(tenantSlug);

    // Support both UUID and change_number
    const idColumn = id.startsWith('CHG-') ? 'change_number' : 'id';

    const result = await pool.query(
      `SELECT c.*, c.xmin::text AS revision,
              a.name as application_name,
              req.name as requester_name, req.email as requester_email,
              impl.name as implementer_name, impl.email as implementer_email,
              g.name as assigned_group_name,
              t.name as template_name,
              e.name as environment_name,
              cw.name as change_window_name,
              decisions.approval_count, decisions.approvals
       FROM ${schema}.change_requests c
       LEFT JOIN ${schema}.applications a ON c.application_id = a.id
       LEFT JOIN ${schema}.users req ON c.requester_id = req.id
       LEFT JOIN ${schema}.users impl ON c.implementer_id = impl.id
       LEFT JOIN ${schema}.groups g ON c.assigned_group = g.id
       LEFT JOIN ${schema}.change_templates t ON c.template_id = t.id
       LEFT JOIN ${schema}.environments e ON c.environment_id = e.id
       LEFT JOIN ${schema}.change_windows cw ON c.change_window_id = cw.id
       CROSS JOIN LATERAL (
         SELECT (COUNT(DISTINCT ca.approver_id) FILTER (WHERE ca.status = 'approved'))::int AS approval_count,
                COALESCE(jsonb_agg(jsonb_build_object(
                  'id', ca.id, 'approver', jsonb_build_object('id', ca.approver_id, 'name', u.name),
                  'status', ca.status, 'comments', ca.comments, 'approved_at', ca.decision_at
                ) ORDER BY ca.created_at, ca.id), '[]'::jsonb) AS approvals
         FROM ${schema}.change_approvals ca
         LEFT JOIN ${schema}.users u ON u.id = ca.approver_id
         WHERE ca.change_id = c.id
       ) decisions
       WHERE c.${idColumn} = $1`,
      [id]
    );

    return result.rows[0] || null;
  }

  async create(
    tenantSlug: string,
    data: {
      title: string;
      description?: string;
      justification?: string;
      type?: string;
      category?: string;
      riskLevel?: string;
      impact?: string;
      urgency?: string;
      templateId?: string;
      applicationId?: string;
      environmentId?: string;
      assignedGroup?: string;
      implementerId?: string;
      plannedStart?: string;
      plannedEnd?: string;
      downtimeMinutes?: number;
      changeWindowId?: string;
      implementationPlan?: string;
      rollbackPlan?: string;
      testPlan?: string;
      communicationPlan?: string;
      riskAssessment?: Record<string, unknown>;
      cabRequired?: boolean;
      cabDate?: string;
      relatedIssueId?: string;
    },
    requesterId: string
  ): Promise<unknown> {
    const schema = tenantService.getSchemaName(tenantSlug);

    if (data.plannedStart && data.plannedEnd && Date.parse(data.plannedEnd) <= Date.parse(data.plannedStart)) {
      throw new BadRequestError('The planned end must follow the start.');
    }
    await this.validateAssignment(schema, data.assignedGroup, data.implementerId);
    // Generate change number
    const changeNumber = await this.generateChangeNumber(tenantSlug);

    // If using a template, apply template defaults
    let templateDefaults: Record<string, unknown> = {};
    if (data.templateId) {
      const template = await changeTemplateService.findById(tenantSlug, data.templateId) as Record<string, unknown> | null;
      if (template) {
        templateDefaults = {
          type: template.type,
          category: template.category,
          riskLevel: template.default_risk_level,
          implementationPlan: template.implementation_plan_template,
          rollbackPlan: template.rollback_plan_template,
          testPlan: template.test_plan_template,
        };
      }
    }

    const result = await pool.query(
      `INSERT INTO ${schema}.change_requests (
        change_number, title, description, justification,
        type, category, risk_level, impact, urgency,
        template_id, application_id, environment_id, requester_id, assigned_group,
        planned_start, planned_end, downtime_minutes, change_window_id,
        implementation_plan, rollback_plan, test_plan, communication_plan,
        risk_assessment, cab_required, cab_date, related_issue_id, implementer_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27)
      RETURNING *`,
      [
        changeNumber,
        data.title,
        data.description || null,
        data.justification || null,
        data.type || templateDefaults.type || 'normal',
        data.category || templateDefaults.category || null,
        data.riskLevel || templateDefaults.riskLevel || 'medium',
        data.impact || null,
        data.urgency || null,
        data.templateId || null,
        data.applicationId || null,
        data.environmentId || null,
        requesterId,
        data.assignedGroup || null,
        data.plannedStart || null,
        data.plannedEnd || null,
        data.downtimeMinutes || null,
        data.changeWindowId || null,
        data.implementationPlan || templateDefaults.implementationPlan || null,
        data.rollbackPlan || templateDefaults.rollbackPlan || null,
        data.testPlan || templateDefaults.testPlan || null,
        data.communicationPlan || null,
        JSON.stringify(data.riskAssessment || {}),
        data.cabRequired || false,
        data.cabDate || null,
        data.relatedIssueId || null,
        data.implementerId ?? null,
      ]
    );

    // Record initial status
    await this.recordStatusHistory(tenantSlug, result.rows[0].id, null, 'draft', requesterId);

    // Invalidate cache
    await invalidateOperationalData(tenantSlug, 'changes');

    return result.rows[0];
  }

  private async generateChangeNumber(tenantSlug: string): Promise<string> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const result = await pool.query(`SELECT ${schema}.next_id('change') as id`);
    if (!result.rows[0]) {
      throw new Error('Failed to generate change number - ID sequence not found');
    }
    return result.rows[0].id;
  }

  async update(
    tenantSlug: string,
    id: string,
    data: Partial<{
      expectedRevision: string;
      title: string;
      description: string;
      justification: string;
      type: string;
      category: string;
      riskLevel: string;
      impact: string | null;
      urgency: string;
      applicationId: string | null;
      environmentId: string;
      implementerId: string | null;
      assignedGroup: string | null;
      plannedStart: string | null;
      plannedEnd: string | null;
      downtimeMinutes: number;
      changeWindowId: string;
      implementationPlan: string;
      rollbackPlan: string;
      testPlan: string;
      communicationPlan: string;
      riskAssessment: Record<string, unknown>;
      cabRequired: boolean;
      cabDate: string;
      cabNotes: string;
    }>,
    _userId: string
  ): Promise<unknown> {
    const schema = tenantService.getSchemaName(tenantSlug);

    const existing = await this.findById(tenantSlug, id) as Record<string, unknown> | null;
    if (!existing) {
      throw new NotFoundError('Change request', id);
    }

    // Only allow updates in certain statuses
    const editableStatuses = ['draft', 'submitted', 'review'];
    if (!editableStatuses.includes(existing.status as string)) {
      if (data.expectedRevision !== undefined && data.expectedRevision !== existing.revision) {
        throw new ConflictError('This change has left the editing stage.');
      }
      throw new BadRequestError(`Cannot update change in status: ${existing.status}`);
    }
    await this.validateAssignment(schema, data.assignedGroup, data.implementerId);

    const fields: string[] = [];
    const values: unknown[] = [];
    let paramIndex = 1;

    const fieldMap: Record<string, string> = {
      title: 'title',
      description: 'description',
      justification: 'justification',
      type: 'type',
      category: 'category',
      riskLevel: 'risk_level',
      impact: 'impact',
      urgency: 'urgency',
      applicationId: 'application_id',
      environmentId: 'environment_id',
      implementerId: 'implementer_id',
      assignedGroup: 'assigned_group',
      plannedStart: 'planned_start',
      plannedEnd: 'planned_end',
      downtimeMinutes: 'downtime_minutes',
      changeWindowId: 'change_window_id',
      implementationPlan: 'implementation_plan',
      rollbackPlan: 'rollback_plan',
      testPlan: 'test_plan',
      communicationPlan: 'communication_plan',
      cabRequired: 'cab_required',
      cabDate: 'cab_date',
      cabNotes: 'cab_notes',
    };

    let startExpression = 'planned_start';
    let endExpression = 'planned_end';
    for (const [key, column] of Object.entries(fieldMap)) {
      if (data[key as keyof typeof data] !== undefined) {
        const parameter = `$${paramIndex++}`;
        if (key === 'plannedStart') startExpression = `${parameter}::timestamptz`;
        if (key === 'plannedEnd') endExpression = `${parameter}::timestamptz`;
        fields.push(`${column} = ${parameter}`);
        values.push(data[key as keyof typeof data]);
      }
    }

    if (data.riskAssessment !== undefined) {
      fields.push(`risk_assessment = $${paramIndex++}`);
      values.push(JSON.stringify(data.riskAssessment));
    }

    if (fields.length === 0) {
      return existing;
    }

    fields.push(`updated_at = NOW()`);
    values.push(existing.id);

    const guard = data.expectedRevision === undefined ? '' : ` AND xmin::text = $${paramIndex + 1}`;
    if (data.expectedRevision !== undefined) values.push(data.expectedRevision);
    const datesChanged = data.plannedStart !== undefined || data.plannedEnd !== undefined;
    const dateGuard = datesChanged ? ` AND (${startExpression} IS NULL OR ${endExpression} IS NULL OR ${startExpression} < ${endExpression})` : '';
    const result = await pool.query(
      `UPDATE ${schema}.change_requests SET ${fields.join(', ')} WHERE id = $${paramIndex}
       AND status IN ('draft','submitted','review')${guard}${dateGuard} RETURNING *, xmin::text AS revision`,
      values
    );
    if (!result.rows.length) {
      if (datesChanged) {
        const latest = await this.findById(tenantSlug, id) as Record<string, unknown> | null;
        if (latest && editableStatuses.includes(String(latest.status))
          && (data.expectedRevision === undefined || data.expectedRevision === latest.revision)) {
          throw new BadRequestError('The planned end must follow the start.');
        }
      }
      throw new ConflictError('The change was updated while you were editing.');
    }

    await invalidateOperationalData(tenantSlug, 'changes');
    return result.rows[0];
  }

  async submit(tenant: string, id: string, actor: string) {
    return this.transition(tenant, id, actor, 'submitted');
  }

  async approve(tenant: string, id: string, actor: string, comments?: string) {
    return this.transition(tenant, id, actor, 'approved', { reason: comments });
  }

  async reject(tenant: string, id: string, actor: string, reason: string) {
    return this.transition(tenant, id, actor, 'rejected', { reason });
  }

  async schedule(tenant: string, id: string, actor: string, plannedStart?: string, plannedEnd?: string) {
    return this.transition(tenant, id, actor, 'scheduled', { plannedStart, plannedEnd });
  }

  async start(tenant: string, id: string, actor: string) {
    return this.transition(tenant, id, actor, 'implementing');
  }

  async complete(tenant: string, id: string, actor: string, outcomeNotes?: string) {
    return this.transition(tenant, id, actor, 'completed', { reason: outcomeNotes });
  }

  async fail(tenant: string, id: string, actor: string, outcomeNotes: string) {
    return this.transition(tenant, id, actor, 'failed', { reason: outcomeNotes });
  }

  async rollback(tenant: string, id: string, actor: string, outcomeNotes: string) {
    return this.transition(tenant, id, actor, 'rolled_back', { reason: outcomeNotes });
  }

  async cancel(tenant: string, id: string, actor: string, reason?: string) {
    return this.transition(tenant, id, actor, 'cancelled', { reason });
  }

  private async transition(
    tenant: string, id: string, actor: string, destination: ChangeDestination,
    options: { reason?: string; plannedStart?: string; plannedEnd?: string } = {},
  ) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await this.transitionInTransaction(client, tenant, id, actor, destination, options);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    await invalidateOperationalData(tenant, 'changes');
    return this.findById(tenant, id);
  }

  async transitionInTransaction(
    client: Pick<PoolClient, 'query'>, tenant: string, id: string, actor: string, destination: ChangeDestination,
    options: { reason?: string; plannedStart?: string; plannedEnd?: string } = {},
  ): Promise<string> {
    const schema = tenantService.getSchemaName(tenant);
    const column = id.startsWith('CHG-') ? 'change_number' : 'id';
    const { rows: [change] } = await client.query(
      `SELECT id, status, cab_required, planned_start, planned_end FROM ${schema}.change_requests
       WHERE ${column} = $1 FOR UPDATE`, [id],
    );
    if (!change) throw new NotFoundError('Change request', id);
    let next: string = destination;
    let approvers: string[] = [];
    if (change.cab_required && (destination === 'approved' || destination === 'scheduled')) {
      const votes = await client.query(
        `SELECT DISTINCT approver_id FROM ${schema}.change_approvals
         WHERE change_id = $1 AND status = 'approved' AND approver_id IS NOT NULL`, [change.id],
      );
      approvers = votes.rows.map(row => row.approver_id);
    }
    // Older CAB records can already be marked approved with only one recorded vote.
    const needsLegacyVote = destination === 'approved' && change.status === 'approved'
      && change.cab_required && approvers.length < 2;
    if (!changeTransitions[destination].includes(change.status) && !needsLegacyVote) {
      throw new BadRequestError(`Cannot move a change from ${change.status} to ${destination}.`);
    }
    if (destination === 'approved' || destination === 'rejected') {
      if (destination === 'approved' && approvers.includes(actor)) {
        throw new BadRequestError('You have already approved this change.');
      }
      await client.query(
        `INSERT INTO ${schema}.change_approvals (change_id, approver_id, status, decision_at, comments)
         VALUES ($1, $2, $3, NOW(), $4)`, [change.id, actor, destination, options.reason ?? null],
      );
      if (destination === 'approved' && change.cab_required && approvers.length === 0) next = 'review';
    }

    const fields = ['status = $1', 'updated_at = NOW()'];
    const values: unknown[] = [next, change.id];
    if (destination === 'scheduled') {
      if (change.cab_required && approvers.length < 2) {
        throw new BadRequestError(`CAB approval required: ${approvers.length}/2 distinct approvals received.`);
      }
      const start = options.plannedStart ?? change.planned_start;
      const end = options.plannedEnd ?? change.planned_end;
      if (start && end && new Date(end) <= new Date(start)) {
        throw new BadRequestError('The scheduled end must follow the start.');
      }
      fields.push('planned_start = $3', 'planned_end = $4');
      values.push(start, end);
    } else if (destination === 'implementing') {
      fields.push('actual_start = NOW()', 'implementer_id = COALESCE(implementer_id, $3)');
      values.push(actor);
    } else if (['completed', 'failed', 'rolled_back'].includes(destination)) {
      fields.push('actual_end = NOW()', 'outcome = $3', 'outcome_notes = $4');
      values.push(destination === 'completed' ? 'successful' : destination, options.reason ?? null);
    }
    await client.query(`UPDATE ${schema}.change_requests SET ${fields.join(', ')} WHERE id = $2`, values);
    if (next !== change.status) {
      await client.query(
        `INSERT INTO ${schema}.change_status_history (change_id, from_status, to_status, changed_by, reason)
         VALUES ($1, $2, $3, $4, $5)`, [change.id, change.status, next, actor, options.reason ?? null],
      );
    }
    return next;
  }

  private async recordStatusHistory(
    tenantSlug: string,
    changeId: string,
    fromStatus: string | null,
    toStatus: string,
    userId: string,
    reason?: string
  ): Promise<void> {
    const schema = tenantService.getSchemaName(tenantSlug);
    await pool.query(
      `INSERT INTO ${schema}.change_status_history (change_id, from_status, to_status, changed_by, reason)
       VALUES ($1, $2, $3, $4, $5)`,
      [changeId, fromStatus, toStatus, userId, reason || null]
    );
  }

  async getStatusHistory(tenantSlug: string, changeId: string): Promise<unknown[]> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const change = await this.findById(tenantSlug, changeId) as Record<string, unknown> | null;

    if (!change) {
      throw new NotFoundError('Change request', changeId);
    }

    const result = await pool.query(
      `SELECT h.*, u.name as changed_by_name
       FROM ${schema}.change_status_history h
       LEFT JOIN ${schema}.users u ON h.changed_by = u.id
       WHERE h.change_id = $1
       ORDER BY h.created_at`,
      [change.id]
    );

    return result.rows;
  }

  async getApprovals(tenantSlug: string, changeId: string): Promise<unknown[]> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const change = await this.findById(tenantSlug, changeId) as Record<string, unknown> | null;

    if (!change) {
      throw new NotFoundError('Change request', changeId);
    }

    const result = await pool.query(
      `SELECT ca.*, u.name as approver_name, u.email as approver_email, g.name as group_name
       FROM ${schema}.change_approvals ca
       LEFT JOIN ${schema}.users u ON ca.approver_id = u.id
       LEFT JOIN ${schema}.groups g ON ca.approver_group = g.id
       WHERE ca.change_id = $1
       ORDER BY ca.step_number, ca.created_at`,
      [change.id]
    );

    return result.rows;
  }

  // ==================
  // TASKS
  // ==================

  async getTasks(tenantSlug: string, changeId: string): Promise<unknown[]> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const change = await this.findById(tenantSlug, changeId) as Record<string, unknown> | null;

    if (!change) {
      throw new NotFoundError('Change request', changeId);
    }

    const result = await pool.query(
      `SELECT t.*, u.name as assigned_to_name
       FROM ${schema}.change_tasks t
       LEFT JOIN ${schema}.users u ON t.assigned_to = u.id
       WHERE t.change_id = $1
       ORDER BY t.sort_order, t.created_at`,
      [change.id]
    );

    return result.rows;
  }

  async createTask(
    tenantSlug: string,
    changeId: string,
    data: {
      title: string;
      description?: string;
      taskType?: string;
      sortOrder?: number;
      assignedTo?: string;
      plannedStart?: string;
      plannedEnd?: string;
      durationMinutes?: number;
      isBlocking?: boolean;
    }
  ): Promise<unknown> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const change = await this.findById(tenantSlug, changeId) as Record<string, unknown> | null;

    if (!change) {
      throw new NotFoundError('Change request', changeId);
    }

    // Generate task number
    const taskNumber = await this.generateTaskNumber(tenantSlug);

    const result = await pool.query(
      `INSERT INTO ${schema}.change_tasks (
        change_id, task_number, title, description, task_type, sort_order,
        assigned_to, planned_start, planned_end, duration_minutes, is_blocking
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING *`,
      [
        change.id,
        taskNumber,
        data.title,
        data.description || null,
        data.taskType || 'implementation',
        data.sortOrder || 0,
        data.assignedTo || null,
        data.plannedStart || null,
        data.plannedEnd || null,
        data.durationMinutes || null,
        data.isBlocking !== false,
      ]
    );

    // Invalidate cache
    await cacheService.invalidateTenant(tenantSlug, 'changes');

    return result.rows[0];
  }

  private async generateTaskNumber(tenantSlug: string): Promise<string> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const result = await pool.query(`SELECT ${schema}.next_id('task') as id`);
    return result.rows[0].id;
  }

  async updateTask(
    tenantSlug: string,
    changeId: string,
    taskId: string,
    data: Partial<{
      title: string;
      description: string;
      taskType: string;
      status: string;
      sortOrder: number;
      assignedTo: string;
      plannedStart: string;
      plannedEnd: string;
      actualStart: string;
      actualEnd: string;
      durationMinutes: number;
      isBlocking: boolean;
      notes: string;
    }>
  ): Promise<unknown> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const change = await this.findById(tenantSlug, changeId) as Record<string, unknown> | null;

    if (!change) {
      throw new NotFoundError('Change request', changeId);
    }

    const fields: string[] = [];
    const values: unknown[] = [];
    let paramIndex = 1;

    const fieldMap: Record<string, string> = {
      title: 'title',
      description: 'description',
      taskType: 'task_type',
      status: 'status',
      sortOrder: 'sort_order',
      assignedTo: 'assigned_to',
      plannedStart: 'planned_start',
      plannedEnd: 'planned_end',
      actualStart: 'actual_start',
      actualEnd: 'actual_end',
      durationMinutes: 'duration_minutes',
      isBlocking: 'is_blocking',
      notes: 'notes',
    };

    for (const [key, column] of Object.entries(fieldMap)) {
      if (data[key as keyof typeof data] !== undefined) {
        fields.push(`${column} = $${paramIndex++}`);
        values.push(data[key as keyof typeof data]);
      }
    }

    if (fields.length === 0) {
      const taskResult = await pool.query(
        `SELECT * FROM ${schema}.change_tasks WHERE id = $1 AND change_id = $2`,
        [taskId, change.id]
      );
      return taskResult.rows[0];
    }

    fields.push(`updated_at = NOW()`);
    values.push(taskId, change.id);

    const result = await pool.query(
      `UPDATE ${schema}.change_tasks SET ${fields.join(', ')}
       WHERE id = $${paramIndex++} AND change_id = $${paramIndex}
       RETURNING *`,
      values
    );

    if (result.rows.length === 0) {
      throw new NotFoundError('Change task', taskId);
    }

    // Invalidate cache
    await cacheService.invalidateTenant(tenantSlug, 'changes');

    return result.rows[0];
  }

  async startTask(tenantSlug: string, changeId: string, taskId: string): Promise<unknown> {
    return this.updateTask(tenantSlug, changeId, taskId, {
      status: 'in_progress',
      actualStart: new Date().toISOString(),
    });
  }

  async completeTask(tenantSlug: string, changeId: string, taskId: string, notes?: string): Promise<unknown> {
    return this.updateTask(tenantSlug, changeId, taskId, {
      status: 'completed',
      actualEnd: new Date().toISOString(),
      notes,
    });
  }

  async deleteTask(tenantSlug: string, changeId: string, taskId: string): Promise<void> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const change = await this.findById(tenantSlug, changeId) as Record<string, unknown> | null;

    if (!change) {
      throw new NotFoundError('Change request', changeId);
    }

    const result = await pool.query(
      `DELETE FROM ${schema}.change_tasks WHERE id = $1 AND change_id = $2`,
      [taskId, change.id]
    );

    if (result.rowCount === 0) {
      throw new NotFoundError('Change task', taskId);
    }

    // Invalidate cache
    await cacheService.invalidateTenant(tenantSlug, 'changes');
  }

  // ==================
  // COMMENTS
  // ==================

  async getComments(tenantSlug: string, changeId: string, includeInternal = false): Promise<unknown[]> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const change = await this.findById(tenantSlug, changeId) as Record<string, unknown> | null;

    if (!change) {
      throw new NotFoundError('Change request', changeId);
    }

    const result = await pool.query(
      `SELECT c.*, u.name as user_name, u.avatar_url
       FROM ${schema}.change_comments c
       LEFT JOIN ${schema}.users u ON c.user_id = u.id
       WHERE c.change_id = $1 AND ($2::boolean OR c.is_internal IS NOT TRUE)
       ORDER BY c.created_at`,
      [change.id, includeInternal]
    );

    return result.rows;
  }

  async addComment(
    tenantSlug: string,
    changeId: string,
    userId: string,
    content: string,
    isInternal: boolean = false
  ): Promise<unknown> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const change = await this.findById(tenantSlug, changeId) as Record<string, unknown> | null;

    if (!change) {
      throw new NotFoundError('Change request', changeId);
    }

    // Sanitize comment content to prevent XSS attacks
    const sanitizedContent = sanitizeMarkdown(content);

    const result = await pool.query(
      `INSERT INTO ${schema}.change_comments (change_id, user_id, content, is_internal)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [change.id, userId, sanitizedContent, isInternal]
    );

    // Invalidate cache
    await cacheService.invalidateTenant(tenantSlug, 'changes');

    return result.rows[0];
  }
}

export const changeWindowService = new ChangeWindowService();
export const changeTemplateService = new ChangeTemplateService();
export const changeRequestService = new ChangeRequestService();
