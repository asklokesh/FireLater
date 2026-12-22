import type { Pool } from 'pg';
import type { ProblemStatus } from '../types/index.js';
import { BadRequestError, ConflictError } from '../utils/errors.js';

const transitions: Record<ProblemStatus, ProblemStatus[]> = {
  new: ['assigned', 'investigating', 'closed'],
  assigned: ['investigating', 'closed'],
  investigating: ['root_cause_identified', 'closed'],
  root_cause_identified: ['known_error', 'resolved', 'investigating'],
  known_error: ['resolved', 'closed'],
  resolved: ['closed', 'investigating'],
  closed: ['investigating'],
};

export interface ProblemState {
  id: string;
  status: ProblemStatus;
  root_cause?: string | null;
  root_cause_identified_at?: Date | null;
  assigned_to?: string | null;
}

export async function applyProblemTransition(
  db: Pick<Pool, 'query'>,
  schema: string,
  current: ProblemState,
  destination: ProblemStatus,
  actor: string | null,
  reason?: string,
  assignee?: string,
) {
  if (assignee === undefined && !transitions[current.status]?.includes(destination)) {
    throw new BadRequestError(
      `Cannot transition problem from '${current.status}' to '${destination}'. Allowed transitions: ${(transitions[current.status] ?? []).join(', ')}`,
    );
  }
  const fields = ['status = $3::varchar', 'updated_at = NOW()'];
  const params: unknown[] = [current.id, current.status, destination, actor, reason ?? null];
  let guard = '';
  if (assignee !== undefined) {
    fields.push('assigned_to = $6::uuid');
    params.push(assignee, current.assigned_to ?? null);
    guard = ' AND assigned_to IS NOT DISTINCT FROM $7::uuid';
  } else if (['resolved', 'closed', 'known_error', 'root_cause_identified'].includes(destination)) {
    if (!current.root_cause_identified_at)
      throw new BadRequestError('Identify the root cause before changing to this status.');
    if (!current.root_cause?.trim())
      throw new BadRequestError('Root cause description is required before changing to this status.');
    guard = " AND root_cause_identified_at IS NOT NULL AND btrim(root_cause) <> ''";
    if (destination === 'resolved') fields.push('resolved_at = NOW()', 'resolved_by = $4::uuid');
    if (destination === 'closed') fields.push('closed_at = NOW()', 'closed_by = $4::uuid');
    if (destination === 'known_error')
      fields.push('is_known_error = true', 'known_error_since = COALESCE(known_error_since, NOW())');
  } else if (destination === 'investigating' && ['resolved', 'closed'].includes(current.status)) {
    fields.push(
      'resolved_at = NULL',
      'resolved_by = NULL',
      'closed_at = NULL',
      'closed_by = NULL',
      'closure_code = NULL',
    );
  }
  const result = await db.query(
    `WITH changed AS (
       UPDATE ${schema}.problems SET ${fields.join(', ')} WHERE id = $1 AND status = $2::varchar${guard} RETURNING *
     ), recorded AS (
       INSERT INTO ${schema}.problem_status_history (problem_id, from_status, to_status, changed_by, reason)
       SELECT id, $2::varchar, $3::varchar, $4::uuid, $5::text FROM changed WHERE $2::varchar <> $3::varchar
     ) SELECT * FROM changed`,
    params,
  );
  if (!result.rows.length) throw new ConflictError('The problem changed. Reload and try again.');
  return result.rows[0];
}
