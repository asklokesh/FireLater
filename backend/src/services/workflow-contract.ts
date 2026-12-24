import { z } from 'zod';
import {
  ENTITY_DEFS,
  getBulkSchema,
  elevatedStatusPermission,
  type BulkEntity,
  type BulkOperation,
  type BulkPayload,
} from './bulk.js';
import type { WorkflowAction, WorkflowCondition, WorkflowEntityType } from './workflow.js';
import { BadRequestError, ForbiddenError } from '../utils/errors.js';

export const workflowEntities: Record<WorkflowEntityType, BulkEntity> = {
  issue: 'issues',
  problem: 'problems',
  change: 'changes',
  request: 'requests',
};

interface Field {
  field: string;
  label: string;
  type: 'text' | 'select' | 'user' | 'group' | 'uuid';
  writable: boolean;
  key?: string;
  options?: string[];
  destinations?: string[];
  nullable?: boolean;
}

function label(key: string) {
  return key.replaceAll('_', ' ').replace(/(^| )\w/g, (c) => c.toUpperCase());
}

export function workflowFields(
  entity: WorkflowEntityType,
  permits: (right: string) => boolean = () => true,
): Field[] {
  const def = ENTITY_DEFS[workflowEntities[entity]];
  if (!def) return [];
  const record = workflowEntities[entity];
  const canEdit = permits(record + ':read') && permits(record + ':update');
  const canAssign = permits(record + ':read') && permits(record + ':' + def.assignAction);
  const destinations = def.statuses.filter((v) => {
    const extra = elevatedStatusPermission(record, v);
    return canEdit && !['new', 'approved', 'rejected'].includes(v) && (!extra || permits(extra));
  });
  const states = [...def.statuses];
  if (entity === 'change') states.push('draft', 'review');
  if (entity === 'request') states.push('submitted', 'pending_approval', 'approved', 'rejected');
  const fields: Field[] = [
    {
      field: 'status',
      label: 'Status',
      type: 'select',
      writable: destinations.length > 0,
      options: states,
      destinations,
    },
  ];
  for (const [key, { column, schema }] of Object.entries(def.fields)) {
    const value = schema instanceof z.ZodNullable ? schema.unwrap() : schema;
    const options = value instanceof z.ZodEnum ? (Object.values(value.enum) as string[]) : undefined;
    const type = ['assigned_to', 'implementer_id'].includes(column)
      ? 'user'
      : ['assigned_group', 'fulfillment_group_id'].includes(column)
        ? 'group'
        : column.endsWith('_id')
          ? 'uuid'
          : options
            ? 'select'
            : 'text';
    fields.push({
      field: column,
      key,
      label: label(column),
      type,
      writable: [def.assignFields.user.column, def.assignFields.group.column].includes(column)
        ? canAssign
        : canEdit,
      nullable: schema.isNullable(),
      ...(options ? { options } : {}),
    });
  }
  const extra: Record<WorkflowEntityType, string[]> = {
    issue: ['source', 'issue_type', 'reporter_id'],
    problem: ['root_cause', 'workaround', 'resolution', 'problem_type', 'reporter_id'],
    change: ['type', 'category', 'requester_id'],
    request: ['catalog_item_id', 'requester_id', 'requested_for_id'],
  };
  for (const column of extra[entity])
    fields.push({
      field: column,
      label: label(column),
      type: column.endsWith('_id') ? 'uuid' : 'text',
      writable: false,
    });
  return fields;
}

const comments = z
  .object({ content: z.string().trim().min(1).max(5000), isInternal: z.boolean().optional() })
  .strict();
const notification = z
  .object({ message: z.string().trim().min(1).max(5000), recipientIds: z.array(z.guid()).min(1).max(100) })
  .strict();
const escalation = z.object({ escalationLevel: z.number().int().min(1).max(2147483647).optional() }).strict();
const balance = z
  .object({
    groupId: z.guid(),
    strategy: z.enum(['round_robin', 'least_open']),
    onCallOnly: z.boolean().optional(),
  })
  .strict();
const modelId = '00000000-0000-4000-8000-000000000001';
export type ActionPlan =
  | { kind: 'bulk'; operation: BulkOperation; payload: BulkPayload; permissions: string[] }
  | { kind: 'comment'; content: string; internal: boolean; permissions: string[] }
  | { kind: 'notify'; message: string; recipients: string[]; permissions: string[] }
  | { kind: 'escalate'; level?: number; permissions: string[] }
  | {
      kind: 'balance';
      groupId: string;
      strategy: 'round_robin' | 'least_open';
      onCallOnly: boolean;
      permissions: string[];
    };

export function planWorkflowAction(
  type: WorkflowEntityType,
  action: WorkflowAction,
  id = modelId,
): ActionPlan {
  const entity = workflowEntities[type],
    def = ENTITY_DEFS[entity],
    args = action.parameters;
  if (!def) throw new BadRequestError('Unsupported workflow record type.');
  const permissions = [entity + ':read'];
  const bulk = (operation: BulkOperation, fields: BulkPayload): ActionPlan => {
    const input = getBulkSchema(entity, operation).parse({ ids: [id], ...fields });
    permissions.push(entity + ':' + (operation === 'assign' ? def.assignAction : 'update'));
    const extra = elevatedStatusPermission(entity, fields.status);
    if (extra) permissions.push(extra);
    return { kind: 'bulk', operation, payload: input, permissions };
  };
  const statuses = workflowFields(type)[0].destinations!;
  const changeStatus = (value: unknown) => {
    if (typeof value !== 'string' || !statuses.includes(value))
      throw new BadRequestError(
        'Choose a supported status. Decisions requiring an approver use the approval workflow.',
      );
    return bulk('status', { status: value, reason: args.reason as string | undefined });
  };
  switch (action.action_type) {
    case 'change_status':
      return changeStatus(args.status);
    case 'change_priority':
      if (!def.fields.priority) throw new BadRequestError(`A ${type} has no priority to change.`);
      return bulk('update', { changes: { priority: args.priority } });
    case 'assign_within_group': {
      const { groupId, strategy, onCallOnly } = balance.parse(args);
      return {
        kind: 'balance',
        groupId,
        strategy,
        onCallOnly: onCallOnly ?? false,
        permissions: [...permissions, entity + ':' + def.assignAction],
      };
    }
    case 'assign_to_user':
      return bulk('assign', { assignedTo: z.guid().parse(args.userId) });
    case 'assign_to_group':
      return bulk('assign', { assignedGroup: z.guid().parse(args.groupId) });
    case 'set_field': {
      if (args.field === 'status') return changeStatus(args.value);
      const field = Object.entries(def.fields).find(
        ([key, spec]) =>
          key === args.field ||
          spec.column === args.field ||
          (args.field === 'category' && spec.column === 'category_id'),
      );
      if (!field) throw new BadRequestError('Choose an editable field on this record type.');
      const [key, spec] = field;
      if (spec.column === def.assignFields.user.column)
        return bulk('assign', { assignedTo: z.guid().nullable().parse(args.value) });
      if (spec.column === def.assignFields.group.column)
        return bulk('assign', { assignedGroup: z.guid().nullable().parse(args.value) });
      return bulk('update', { changes: { [key]: args.value } });
    }
    case 'add_comment': {
      const { content, isInternal } = comments.parse(args);
      return {
        kind: 'comment',
        content,
        internal: isInternal ?? false,
        permissions: [...permissions, entity + ':update'],
      };
    }
    case 'send_notification': {
      const { message, recipientIds } = notification.parse(args);
      return {
        kind: 'notify',
        message,
        recipients: [...new Set(recipientIds)],
        permissions: [...permissions, 'workflows:write'],
      };
    }
    case 'escalate': {
      if (type !== 'issue') throw new BadRequestError('Escalation is available for issues.');
      return {
        kind: 'escalate',
        level: escalation.parse(args).escalationLevel,
        permissions: [...permissions, 'issues:update'],
      };
    }
    default:
      throw new BadRequestError(`Unsupported workflow action: ${action.action_type} is not available for ${type} records.`);
  }
}

export function validateWorkflowDefinition(
  type: WorkflowEntityType,
  conditions: WorkflowCondition[],
  actions: WorkflowAction[],
  permits?: (right: string) => boolean,
) {
  if (!Array.isArray(conditions) || !Array.isArray(actions))
    throw new BadRequestError('Workflow conditions and actions must be lists.');
  const fields = new Set(workflowFields(type).map((field) => field.field));
  // Preserve the legacy category alias in conditions.
  if (fields.has('category_id')) fields.add('category');
  if (conditions.some((condition) => !fields.has(condition.field)))
    throw new BadRequestError('Choose a supported condition field on this record type.');
  if (actions.length < 1 || actions.length > 32 || conditions.length > 32)
    throw new BadRequestError('Use 1 to 32 actions and up to 32 conditions.');
  for (const action of actions) {
    const plan = planWorkflowAction(type, action);
    if (permits && plan.permissions.some((right) => !permits(right)))
      throw new ForbiddenError('You lack a permission required by this workflow action.');
  }
}

export function workflowActionTypes(
  type: WorkflowEntityType,
  permits: (right: string) => boolean = () => true,
) {
  const actions = [
    ['set_field', 'Set Field', 'Edit a supported record field.'],
    ['change_status', 'Change Status', 'Use a permitted lifecycle transition.'],
    ['assign_to_user', 'Assign to User', 'Assign an active workspace user.'],
    ['assign_to_group', 'Assign to Group', 'Assign a workspace group.'],
    ['assign_within_group', 'Assign Within Group', 'Share records among available group members.'],
    ['add_comment', 'Add Comment', 'Add a record comment.'],
    ['send_notification', 'Send Notification', 'Notify selected workspace users in-app.'],
  ];
  if (type !== 'change') actions.push(['change_priority', 'Change Priority', 'Update the record priority.']);
  if (type === 'issue')
    actions.push(['escalate', 'Escalate', 'Raise the priority and escalate through the on-call policy.']);
  const record = workflowEntities[type],
    assignment = ENTITY_DEFS[record].assignAction;
  if (!permits(record + ':read')) return [];
  return actions
    .filter(([kind]) => {
      if (kind === 'set_field') return workflowFields(type, permits).some((field) => field.writable);
      if (kind === 'send_notification') return permits('workflows:write');
      return permits(record + ':' + (kind.startsWith('assign_') ? assignment : 'update'));
    })
    .map(([action_type, label, description]) => ({ action_type, label, description }));
}
