import type { Pool } from 'pg';
import type { IssueStatus } from '../types/index.js';
import { BadRequestError, ConflictError } from '../utils/errors.js';

const transitions: Record<string, readonly string[]> = {
  new: ['assigned', 'in_progress', 'closed'],
  assigned: ['in_progress', 'pending', 'resolved', 'closed'],
  in_progress: ['pending', 'resolved', 'closed'],
  pending: ['in_progress', 'resolved', 'closed'],
  resolved: ['closed', 'in_progress'],
  closed: ['in_progress'],
  cancelled: ['in_progress'],
};

export function checkIssueTransition(from: string, to: string) {
  if (!transitions[from]?.includes(to))
    throw new BadRequestError(`Cannot transition from '${from}' to '${to}'`);
}

export interface IssueTransitionOptions {
  reason?: string;
  resolutionCode?: string;
  assignment?: {
    user: string | null;
    group: string | null;
    previousUser: string | null;
    previousGroup: string | null;
  };
}

/** Commit milestones and history only when the record still has the status the caller checked. */
export async function applyIssueTransition(
  db: Pick<Pool, 'query'>,
  schema: string,
  targets: { id: string; status: string }[],
  to: IssueStatus,
  actor: string | null,
  options: IssueTransitionOptions = {},
  now = new Date(),
) {
  if (!targets.length) return 0;
  // Milestones and SLA accounting use the same application clock. updated_at is the DB write clock.
  const values: unknown[] = [
    targets.map((t) => t.id),
    targets.map((t) => t.status),
    to,
    actor,
    options.reason ?? null,
    now,
  ];
  const fields = [
    'status = $3::varchar',
    "updated_at = GREATEST(clock_timestamp(), i.updated_at + interval '1 millisecond')",
  ];
  let guard = '';
  if (options.assignment) {
    const { user, group, previousUser, previousGroup } = options.assignment;
    values.push(user, group, previousUser ?? null, previousGroup ?? null);
    fields.push(
      'assigned_to = $7::uuid',
      'assigned_group = $8::uuid',
      'first_response_at = CASE WHEN $7::uuid IS NOT NULL THEN COALESCE(i.first_response_at, $6::timestamptz) ELSE i.first_response_at END',
      'time_to_first_response = CASE WHEN $7::uuid IS NOT NULL AND i.first_response_at IS NULL THEN GREATEST(0, EXTRACT(EPOCH FROM ($6::timestamptz - i.created_at))/60) ELSE i.time_to_first_response END',
    );
    guard =
      ' AND i.assigned_to IS NOT DISTINCT FROM $9::uuid AND i.assigned_group IS NOT DISTINCT FROM $10::uuid';
  } else if (to === 'resolved') {
    fields.push(
      'resolved_at = $6::timestamptz',
      'resolved_by = $4::uuid',
      'time_to_resolution = GREATEST(0, EXTRACT(EPOCH FROM ($6::timestamptz - i.created_at))/60)',
    );
    if (options.resolutionCode !== undefined) {
      values.push(options.resolutionCode);
      fields.push('resolution_code = $7::varchar', 'resolution_notes = $5::text');
    }
  } else if (to === 'closed') {
    fields.push('closed_at = $6::timestamptz', 'closed_by = $4::uuid');
  } else if (to === 'in_progress') {
    for (const field of [
      'resolved_at',
      'resolved_by',
      'resolution_code',
      'resolution_notes',
      'time_to_resolution',
      'closed_at',
      'closed_by',
    ]) {
      fields.push(
        `${field} = CASE WHEN previous.status IN ('closed','resolved','cancelled') THEN NULL ELSE i.${field} END`,
      );
    }
  }
  const result = await db.query(
    `WITH previous(id,status) AS (SELECT * FROM unnest($1::uuid[], $2::text[])),
     changed AS (
       UPDATE ${schema}.issues AS i SET ${fields.join(', ')} FROM previous
       WHERE i.id = previous.id AND i.status = previous.status${guard} RETURNING i.id, previous.status
     ), recorded AS (
       INSERT INTO ${schema}.issue_status_history(issue_id, from_status, to_status, changed_by, reason, created_at)
       SELECT id, status, $3::varchar, $4::uuid, $5::text, $6::timestamptz FROM changed WHERE status <> $3::varchar
     ) SELECT id FROM changed`,
    values,
  );
  if (result.rowCount !== targets.length)
    throw new ConflictError('Issue status or assignment changed. Reload and try again.');
  return targets.length;
}
