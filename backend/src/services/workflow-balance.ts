import type { PoolClient } from 'pg';
import { readOncallCoverage } from './oncall-coverage.js';

export type BalanceStrategy = 'round_robin' | 'least_open';

export interface BalanceChoice {
  userId: string | null;
  /** What happened, for the execution log and the ticket history. */
  note: string;
}

/** A ticket counts against a person until it reaches one of these states. */
const OPEN_WORK = [
  { table: 'issues', column: 'assigned_to', done: ['resolved', 'closed'] },
  { table: 'problems', column: 'assigned_to', done: ['resolved', 'closed'] },
  {
    table: 'change_requests',
    column: 'implementer_id',
    done: ['completed', 'failed', 'rejected', 'rolled_back', 'cancelled', 'closed'],
  },
  { table: 'service_requests', column: 'assigned_to', done: ['completed', 'cancelled', 'rejected', 'closed'] },
];

async function onCallUsers(db: PoolClient, schema: string, groupId: string): Promise<Set<string>> {
  const schedules = new Set(
    (await db.query(`SELECT id FROM ${schema}.oncall_schedules WHERE group_id=$1 AND is_active`, [groupId])).rows.map(
      (row) => row.id,
    ),
  );
  if (!schedules.size) return new Set();
  const now = new Date();
  const shifts = await readOncallCoverage(schema, now, new Date(now.getTime() + 1), { activeOnly: true });
  return new Set(
    shifts
      .filter((s) => schedules.has(s.schedule_id) && (s.shift_type === 'primary' || s.shift_type === 'override'))
      .map((s) => s.user_id),
  );
}

/**
 * Choose who in a group takes a ticket. The caller's transaction holds the
 * group's row until it commits, so concurrent tickets are handed out one at a
 * time and each sees the assignments made before it.
 */
export async function chooseGroupMember(
  db: PoolClient,
  schema: string,
  options: { groupId: string; strategy: BalanceStrategy; onCallOnly?: boolean },
  currentAssignee: string | null,
): Promise<BalanceChoice> {
  const { groupId, strategy, onCallOnly } = options;
  const last: string | null = (
    await db.query(
      `INSERT INTO ${schema}.workflow_round_robin(group_id) VALUES ($1)
       ON CONFLICT (group_id) DO UPDATE SET updated_at=now() RETURNING last_user_id`,
      [groupId],
    )
  ).rows[0].last_user_id;

  const members: { id: string; name: string }[] = (
    await db.query(
      `SELECT u.id, u.name FROM ${schema}.group_members gm JOIN ${schema}.users u ON u.id=gm.user_id
       WHERE gm.group_id=$1 AND u.status='active' ORDER BY u.id FOR SHARE OF u`,
      [groupId],
    )
  ).rows;
  if (!members.length) return { userId: null, note: 'No one assigned: the group has no active members.' };

  let eligible = members;
  if (onCallOnly) {
    const onCall = await onCallUsers(db, schema, groupId);
    eligible = members.filter((m) => onCall.has(m.id));
    if (!eligible.length)
      return { userId: null, note: 'No one assigned: no active group member is on call for this group now.' };
  }
  const kept = eligible.find((m) => m.id === currentAssignee);
  if (kept) return { userId: kept.id, note: `Kept ${kept.name}, who is already an eligible member.` };

  // Members in turn order, starting after whoever was picked last.
  const turn = [...eligible.filter((m) => !last || m.id > last), ...eligible.filter((m) => last && m.id <= last)];
  let picked = turn[0];
  if (strategy === 'least_open') {
    const counts = OPEN_WORK.map(
      ({ table, column }, i) =>
        `(SELECT count(*) FROM ${schema}.${table} t WHERE t.${column}=m.id AND COALESCE(t.status,'') <> ALL($${i + 2}::text[]))`,
    ).join(' + ');
    const rows = await db.query(`SELECT m.id, (${counts})::int AS open FROM unnest($1::uuid[]) AS m(id)`, [
      turn.map((m) => m.id),
      ...OPEN_WORK.map((work) => work.done),
    ]);
    const open = new Map<string, number>(rows.rows.map((row) => [row.id, row.open]));
    // A stable sort keeps turn order between members with equal load.
    picked = [...turn].sort((a, b) => open.get(a.id)! - open.get(b.id)!)[0];
  }
  await db.query(`UPDATE ${schema}.workflow_round_robin SET last_user_id=$2 WHERE group_id=$1`, [groupId, picked.id]);
  return {
    userId: picked.id,
    note: `Picked ${picked.name} by ${strategy === 'least_open' ? 'fewest open tickets' : 'round robin'}.`,
  };
}
