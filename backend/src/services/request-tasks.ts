// ============================================
// REQUEST TASKS AND PROGRESS
// ============================================

import type { PoolClient } from 'pg';
import { pool } from '../config/database.js';
import { tenantService } from './tenant.js';
import { invalidateOperationalData } from './operations-cache.js';
import { emitTicketEvents, statusChange } from './ticket-events.js';
import { openReadyTasks, type PlanStep, type RequestPlan } from './request-plan.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../utils/errors.js';

export interface TaskActor {
  userId: string;
  isAdmin: boolean;
}

interface TaskRecord {
  id: string;
  request_id: string;
  status: string;
  group_id: string | null;
  assigned_to: string | null;
  member: boolean;
}

type TaskAction = { action: 'start' } | { action: 'complete'; notes?: string } | { action: 'assign'; assignedTo: string };

const taskColumns = (schema: string) => `t.id, t.request_id, t.task_key, t.name, t.description, t.group_id,
  g.name AS group_name, t.required, t.depends_on, t.status, t.assigned_to, u.name AS assigned_to_name,
  t.due_date, t.opened_at, t.started_at, t.completed_at, cu.name AS completed_by_name, t.notes
  FROM ${schema}.request_tasks t
  LEFT JOIN ${schema}.groups g ON g.id = t.group_id
  LEFT JOIN ${schema}.users u ON u.id = t.assigned_to
  LEFT JOIN ${schema}.users cu ON cu.id = t.completed_by`;

export class RequestTaskService {
  /**
   * Open work assigned to the user, plus unassigned work of their groups. Admins
   * also see tasks whose group was deleted, which nobody else would be shown.
   */
  async listMine(tenantSlug: string, userId: string, isAdmin = false): Promise<unknown[]> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const result = await pool.query(
      `SELECT sr.request_number, sr.priority, ci.name AS catalog_item_name, rf.name AS requested_for_name, ${taskColumns(schema)}
       JOIN ${schema}.service_requests sr ON sr.id = t.request_id
       LEFT JOIN ${schema}.catalog_items ci ON ci.id = sr.catalog_item_id
       LEFT JOIN ${schema}.users rf ON rf.id = sr.requested_for_id
       WHERE t.status IN ('open', 'in_progress') AND (t.assigned_to = $1 OR (t.assigned_to IS NULL AND EXISTS (
         SELECT 1 FROM ${schema}.group_members gm WHERE gm.group_id = t.group_id AND gm.user_id = $1))
         OR ($2::boolean AND t.assigned_to IS NULL AND t.group_id IS NULL))
       ORDER BY t.due_date NULLS LAST, t.opened_at, t.id`,
      [userId, isAdmin]
    );
    return result.rows;
  }

  /** The people a task may be assigned to: its group, or any active user without one. */
  async listAssignees(tenantSlug: string, taskId: string): Promise<unknown[]> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const task = await pool.query(`SELECT group_id FROM ${schema}.request_tasks WHERE id = $1`, [taskId]);
    if (!task.rows.length) throw new NotFoundError('Task', taskId);
    const result = await pool.query(
      `SELECT u.id, u.name, u.email FROM ${schema}.users u
       WHERE u.status = 'active' AND ($1::uuid IS NULL OR EXISTS (
         SELECT 1 FROM ${schema}.group_members gm WHERE gm.group_id = $1 AND gm.user_id = u.id))
       ORDER BY u.name, u.id LIMIT 200`,
      [task.rows[0].group_id]
    );
    return result.rows;
  }

  async act(tenantSlug: string, taskId: string, actor: TaskActor, change: TaskAction): Promise<unknown> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const client = await pool.connect();
    let requestId: string;
    let moved: { from: string; to: string };
    try {
      await client.query('BEGIN');
      const found = await client.query(`SELECT request_id FROM ${schema}.request_tasks WHERE id = $1`, [taskId]);
      if (!found.rows.length) throw new NotFoundError('Task', taskId);
      requestId = found.rows[0].request_id;
      // The request row is locked first, so two tasks finishing together cannot both miss the other.
      const request = await client.query(
        `SELECT status FROM ${schema}.service_requests WHERE id = $1 FOR UPDATE`, [requestId]);
      const locked = await client.query(
        `SELECT t.id, t.request_id, t.status, t.group_id, t.assigned_to, EXISTS (
           SELECT 1 FROM ${schema}.group_members gm WHERE gm.group_id = t.group_id AND gm.user_id = $2) AS member
         FROM ${schema}.request_tasks t WHERE t.id = $1 FOR UPDATE OF t`, [taskId, actor.userId]);
      const task = locked.rows[0] as TaskRecord;
      this.authorize(task, actor, change.action);
      if (!['open', 'in_progress'].includes(task.status)) {
        throw new BadRequestError(`This task is ${task.status.replace('_', ' ')}.`);
      }
      moved = { from: request.rows[0].status, to: request.rows[0].status };

      if (change.action === 'assign') {
        await this.assign(client, schema, task, change.assignedTo);
      } else {
        if (change.action === 'start') {
          if (task.status !== 'open') throw new BadRequestError('This task has already been started.');
          await client.query(
            `UPDATE ${schema}.request_tasks SET status = 'in_progress', started_at = now(), updated_at = now(),
               assigned_to = COALESCE(assigned_to, $2) WHERE id = $1`, [taskId, actor.userId]);
        } else {
          await client.query(
            `UPDATE ${schema}.request_tasks SET status = 'completed', completed_at = now(), completed_by = $2,
               assigned_to = COALESCE(assigned_to, $2), notes = $3, updated_at = now() WHERE id = $1`,
            [taskId, actor.userId, change.notes ?? null]);
          await openReadyTasks(client, schema, requestId);
        }
        moved.to = await this.advanceRequest(client, schema, requestId, moved.from, actor.userId);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    emitTicketEvents(tenantSlug, actor.userId, [statusChange('request', requestId, moved.from, moved.to)]);
    await invalidateOperationalData(tenantSlug, 'requests');
    const result = await pool.query(`SELECT ${taskColumns(schema)} WHERE t.id = $1`, [taskId]);
    return result.rows[0];
  }

  /** An assigned task belongs to its assignee; an unassigned one to its group. Admins may act on any. */
  private authorize(task: TaskRecord, actor: TaskActor, action: TaskAction['action']): void {
    if (actor.isAdmin || task.assigned_to === actor.userId) return;
    const groupMay = task.group_id === null || task.member;
    if (groupMay && (action === 'assign' || task.assigned_to === null)) return;
    throw new ForbiddenError('This task belongs to another person or group.');
  }

  private async assign(client: PoolClient, schema: string, task: TaskRecord, assignedTo: string): Promise<void> {
    const user = await client.query(
      `SELECT 1 FROM ${schema}.users u WHERE u.id = $1 AND u.status = 'active' AND ($2::uuid IS NULL OR EXISTS (
         SELECT 1 FROM ${schema}.group_members gm WHERE gm.group_id = $2 AND gm.user_id = u.id))`,
      [assignedTo, task.group_id]);
    if (!user.rows.length) throw new BadRequestError('Choose an active member of the task group.');
    await client.query(
      `UPDATE ${schema}.request_tasks SET assigned_to = $2, updated_at = now() WHERE id = $1`, [task.id, assignedTo]);
  }

  /** Work starts the request; its last required task completes it. */
  private async advanceRequest(client: PoolClient, schema: string, requestId: string, from: string,
    actor: string): Promise<string> {
    if (!['submitted', 'approved', 'in_progress'].includes(from)) {
      throw new BadRequestError(`Tasks of a ${from.replace('_', ' ')} request cannot be worked.`);
    }
    const remaining = await client.query(
      `SELECT 1 FROM ${schema}.request_tasks WHERE request_id = $1 AND required AND status <> 'completed' LIMIT 1`,
      [requestId]);
    const to = remaining.rows.length ? 'in_progress' : 'completed';
    if (to === from) return from;
    if (to === 'completed') {
      await client.query(
        `UPDATE ${schema}.request_tasks SET status = 'cancelled', updated_at = now()
          WHERE request_id = $1 AND status IN ('waiting', 'open', 'in_progress')`, [requestId]);
      await client.query(
        `UPDATE ${schema}.service_requests SET status = 'completed', completed_at = now(), completed_by = $2,
           updated_at = now() WHERE id = $1`, [requestId, actor]);
    } else {
      await client.query(
        `UPDATE ${schema}.service_requests SET status = 'in_progress', updated_at = now() WHERE id = $1`, [requestId]);
    }
    await client.query(
      `INSERT INTO ${schema}.request_status_history (request_id, from_status, to_status, changed_by, reason)
       VALUES ($1, $2, $3, $4, $5)`,
      [requestId, from, to, actor, to === 'completed' ? 'All required tasks completed' : 'Task work started']);
    return to;
  }

  /** The completed, current and upcoming approval steps and tasks of one request. */
  async getProgress(tenantSlug: string, requestId: string) {
    const schema = tenantService.getSchemaName(tenantSlug);
    const found = await pool.query(`SELECT status, plan FROM ${schema}.service_requests WHERE id = $1`, [requestId]);
    if (!found.rows.length) throw new NotFoundError('Service request', requestId);
    const plan = found.rows[0].plan as RequestPlan | null;
    const [approvalResult, taskResult] = await Promise.all([
      pool.query(
        `SELECT ra.step_number, ra.status, ra.decided_at, ra.delegated_at, u.name AS approver_name,
                g.name AS approver_group_name, du.name AS delegated_to_name
         FROM ${schema}.request_approvals ra
         LEFT JOIN ${schema}.users u ON u.id = ra.approver_id
         LEFT JOIN ${schema}.groups g ON g.id = ra.approver_group_id
         LEFT JOIN ${schema}.users du ON du.id = ra.delegated_to
         WHERE ra.request_id = $1 ORDER BY ra.step_number, ra.created_at, ra.id`,
        [requestId]
      ),
      pool.query(`SELECT ${taskColumns(schema)} WHERE t.request_id = $1 ORDER BY t.sort_order, t.id`, [requestId]),
    ]);
    const approvals = approvalResult.rows;
    const planSteps = plan?.steps ?? [];
    const planTasks = plan?.tasks ?? [];
    const names = await pool.query(
      `SELECT id, name FROM ${schema}.users WHERE id = ANY($1::uuid[])
       UNION ALL SELECT id, name FROM ${schema}.groups WHERE id = ANY($2::uuid[])`,
      [
        planSteps.map((s) => s.approverUserId).filter(Boolean),
        [...planSteps.map((s) => s.approverGroupId), ...planTasks.map((t) => t.groupId)].filter(Boolean),
      ]
    );
    const nameOf = new Map<string, string>(names.rows.map((r: { id: string; name: string }) => [r.id, r.name]));

    const stepStates: Record<PlanStep['state'], string> = {
      approved: 'completed', active: 'current', upcoming: 'upcoming',
      skipped: 'skipped', rejected: 'rejected', cancelled: 'cancelled',
    };
    const approverOf = (step: PlanStep) => {
      if (step.approverType === 'manager') {
        return `Requester's manager${step.approverUserId ? ` (${nameOf.get(step.approverUserId) ?? 'unknown'})` : ''}`;
      }
      const id = step.approverType === 'group' ? step.approverGroupId : step.approverUserId;
      return (id && nameOf.get(id)) || 'No approver';
    };
    const inStep = (number: number) => approvals.filter((a) => a.step_number === number);

    // Requests from before plans existed only have their approval rows.
    const legacySteps = () => [...new Set(approvals.map((a) => a.step_number as number))].map((number) => {
      const rows = inStep(number);
      const state = rows.some((a) => a.status === 'rejected') ? 'rejected'
        : rows.some((a) => a.status === 'pending') ? 'current'
          : rows.some((a) => a.status === 'approved') ? 'completed' : 'cancelled';
      return { stepNumber: number, name: 'Approval', mode: 'all', state, approver: null, fallback: false,
        skipReason: null, approvals: rows };
    });

    const steps = plan ? planSteps.map((step) => ({
      stepNumber: step.stepNumber,
      name: step.name,
      mode: step.mode,
      state: stepStates[step.state],
      approver: approverOf(step),
      fallback: step.fallback === true,
      skipReason: step.skipReason ?? null,
      approvals: inStep(step.stepNumber),
    })) : legacySteps();

    // Tasks are created when approval finishes; until then they are only planned.
    const ended = ['rejected', 'cancelled'].includes(found.rows[0].status);
    const taskStates: Record<string, string> = {
      completed: 'completed', open: 'current', in_progress: 'current', waiting: 'upcoming', cancelled: 'cancelled',
    };
    const tasks = taskResult.rows.length
      ? taskResult.rows.map((task) => ({ ...task, state: taskStates[task.status as string] }))
      : planTasks.map((task) => ({
        id: null, task_key: task.key, name: task.name, required: task.required, depends_on: task.dependsOn,
        group_name: (task.groupId && nameOf.get(task.groupId)) || null, status: 'planned',
        state: ended ? 'cancelled' : 'upcoming', assigned_to_name: null, due_date: null,
      }));

    return { steps, tasks };
  }
}

export const requestTaskService = new RequestTaskService();
