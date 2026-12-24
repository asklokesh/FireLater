import type { IssueStatus, ProblemStatus } from '../types/index.js';
import { issueService } from './issues.js';
import { problemService } from './problems.js';
import { BadRequestError, NotFoundError } from '../utils/errors.js';
import { pool } from '../config/database.js';
import { tenantService } from './tenant.js';
import { logger } from '../utils/logger.js';
import { emitTicketEvents, assignmentChange, type TicketChange } from './ticket-events.js';
import { sanitizeMarkdown } from '../utils/contentSanitization.js';
import { cacheService } from '../utils/cache.js';
import { oncallAlertService, isPageablePriority, isClosedIssueStatus } from './oncall-alerts.js';
import { trySyncSlaClock } from './sla-clock.js';

// ============================================
// TYPES
// ============================================

export type WorkflowEntityType = 'issue' | 'problem' | 'change' | 'request';
export type WorkflowTriggerType = 'on_create' | 'on_update' | 'on_status_change' | 'on_assignment' | 'scheduled';
export type WorkflowActionType =
  | 'set_field'
  | 'assign_to_user'
  | 'assign_to_group'
  | 'assign_within_group'
  | 'change_status'
  | 'change_priority'
  | 'add_comment'
  | 'send_notification'
  | 'send_email'
  | 'escalate'
  | 'link_to_problem'
  | 'create_task';

export type WorkflowConditionOperator =
  | 'equals'
  | 'not_equals'
  | 'contains'
  | 'not_contains'
  | 'starts_with'
  | 'ends_with'
  | 'greater_than'
  | 'less_than'
  | 'is_empty'
  | 'is_not_empty'
  | 'in_list'
  | 'not_in_list';

export interface WorkflowCondition {
  id?: string;
  field: string;
  operator: WorkflowConditionOperator;
  value: string | number | boolean | string[];
  logical_operator?: 'AND' | 'OR';
}

export interface WorkflowAction {
  id?: string;
  action_type: WorkflowActionType;
  parameters: Record<string, unknown>;
  order: number;
}

export interface WorkflowRule {
  id: string;
  name: string;
  description?: string;
  entity_type: WorkflowEntityType;
  trigger_type: WorkflowTriggerType;
  is_active: boolean;
  conditions: WorkflowCondition[];
  actions: WorkflowAction[];
  execution_order: number;
  stop_on_match?: boolean;
  /** Also run on changes made by other rules, up to the loop depth limit. */
  run_on_rule_changes?: boolean;
  /** Paused by an upgrade until an administrator turns it on or off. */
  paused_for_review?: boolean;
  created_by?: string;
  created_by_name?: string;
  created_at: string;
  updated_at: string;
}

export interface CreateWorkflowRuleData {
  name: string;
  description?: string;
  entityType: WorkflowEntityType;
  triggerType: WorkflowTriggerType;
  isActive?: boolean;
  conditions: Omit<WorkflowCondition, 'id'>[];
  actions: Omit<WorkflowAction, 'id'>[];
  executionOrder?: number;
  stopOnMatch?: boolean;
  runOnRuleChanges?: boolean;
}

export interface UpdateWorkflowRuleData {
  name?: string;
  description?: string;
  isActive?: boolean;
  conditions?: Omit<WorkflowCondition, 'id'>[];
  actions?: Omit<WorkflowAction, 'id'>[];
  executionOrder?: number;
  stopOnMatch?: boolean;
  runOnRuleChanges?: boolean;
}

// ============================================
// WORKFLOW RULE MANAGEMENT
// ============================================

// Cache TTL for workflow rules (15 minutes - workflows change infrequently)
const WORKFLOW_CACHE_TTL = 900;

export async function listWorkflowRules(
  tenantSlug: string,
  filters?: {
    entityType?: WorkflowEntityType;
    triggerType?: WorkflowTriggerType;
    isActive?: boolean;
  }
): Promise<WorkflowRule[]> {
  // Create cache key from tenant and filters
  const filterKey = JSON.stringify(filters || {});
  const cacheKey = `${tenantSlug}:workflows:list:${filterKey}`;

  return cacheService.getOrSet(
    cacheKey,
    async () => {
      const schema = tenantService.getSchemaName(tenantSlug);

      let query = `
        SELECT
          wr.id,
          wr.name,
          wr.description,
          wr.entity_type,
          wr.trigger_type,
          wr.is_active,
          wr.conditions,
          wr.actions,
          wr.execution_order,
          wr.stop_on_match,
          wr.run_on_rule_changes,
          wr.paused_for_review,
          wr.created_by,
          u.name as created_by_name,
          wr.created_at,
          wr.updated_at
        FROM ${schema}.workflow_rules wr
        LEFT JOIN ${schema}.users u ON wr.created_by = u.id
        WHERE 1=1
      `;
      const params: unknown[] = [];

      if (filters?.entityType) {
        params.push(filters.entityType);
        query += ` AND wr.entity_type = $${params.length}`;
      }

      if (filters?.triggerType) {
        params.push(filters.triggerType);
        query += ` AND wr.trigger_type = $${params.length}`;
      }

      if (filters?.isActive !== undefined) {
        params.push(filters.isActive);
        query += ` AND wr.is_active = $${params.length}`;
      }

      query += ' ORDER BY wr.execution_order ASC, wr.created_at DESC';

      const result = await pool.query(query, params);
      return result.rows;
    },
    { ttl: WORKFLOW_CACHE_TTL }
  );
}

export async function getWorkflowRule(
  tenantSlug: string,
  ruleId: string
): Promise<WorkflowRule | null> {
  const cacheKey = `${tenantSlug}:workflows:rule:${ruleId}`;

  return cacheService.getOrSet(
    cacheKey,
    async () => {
      const schema = tenantService.getSchemaName(tenantSlug);

      const result = await pool.query(`
        SELECT
          wr.id,
          wr.name,
          wr.description,
          wr.entity_type,
          wr.trigger_type,
          wr.is_active,
          wr.conditions,
          wr.actions,
          wr.execution_order,
          wr.stop_on_match,
          wr.run_on_rule_changes,
          wr.paused_for_review,
          wr.created_by,
          u.name as created_by_name,
          wr.created_at,
          wr.updated_at
        FROM ${schema}.workflow_rules wr
        LEFT JOIN ${schema}.users u ON wr.created_by = u.id
        WHERE wr.id = $1
      `, [ruleId]);

      return result.rows[0] || null;
    },
    { ttl: WORKFLOW_CACHE_TTL }
  );
}

export async function createWorkflowRule(
  tenantSlug: string,
  data: CreateWorkflowRuleData,
  createdBy?: string
): Promise<WorkflowRule> {
  const schema = tenantService.getSchemaName(tenantSlug);

  const result = await pool.query(`
    INSERT INTO ${schema}.workflow_rules (
      name, description, entity_type, trigger_type, is_active,
      conditions, actions, execution_order, stop_on_match, created_by, run_on_rule_changes
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
    RETURNING *
  `, [
    data.name,
    data.description,
    data.entityType,
    data.triggerType,
    data.isActive ?? true,
    JSON.stringify(data.conditions),
    JSON.stringify(data.actions),
    data.executionOrder ?? 100,
    data.stopOnMatch ?? false,
    createdBy,
    data.runOnRuleChanges ?? false,
  ]);

  // Invalidate workflow cache
  await cacheService.invalidateTenant(tenantSlug, 'workflows');

  logger.info({ tenantSlug, ruleId: result.rows[0].id, name: data.name }, 'Workflow rule created');

  return result.rows[0];
}

export async function updateWorkflowRule(
  tenantSlug: string,
  ruleId: string,
  data: UpdateWorkflowRuleData,
  editor?: string,
): Promise<WorkflowRule | null> {
  const schema = tenantService.getSchemaName(tenantSlug);

  const updates: string[] = [];
  const params: unknown[] = [];

  if (data.name !== undefined) {
    params.push(data.name);
    updates.push(`name = $${params.length}`);
  }

  if (data.description !== undefined) {
    params.push(data.description);
    updates.push(`description = $${params.length}`);
  }

  if (data.isActive !== undefined) {
    params.push(data.isActive);
    updates.push(`is_active = $${params.length}`);
    // Turning a rule on or off is the review an upgrade pause asks for.
    updates.push('paused_for_review = false');
  }

  if (data.conditions !== undefined) {
    params.push(JSON.stringify(data.conditions));
    updates.push(`conditions = $${params.length}`);
  }

  if (data.actions !== undefined) {
    params.push(JSON.stringify(data.actions));
    updates.push(`actions = $${params.length}`);
  }

  if (data.executionOrder !== undefined) {
    params.push(data.executionOrder);
    updates.push(`execution_order = $${params.length}`);
  }

  if (data.stopOnMatch !== undefined) {
    params.push(data.stopOnMatch);
    updates.push(`stop_on_match = $${params.length}`);
  }

  if (data.runOnRuleChanges !== undefined) {
    params.push(data.runOnRuleChanges);
    updates.push(`run_on_rule_changes = $${params.length}`);
  }

  if (updates.length === 0) {
    return getWorkflowRule(tenantSlug, ruleId);
  }

  if (editor) updates.push('updated_by = $' + params.push(editor));
  params.push(ruleId);
  const result = await pool.query(`
    UPDATE ${schema}.workflow_rules
    SET ${updates.join(', ')}, updated_at = NOW()
    WHERE id = $${params.length}
    RETURNING *
  `, params);

  if (result.rows.length === 0) {
    return null;
  }

  // Invalidate workflow cache
  await cacheService.invalidateTenant(tenantSlug, 'workflows');

  logger.info({ tenantSlug, ruleId }, 'Workflow rule updated');

  return result.rows[0];
}

export async function deleteWorkflowRule(
  tenantSlug: string,
  ruleId: string
): Promise<boolean> {
  const schema = tenantService.getSchemaName(tenantSlug);

  const result = await pool.query(`
    DELETE FROM ${schema}.workflow_rules WHERE id = $1
  `, [ruleId]);

  if (result.rowCount && result.rowCount > 0) {
    // Invalidate workflow cache
    await cacheService.invalidateTenant(tenantSlug, 'workflows');

    logger.info({ tenantSlug, ruleId }, 'Workflow rule deleted');
    return true;
  }

  return false;
}

// ============================================
// WORKFLOW EXECUTION LOG
// ============================================

export interface WorkflowExecutionLog {
  id: string;
  rule_id: string;
  rule_name: string;
  entity_type: WorkflowEntityType;
  entity_id: string;
  trigger_type: WorkflowTriggerType;
  conditions_matched: boolean;
  actions_executed: WorkflowAction[];
  execution_time_ms: number;
  error?: string;
  executed_at: string;
}

export async function logWorkflowExecution(
  tenantSlug: string,
  data: Omit<WorkflowExecutionLog, 'id' | 'executed_at'>
): Promise<void> {
  const schema = tenantService.getSchemaName(tenantSlug);

  await pool.query(`
    INSERT INTO ${schema}.workflow_execution_logs (
      rule_id, rule_name, entity_type, entity_id, trigger_type,
      conditions_matched, actions_executed, execution_time_ms, error
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
  `, [
    data.rule_id,
    data.rule_name,
    data.entity_type,
    data.entity_id,
    data.trigger_type,
    data.conditions_matched,
    JSON.stringify(data.actions_executed),
    data.execution_time_ms,
    data.error,
  ]);
}

export async function getWorkflowExecutionLogs(
  tenantSlug: string,
  filters?: {
    ruleId?: string;
    entityType?: WorkflowEntityType;
    entityId?: string;
    page?: number;
    limit?: number;
  }
): Promise<{ logs: WorkflowExecutionLog[]; total: number }> {
  const schema = tenantService.getSchemaName(tenantSlug);
  const page = filters?.page || 1;
  const limit = filters?.limit || 50;
  const offset = (page - 1) * limit;

  let whereClause = '1=1';
  const params: unknown[] = [];

  if (filters?.ruleId) {
    params.push(filters.ruleId);
    whereClause += ` AND rule_id = $${params.length}`;
  }

  if (filters?.entityType) {
    params.push(filters.entityType);
    whereClause += ` AND entity_type = $${params.length}`;
  }

  if (filters?.entityId) {
    params.push(filters.entityId);
    whereClause += ` AND entity_id = $${params.length}`;
  }

  // Get total count
  const countResult = await pool.query(`
    SELECT COUNT(*) as total
    FROM ${schema}.workflow_execution_logs
    WHERE ${whereClause}
  `, params);

  // Get logs
  params.push(limit, offset);
  const logsResult = await pool.query(`
    SELECT *
    FROM ${schema}.workflow_execution_logs
    WHERE ${whereClause}
    ORDER BY executed_at DESC
    LIMIT $${params.length - 1} OFFSET $${params.length}
  `, params);

  return {
    logs: logsResult.rows,
    total: parseInt(countResult.rows[0].total) || 0,
  };
}

// ============================================
// WORKFLOW CONDITION EVALUATION
// ============================================

export function evaluateCondition(
  condition: WorkflowCondition,
  entity: Record<string, unknown>
): boolean {
  const fieldValue = entity[condition.field];

  switch (condition.operator) {
    case 'equals':
      return fieldValue === condition.value;

    case 'not_equals':
      return fieldValue !== condition.value;

    case 'contains':
      if (typeof fieldValue === 'string' && typeof condition.value === 'string') {
        return fieldValue.toLowerCase().includes(condition.value.toLowerCase());
      }
      return false;

    case 'not_contains':
      if (typeof fieldValue === 'string' && typeof condition.value === 'string') {
        return !fieldValue.toLowerCase().includes(condition.value.toLowerCase());
      }
      return true;

    case 'starts_with':
      if (typeof fieldValue === 'string' && typeof condition.value === 'string') {
        return fieldValue.toLowerCase().startsWith(condition.value.toLowerCase());
      }
      return false;

    case 'ends_with':
      if (typeof fieldValue === 'string' && typeof condition.value === 'string') {
        return fieldValue.toLowerCase().endsWith(condition.value.toLowerCase());
      }
      return false;

    case 'greater_than':
      return Number(fieldValue) > Number(condition.value);

    case 'less_than':
      return Number(fieldValue) < Number(condition.value);

    case 'is_empty':
      return fieldValue === null || fieldValue === undefined || fieldValue === '';

    case 'is_not_empty':
      return fieldValue !== null && fieldValue !== undefined && fieldValue !== '';

    case 'in_list':
      if (Array.isArray(condition.value)) {
        return condition.value.includes(fieldValue as string);
      }
      return false;

    case 'not_in_list':
      if (Array.isArray(condition.value)) {
        return !condition.value.includes(fieldValue as string);
      }
      return true;

    default:
      return false;
  }
}

export function evaluateConditions(
  conditions: WorkflowCondition[],
  entity: Record<string, unknown>
): boolean {
  if (!conditions || conditions.length === 0) {
    return true;
  }

  let result = evaluateCondition(conditions[0], entity);

  for (let i = 1; i < conditions.length; i++) {
    const condition = conditions[i];
    const conditionResult = evaluateCondition(condition, entity);

    if (condition.logical_operator === 'OR') {
      result = result || conditionResult;
    } else {
      // Default to AND
      result = result && conditionResult;
    }
  }

  return result;
}

// ============================================
// WORKFLOW ACTION EXECUTION
// ============================================

export async function executeWorkflowAction(
  tenantSlug: string,
  action: WorkflowAction,
  entityType: WorkflowEntityType,
  entityId: string,
  entity: Record<string, unknown>
): Promise<{ success: boolean; error?: string }> {
  const schema = tenantService.getSchemaName(tenantSlug);
  // Issue changes notify from the issue service; request writes made here notify below.
  const notify = (change: TicketChange | null) => emitTicketEvents(tenantSlug, null, [change]);

  try {
    switch (action.action_type) {
      case 'set_field': {
        const { field, value } = action.parameters as { field: string; value: unknown };
        if (field === 'status') {
          await applyWorkflowStatus(tenantSlug, entityType, entityId, String(value));
          break;
        }
        const writable = new Set(['priority', 'category', 'category_id', 'assigned_to', 'assigned_group', 'title',
          'description', 'reporter_id', 'source', 'impact', 'risk_level', 'change_type', 'requester_id',
          'severity', 'urgency', 'environment_id', 'application_id']);
        if (!writable.has(field)) throw new BadRequestError('Unsupported workflow field.');
        const table = getEntityTable(entityType);
        const column = field === 'category' ? 'category_id' : field;
        await pool.query(`
          UPDATE ${schema}.${table}
          SET ${column} = $1, updated_at = NOW()
          WHERE id = $2
        `, [value, entityId]);
        await syncOncallAlerts(tenantSlug, entityType, entityId, field, value, entity);
        break;
      }

      case 'assign_to_user': {
        const { userId } = action.parameters as { userId: string };
        if (entityType === 'issue') {
          await issueService.assign(tenantSlug, entityId, userId, undefined, null);
          break;
        }
        if (entityType === 'problem') {
          await problemService.assign(tenantSlug, entityId, userId, null);
          break;
        }
        const table = getEntityTable(entityType);
        const column = entityType === 'change' ? 'implementer_id' : 'assigned_to';
        await pool.query(`
          UPDATE ${schema}.${table}
          SET ${column} = $1, updated_at = NOW()
          WHERE id = $2
        `, [userId, entityId]);
        if (entityType === 'request') {
          notify(assignmentChange('request', entityId, { assignee: entity.assigned_to }, { assignee: userId }));
        }
        break;
      }

      case 'assign_to_group': {
        const { groupId } = action.parameters as { groupId: string };
        if (entityType === 'issue') {
          await issueService.assign(tenantSlug, entityId, undefined, groupId, null);
          break;
        }
        const table = getEntityTable(entityType);
        await pool.query(`
          UPDATE ${schema}.${table}
          SET ${entityType === 'request' ? 'fulfillment_group_id' : 'assigned_group'} = $1, updated_at = NOW()
          WHERE id = $2
        `, [groupId, entityId]);
        if (entityType === 'request') {
          notify(assignmentChange('request', entityId,
            { assignee: entity.assigned_to, group: entity.fulfillment_group_id },
            { assignee: entity.assigned_to, group: groupId }));
        }
        break;
      }

      case 'change_status': {
        const { status } = action.parameters as { status: string };
        await applyWorkflowStatus(tenantSlug, entityType, entityId, status);
        break;
      }

      case 'change_priority': {
        const { priority } = action.parameters as { priority: string };
        const table = getEntityTable(entityType);
        await pool.query(`
          UPDATE ${schema}.${table}
          SET priority = $1, updated_at = NOW()
          WHERE id = $2
        `, [priority, entityId]);
        await syncOncallAlerts(tenantSlug, entityType, entityId, 'priority', priority, entity);
        break;
      }

      case 'add_comment': {
        const { content, isInternal } = action.parameters as { content: string; isInternal?: boolean };
        const commentTable = getCommentTable(entityType);
        const foreignKey = getForeignKeyColumn(entityType);
        // Sanitize comment content to prevent XSS attacks
        const sanitizedContent = sanitizeMarkdown(content);
        const inserted = await pool.query(`
          INSERT INTO ${schema}.${commentTable} (${foreignKey}, content, is_internal)
          SELECT id, $2, $3 FROM ${schema}.${getEntityTable(entityType)} WHERE id = $1
          RETURNING id
        `, [entityId, sanitizedContent, isInternal ?? false]);
        if (inserted.rowCount === 0) throw new NotFoundError(entityType, entityId);
        if (entityType === 'issue' || entityType === 'request') {
          notify({ ticketType: entityType, ticketId: entityId, event: 'commented', commentId: inserted.rows?.[0]?.id });
        }
        break;
      }

      case 'send_notification': {
        const { recipientIds, message } = action.parameters as { recipientIds: string[]; message: string };
        // Queue notifications in parallel for better performance
        const { notificationQueue } = await import('../jobs/queues.js');
        const queueResults = await Promise.allSettled(
          recipientIds.map(recipientId =>
            notificationQueue.add('send-notification', {
              tenantSlug,
              type: 'workflow_notification',
              recipientIds: [recipientId],
              data: {
                entityType,
                entityId,
                message,
                subject: `Workflow Notification: ${entityType}`,
              },
            })
          )
        );
        // Log any failures
        queueResults.forEach((result, index) => {
          if (result.status === 'rejected') {
            logger.error(
              { err: result.reason, tenantSlug, recipientId: recipientIds[index], entityType, entityId },
              'Failed to queue workflow notification due to Redis error'
            );
          }
        });
        break;
      }

      case 'escalate': {
        if (entityType !== 'issue') throw new BadRequestError('Escalation is available for issues.');
        const level = action.parameters.escalationLevel;
        if (level !== undefined && (typeof level !== 'number' || !Number.isInteger(level) || level < 1 || level > 2147483647)) {
          throw new BadRequestError('Escalation level must be a positive integer.');
        }
        await issueService.escalate(tenantSlug, entityId, null, undefined, level as number | undefined);
        break;
      }

      default:
        logger.warn({ actionType: action.action_type }, 'Unknown workflow action type');
        return { success: false, error: `Unknown action type: ${action.action_type}` };
    }

    return { success: true };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    logger.error({ tenantSlug, action, entityId, error }, 'Workflow action execution failed');
    return { success: false, error: errorMessage };
  }
}

/** System rules may move issues and problems. Fulfillment and change decisions require an accountable user. */
async function applyWorkflowStatus(tenant: string, entity: WorkflowEntityType, id: string, status: string) {
  if (entity === 'issue') return issueService.changeStatus(tenant, id, status as IssueStatus, null, 'Workflow rule');
  if (entity === 'problem') return problemService.updateStatus(tenant, id, status as ProblemStatus, null, 'Workflow rule');
  throw new BadRequestError('Use the authenticated lifecycle action for this change or service request.');
}

/** Page or stop paging when a workflow action changes an issue's priority or status. */
async function syncOncallAlerts(
  tenantSlug: string,
  entityType: WorkflowEntityType,
  entityId: string,
  field: string,
  value: unknown,
  before: Record<string, unknown> | undefined
): Promise<void> {
  if (entityType !== 'issue') return;
  if (field === 'priority' && isPageablePriority(value) && before?.priority !== value) {
    await oncallAlertService.handleIssuesRaised(tenantSlug, [entityId]);
  }
  if (field === 'status' && isClosedIssueStatus(value)) {
    await oncallAlertService.handleIssuesClosed(tenantSlug, [entityId]);
  }
  if (field === 'status' || field === 'priority') {
    await trySyncSlaClock(tenantSlug, [entityId]);
  }
}

function getEntityTable(entityType: WorkflowEntityType): string {
  switch (entityType) {
    case 'issue': return 'issues';
    case 'problem': return 'problems';
    case 'change': return 'change_requests';
    case 'request': return 'service_requests';
    default: return 'issues';
  }
}

function getCommentTable(entityType: WorkflowEntityType): string {
  switch (entityType) {
    case 'issue': return 'issue_comments';
    case 'problem': return 'problem_comments';
    case 'change': return 'change_comments';
    case 'request': return 'request_comments';
    default: return 'issue_comments';
  }
}

function getForeignKeyColumn(entityType: WorkflowEntityType): string {
  switch (entityType) {
    case 'issue': return 'issue_id';
    case 'problem': return 'problem_id';
    case 'change': return 'change_id';
    case 'request': return 'request_id';
    default: return 'issue_id';
  }
}

// ============================================
// WORKFLOW EXECUTION ENGINE
// ============================================

export async function executeWorkflowsForEntity(
  tenantSlug: string,
  entityType: WorkflowEntityType,
  entityId: string,
  triggerType: WorkflowTriggerType,
  entity: Record<string, unknown>
): Promise<{ rulesExecuted: number; actionsExecuted: number; errors: string[] }> {
  const startTime = Date.now();

  // Get all active rules for this entity type and trigger
  const rules = await listWorkflowRules(tenantSlug, {
    entityType,
    triggerType,
    isActive: true,
  });

  let rulesExecuted = 0;
  let actionsExecuted = 0;
  const errors: string[] = [];

  for (const rule of rules) {
    const ruleStartTime = Date.now();
    const conditionsMatched = evaluateConditions(rule.conditions, entity);

    if (conditionsMatched) {
      rulesExecuted++;

      // Sort actions by order
      const sortedActions = [...rule.actions].sort((a, b) => a.order - b.order);

      for (const action of sortedActions) {
        const result = await executeWorkflowAction(tenantSlug, action, entityType, entityId, entity);
        if (result.success) {
          actionsExecuted++;
        } else {
          errors.push(`Rule "${rule.name}", Action "${action.action_type}": ${result.error}`);
        }
      }

      // Log execution
      await logWorkflowExecution(tenantSlug, {
        rule_id: rule.id,
        rule_name: rule.name,
        entity_type: entityType,
        entity_id: entityId,
        trigger_type: triggerType,
        conditions_matched: true,
        actions_executed: rule.actions,
        execution_time_ms: Date.now() - ruleStartTime,
      });

      // Check if we should stop processing more rules
      if (rule.stop_on_match) {
        break;
      }
    }
  }

  logger.info(
    { tenantSlug, entityType, entityId, triggerType, rulesExecuted, actionsExecuted, duration: Date.now() - startTime },
    'Workflows executed'
  );

  return { rulesExecuted, actionsExecuted, errors };
}

// Export service
export const workflowService = {
  listWorkflowRules,
  getWorkflowRule,
  createWorkflowRule,
  updateWorkflowRule,
  deleteWorkflowRule,
  getWorkflowExecutionLogs,
  logWorkflowExecution,
  evaluateCondition,
  evaluateConditions,
  executeWorkflowAction,
  executeWorkflowsForEntity,
};
