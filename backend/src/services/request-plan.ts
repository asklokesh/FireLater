// ============================================
// REQUEST PLAN
// ============================================
// The approval steps and fulfillment tasks of a catalog request. The plan is
// copied onto the request at submission, so editing the catalog item does not
// change requests in flight. Approval rows exist only for the active step.
// Every function here runs inside the caller's transaction.

import type { PoolClient } from 'pg';
import { BadRequestError } from '../utils/errors.js';

type Client = Pick<PoolClient, 'query'>;

export type ApproverType = 'user' | 'group' | 'manager';
export type ApprovalMode = 'any' | 'all';
export const conditionOperators = [
  'equals', 'not_equals', 'contains', 'greater_than', 'greater_or_equal', 'less_than', 'less_or_equal',
] as const;
export type ConditionOperator = (typeof conditionOperators)[number];

export interface StepCondition {
  source: 'field' | 'cost';
  field?: string;
  operator: ConditionOperator;
  value: string | number | boolean;
}

export type StepState = 'upcoming' | 'active' | 'approved' | 'rejected' | 'skipped' | 'cancelled';

export interface PlanStep {
  stepNumber: number;
  name: string;
  approverType: ApproverType;
  approverUserId: string | null;
  approverGroupId: string | null;
  mode: ApprovalMode;
  condition: StepCondition | null;
  state: StepState;
  skipReason?: string;
  /** The named approver could not be resolved, so the fallback group decides. */
  fallback?: boolean;
  completedAt?: string;
}

export interface PlanTask {
  key: string;
  name: string;
  description: string | null;
  groupId: string | null;
  dueOffsetDays: number | null;
  required: boolean;
  dependsOn: string[];
}

export interface RequestPlan {
  steps: PlanStep[];
  tasks: PlanTask[];
  /** The catalog item's override of the tenant fallback group. */
  fallbackGroupId: string | null;
}

export interface ApprovalTarget {
  approverId?: string | null;
  approverGroupId?: string | null;
}

export function eligibleApprover(schema: string) {
  return `u.status='active' AND EXISTS (SELECT 1 FROM ${schema}.user_roles ur
    JOIN ${schema}.roles r ON r.id=ur.role_id LEFT JOIN ${schema}.role_permissions rp ON rp.role_id=r.id
    LEFT JOIN ${schema}.permissions p ON p.id=rp.permission_id
    WHERE ur.user_id=u.id AND (r.name='admin' OR (p.resource='approvals' AND p.action='approve')))`;
}

// ============================================
// CONDITIONS
// ============================================

const isBlank = (value: unknown) => value === undefined || value === null || value === '';

function sameValue(actual: unknown, expected: string | number | boolean): boolean {
  if (isBlank(actual)) return false;
  if (typeof expected === 'number') return Number(actual) === expected;
  return String(actual) === String(expected);
}

export function evaluateCondition(condition: StepCondition, formData: Record<string, unknown>, cost: unknown): boolean {
  const actual = condition.source === 'cost' ? Number(cost ?? 0) : formData[condition.field ?? ''];
  const values = Array.isArray(actual) ? actual : [actual];
  switch (condition.operator) {
    case 'equals':
      return values.some((v) => sameValue(v, condition.value));
    case 'not_equals':
      return !values.some((v) => sameValue(v, condition.value));
    case 'contains':
      return Array.isArray(actual)
        ? values.some((v) => sameValue(v, condition.value))
        : !isBlank(actual) && String(actual).toLowerCase().includes(String(condition.value).toLowerCase());
    default: {
      const left = isBlank(actual) ? NaN : Number(actual);
      const right = Number(condition.value);
      if (Number.isNaN(left) || Number.isNaN(right)) return false;
      if (condition.operator === 'greater_than') return left > right;
      if (condition.operator === 'greater_or_equal') return left >= right;
      if (condition.operator === 'less_than') return left < right;
      return left <= right;
    }
  }
}

export function describeCondition(condition: StepCondition): string {
  const subject = condition.source === 'cost' ? 'cost' : condition.field;
  return `${subject} ${condition.operator.replace(/_/g, ' ')} ${String(condition.value)}`;
}

// ============================================
// BUILDING THE PLAN
// ============================================

interface StepRow {
  step_number: number;
  name: string;
  approver_type: ApproverType;
  approver_user_id: string | null;
  approver_group_id: string | null;
  mode: ApprovalMode;
  condition: StepCondition | null;
}

interface TaskRow {
  task_key: string;
  name: string;
  description: string | null;
  group_id: string | null;
  due_offset_days: number | null;
  required: boolean;
  depends_on: string[] | null;
}

export interface PlanSource {
  approval_required?: boolean;
  approval_group_id?: string | null;
  fallback_group_id?: string | null;
  price?: unknown;
  approval_steps?: StepRow[] | null;
  task_plan?: TaskRow[] | null;
  form_schema?: { fields?: { name: string; label: string; required?: boolean }[] } | null;
}

/** Copy the item's plan and decide which conditional steps apply. */
export function buildPlan(item: PlanSource, formData: Record<string, unknown>): RequestPlan | null {
  let rows: StepRow[] = [];
  if (item.approval_required) {
    rows = item.approval_steps ?? [];
    // An item that only names an approval group is a one-step plan.
    if (!rows.length && item.approval_group_id) {
      rows = [{ step_number: 1, name: 'Approval', approver_type: 'group', approver_user_id: null,
        approver_group_id: item.approval_group_id, mode: 'any', condition: null }];
    }
    // No approver is configured at all: only the fallback group can decide.
    if (!rows.length) {
      rows = [{ step_number: 1, name: 'Approval', approver_type: 'group', approver_user_id: null,
        approver_group_id: null, mode: 'any', condition: null }];
    }
  }

  // A required answer that decides a step cannot be left out to get the step skipped.
  for (const { condition } of rows) {
    if (condition?.source !== 'field') continue;
    const field = item.form_schema?.fields?.find((f) => f.name === condition.field);
    if (field?.required && isBlank(formData[field.name])) throw new BadRequestError(`${field.label} is required.`);
  }

  const steps = [...rows].sort((a, b) => a.step_number - b.step_number).map((row): PlanStep => {
    const applies = !row.condition || evaluateCondition(row.condition, formData, item.price);
    return {
      stepNumber: row.step_number,
      name: row.name,
      approverType: row.approver_type,
      approverUserId: row.approver_user_id,
      approverGroupId: row.approver_group_id,
      mode: row.mode,
      condition: row.condition,
      state: applies ? 'upcoming' : 'skipped',
      ...(applies ? {} : { skipReason: `Condition not met: ${describeCondition(row.condition!)}` }),
    };
  });
  const tasks = (item.task_plan ?? []).map((row): PlanTask => ({
    key: row.task_key,
    name: row.name,
    description: row.description,
    groupId: row.group_id,
    dueOffsetDays: row.due_offset_days,
    required: row.required,
    dependsOn: row.depends_on ?? [],
  }));

  if (!steps.length && !tasks.length) return null;
  return { steps, tasks, fallbackGroupId: item.fallback_group_id ?? null };
}

// ============================================
// RESOLVING APPROVERS
// ============================================

async function fallbackGroup(client: Client, tenantSlug: string, plan: RequestPlan): Promise<string | null> {
  if (plan.fallbackGroupId) return plan.fallbackGroupId;
  const result = await client.query(
    `SELECT settings->'approvals'->>'fallbackGroupId' AS id FROM tenants WHERE slug = $1`,
    [tenantSlug]
  );
  return result?.rows?.[0]?.id ?? null;
}

const eligibleMember = (schema: string, group: string) => `EXISTS (SELECT 1 FROM ${schema}.group_members gm
  JOIN ${schema}.users u ON u.id=gm.user_id WHERE gm.group_id=${group} AND ${eligibleApprover(schema)})`;

/** Can the person or group named on the step decide it right now? */
async function namedApproverResolves(client: Client, schema: string, step: PlanStep): Promise<boolean> {
  if (step.approverType === 'group') {
    if (!step.approverGroupId) return false;
    const result = await client.query(
      `SELECT 1 FROM ${schema}.groups g WHERE g.id=$1 AND ${eligibleMember(schema, 'g.id')}`,
      [step.approverGroupId]
    );
    return result.rows.length > 0;
  }
  if (!step.approverUserId) return false;
  const result = await client.query(
    `SELECT 1 FROM ${schema}.users u WHERE u.id=$1 AND ${eligibleApprover(schema)}`,
    [step.approverUserId]
  );
  return result.rows.length > 0;
}

async function groupExists(client: Client, schema: string, groupId: string | null): Promise<boolean> {
  if (!groupId) return false;
  const result = await client.query(`SELECT 1 FROM ${schema}.groups WHERE id=$1`, [groupId]);
  return result.rows.length > 0;
}

const unresolved = (step: PlanStep) => new BadRequestError(
  `No one can approve the step "${step.name}". Ask an administrator to set a fallback approval group.`
);

/**
 * At submission, every step after the first one must have someone to go to.
 * (The first step is checked when it is activated, right away.)
 */
export async function resolveLaterSteps(
  client: Client, schema: string, tenantSlug: string, plan: RequestPlan
): Promise<void> {
  const pending = plan.steps.filter((s) => s.state === 'upcoming').slice(1);
  for (const step of pending) {
    if (await namedApproverResolves(client, schema, step)) continue;
    if (await groupExists(client, schema, await fallbackGroup(client, tenantSlug, plan))) {
      step.fallback = true;
      continue;
    }
    if (step.approverType === 'group' && await groupExists(client, schema, step.approverGroupId)) continue;
    throw unresolved(step);
  }
}

// ============================================
// ACTIVATING A STEP
// ============================================

async function insertGroupRow(client: Client, schema: string, requestId: string, step: number, groupId: string,
  needsMember: boolean): Promise<boolean> {
  const result = await client.query(
    `INSERT INTO ${schema}.request_approvals (request_id, step_number, approver_group_id, status)
     SELECT $1::uuid, $2::int, g.id, 'pending' FROM ${schema}.groups g
      WHERE g.id=$3 ${needsMember ? `AND ${eligibleMember(schema, 'g.id')}` : ''}
     RETURNING id`,
    [requestId, step, groupId]
  );
  return result?.rowCount !== 0;
}

/** Create the approval rows of one step and return who has to be told. */
async function activateStep(
  client: Client, schema: string, tenantSlug: string, requestId: string, plan: RequestPlan, step: PlanStep
): Promise<ApprovalTarget[]> {
  step.state = 'active';
  const number = step.stepNumber;

  if (!step.fallback) {
    if (step.approverType !== 'group') {
      if (step.approverUserId) {
        const result = await client.query(
          `INSERT INTO ${schema}.request_approvals (request_id, step_number, approver_id, status)
           SELECT $1::uuid, $2::int, u.id, 'pending' FROM ${schema}.users u
            WHERE u.id=$3 AND ${eligibleApprover(schema)}
           RETURNING id`,
          [requestId, number, step.approverUserId]
        );
        if (result?.rowCount !== 0) return [{ approverId: step.approverUserId }];
      }
    } else if (step.approverGroupId && step.mode === 'all') {
      // "All" waits for everyone who can approve in the group now.
      const result = await client.query(
        `INSERT INTO ${schema}.request_approvals (request_id, step_number, approver_group_id, approver_id, status)
         SELECT $1::uuid, $2::int, gm.group_id, u.id, 'pending'
           FROM ${schema}.group_members gm JOIN ${schema}.users u ON u.id=gm.user_id
          WHERE gm.group_id=$3 AND ${eligibleApprover(schema)}
         RETURNING approver_id`,
        [requestId, number, step.approverGroupId]
      );
      if (result?.rowCount !== 0) {
        return (result?.rows ?? []).map((row: { approver_id: string }) => ({ approverId: row.approver_id }));
      }
    } else if (step.approverGroupId) {
      if (await insertGroupRow(client, schema, requestId, number, step.approverGroupId, true)) {
        return [{ approverGroupId: step.approverGroupId }];
      }
    }
  }

  const fallback = await fallbackGroup(client, tenantSlug, plan);
  if (fallback && await insertGroupRow(client, schema, requestId, number, fallback, true)) {
    step.fallback = true;
    return [{ approverGroupId: fallback }];
  }
  // A group with no eligible member yet keeps the step: members can be added later.
  if (step.approverType === 'group' && step.approverGroupId
    && await insertGroupRow(client, schema, requestId, number, step.approverGroupId, false)) {
    return [{ approverGroupId: step.approverGroupId }];
  }
  if (fallback && await insertGroupRow(client, schema, requestId, number, fallback, false)) {
    step.fallback = true;
    return [{ approverGroupId: fallback }];
  }
  throw unresolved(step);
}

/** Activate the next step that applies. `done` means there is none left. */
export async function activateNextStep(
  client: Client, schema: string, tenantSlug: string, requestId: string, plan: RequestPlan
): Promise<{ done: boolean; targets: ApprovalTarget[] }> {
  const next = plan.steps.find((s) => s.state === 'upcoming');
  if (!next) return { done: true, targets: [] };
  return { done: false, targets: await activateStep(client, schema, tenantSlug, requestId, plan, next) };
}

/** Steps that can no longer happen once a request is rejected or cancelled. */
export function closeSteps(plan: RequestPlan): void {
  for (const step of plan.steps) {
    if (step.state === 'upcoming' || step.state === 'active') step.state = 'cancelled';
  }
}

export async function savePlan(client: Client, schema: string, requestId: string, plan: RequestPlan): Promise<void> {
  await client.query(`UPDATE ${schema}.service_requests SET plan=$1 WHERE id=$2`, [JSON.stringify(plan), requestId]);
}

// ============================================
// TASKS
// ============================================

/** Open every waiting task whose predecessors are all completed. */
export async function openReadyTasks(client: Client, schema: string, requestId: string): Promise<void> {
  await client.query(
    `UPDATE ${schema}.request_tasks t SET status='open', opened_at=now(), updated_at=now(),
       due_date = CASE WHEN t.due_offset_days IS NULL THEN NULL
                       ELSE now() + make_interval(days => t.due_offset_days) END
     WHERE t.request_id=$1 AND t.status='waiting' AND NOT EXISTS (
       SELECT 1 FROM ${schema}.request_tasks d
        WHERE d.request_id=t.request_id AND d.task_key = ANY(t.depends_on) AND d.status <> 'completed')`,
    [requestId]
  );
}

export async function createTasks(client: Client, schema: string, requestId: string, plan: RequestPlan): Promise<void> {
  if (!plan.tasks.length) return;
  for (const [index, task] of plan.tasks.entries()) {
    await client.query(
      `INSERT INTO ${schema}.request_tasks
         (request_id, task_key, name, description, group_id, due_offset_days, required, depends_on, sort_order)
       VALUES ($1, $2, $3, $4, (SELECT id FROM ${schema}.groups WHERE id=$5), $6, $7, $8, $9)`,
      [requestId, task.key, task.name, task.description, task.groupId, task.dueOffsetDays, task.required,
        task.dependsOn, index]
    );
  }
  await openReadyTasks(client, schema, requestId);
}
