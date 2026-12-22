import { Temporal } from '@js-temporal/polyfill';
import { pool } from '../config/database.js';

type Person = { user_id: string; user_name: string; user_email: string; phone?: string; avatar_url?: string };
type ShiftType = 'primary' | 'secondary' | 'override';
export interface CoverageShift extends Person {
  id: string;
  shift_id: string;
  segment_id: string;
  schedule_id: string;
  schedule_name: string;
  start_time: Date;
  end_time: Date;
  shift_type: ShiftType;
  original_user_id?: string;
  is_override: boolean;
  generated: boolean;
}
interface Schedule {
  id: string;
  name: string;
  timezone: string;
  rotation_type: string;
  rotation_length: number;
  handoff_time: string;
  handoff_day: number;
  rotation_start_at: Date | null;
  rotation_anchor_user_id: string | null;
  is_active: boolean;
  rotation_enabled: boolean;
  members: Person[];
  bookings: CoverageShift[];
}

function projectedShifts(schedule: Schedule, from: Date, to: Date): CoverageShift[] {
  if (
    !schedule.is_active ||
    !schedule.rotation_enabled ||
    !schedule.rotation_start_at ||
    !schedule.members.length
  )
    return [];
  const anchor = schedule.rotation_start_at.getTime();
  if (anchor >= to.getTime()) return [];
  let zone = schedule.timezone || 'UTC';
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
  } catch {
    zone = 'UTC';
  }
  const local = (ms: number) => Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone);
  const anchorDay = local(anchor).toPlainDate();
  const wallTime = Temporal.PlainTime.from(schedule.handoff_time || '09:00');
  // Compatible disambiguation advances a skipped time and uses the earlier occurrence of a repeated time.
  const handoff = (day: Temporal.PlainDate) =>
    day.toPlainDateTime(wallTime).toZonedDateTime(zone, { disambiguation: 'compatible' }).epochMilliseconds;
  const weekly = schedule.rotation_type === 'weekly' || schedule.rotation_type === 'bi_weekly';
  const length =
    Number.isInteger(schedule.rotation_length) &&
    schedule.rotation_length >= 1 &&
    schedule.rotation_length <= 52
      ? schedule.rotation_length
      : 1;
  const days = length * (weekly ? (schedule.rotation_type === 'bi_weekly' ? 14 : 7) : 1);
  let firstDay = anchorDay.add({
    days: weekly ? ((schedule.handoff_day ?? 1) - (anchorDay.dayOfWeek % 7) + 7) % 7 : 0,
  });
  if (handoff(firstDay) <= anchor) firstDay = firstDay.add({ days: weekly ? 7 : 1 });
  firstDay = firstDay.add({ days: days - (weekly ? 7 : 1) });
  const firstBoundary = handoff(firstDay);
  const reference = Math.max(anchor, from.getTime());
  let turn = 0;
  if (reference >= firstBoundary) {
    const elapsed = firstDay.until(local(reference).toPlainDate(), { largestUnit: 'day' }).days;
    turn = 1 + Math.floor(elapsed / days);
    if (handoff(firstDay.add({ days: (turn - 1) * days })) > reference) turn--;
  }
  const firstMember = schedule.members.findIndex((m) => m.user_id === schedule.rotation_anchor_user_id) + 1;
  const projected: CoverageShift[] = [];
  for (;;) {
    const start = turn === 0 ? anchor : handoff(firstDay.add({ days: (turn - 1) * days }));
    if (start >= to.getTime()) break;
    const end = handoff(firstDay.add({ days: turn * days }));
    const member = schedule.members[(firstMember + turn) % schedule.members.length];
    const id = 'rotation-' + schedule.id + '-' + start;
    projected.push({
      ...member,
      id,
      shift_id: id,
      segment_id: id,
      schedule_id: schedule.id,
      schedule_name: schedule.name,
      start_time: new Date(start),
      end_time: new Date(end),
      shift_type: 'primary',
      is_override: false,
      generated: true,
    });
    turn++;
  }
  return projected;
}

// Sweep half-open intervals once. A targeted override replaces its named user only.
function resolveSegments(candidates: CoverageShift[], from: Date, to: Date): CoverageShift[] {
  const changes = new Map<number, { start: CoverageShift[]; end: CoverageShift[] }>();
  function boundary(ms: number) {
    if (!changes.has(ms)) changes.set(ms, { start: [], end: [] });
    return changes.get(ms)!;
  }
  for (const event of candidates) {
    boundary(event.start_time.getTime()).start.push(event);
    boundary(event.end_time.getTime()).end.push(event);
  }
  const times = [...changes.keys()].sort((a, b) => a - b);
  const active = new Map<string, CoverageShift>();
  const latest = new Map<string, CoverageShift>();
  const result: CoverageShift[] = [];
  for (let i = 0; i < times.length - 1; i++) {
    const start = times[i],
      end = times[i + 1],
      edge = changes.get(start)!;
    for (const item of edge.end) active.delete(item.id);
    for (const item of edge.start) active.set(item.id, item);
    const present = [...active.values()];
    const overrides = present.filter((item) => item.is_override);
    const replaceAll = overrides.some((item) => !item.original_user_id);
    const replaced = new Set(overrides.map((item) => item.original_user_id));
    const booked = present.some((item) => item.shift_type === 'primary' && !item.generated);
    for (const item of present) {
      if (
        item.shift_type === 'primary' &&
        (replaceAll || replaced.has(item.user_id) || (item.generated && booked))
      )
        continue;
      const previous = latest.get(item.id);
      if (previous && previous.end_time.getTime() === start) previous.end_time = new Date(end);
      else {
        const segment = {
          ...item,
          segment_id: start === item.start_time.getTime() ? item.id : item.id + '/' + start,
          start_time: new Date(start),
          end_time: new Date(end),
        };
        latest.set(item.id, segment);
        result.push(segment);
      }
    }
  }
  return result.filter((item) => item.start_time < to && item.end_time > from);
}

export async function readOncallCoverage(
  schema: string,
  from: Date,
  to: Date,
  options: {
    scheduleId?: string;
    applicationId?: string;
    activeOnly?: boolean;
  } = {},
): Promise<CoverageShift[]> {
  // Load one consistent snapshot. Padding includes surrounding bookings that may split the current rotation turn.
  const { rows } = await pool.query<Schedule>(
    `
    SELECT s.*,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('user_id',u.id,'user_name',u.name,'user_email',u.email,
        'phone',u.phone,'avatar_url',u.avatar_url) ORDER BY r.position,r.created_at,r.id)
        FROM ${schema}.oncall_rotations r JOIN ${schema}.users u ON u.id=r.user_id
        WHERE r.schedule_id=s.id AND r.is_active AND u.status='active'), '[]') AS members,
      COALESCE((SELECT jsonb_agg(to_jsonb(sh) || jsonb_build_object('user_name',u.name,'user_email',u.email,
        'phone',u.phone,'avatar_url',u.avatar_url,'original_user_name',ou.name))
        FROM ${schema}.oncall_shifts sh JOIN ${schema}.users u ON u.id=sh.user_id
        LEFT JOIN ${schema}.users ou ON ou.id=sh.original_user_id
        WHERE sh.schedule_id=s.id
          AND sh.end_time > $1::timestamptz - make_interval(days => least(52,greatest(1,coalesce(s.rotation_length,1))) * CASE s.rotation_type WHEN 'weekly' THEN 7 WHEN 'bi_weekly' THEN 14 ELSE 1 END + 1)
          AND sh.start_time < $2::timestamptz + make_interval(days => least(52,greatest(1,coalesce(s.rotation_length,1))) * CASE s.rotation_type WHEN 'weekly' THEN 7 WHEN 'bi_weekly' THEN 14 ELSE 1 END + 1)), '[]') AS bookings
    FROM ${schema}.oncall_schedules s
    WHERE ($3::uuid IS NULL OR s.id=$3) AND (NOT $5::boolean OR s.is_active)
      AND ($4::uuid IS NULL OR EXISTS (SELECT 1 FROM ${schema}.oncall_schedule_applications sa WHERE sa.schedule_id=s.id AND sa.application_id=$4))
    ORDER BY s.name,s.id`,
    [from, to, options.scheduleId ?? null, options.applicationId ?? null, options.activeOnly ?? false],
  );
  return rows.flatMap((schedule) => {
    const manual = schedule.bookings.map((shift) => ({
      ...shift,
      shift_id: shift.id,
      schedule_name: schedule.name,
      start_time: new Date(shift.start_time),
      end_time: new Date(shift.end_time),
      generated: false,
      is_override: shift.shift_type === 'override',
    }));
    return resolveSegments([...manual, ...projectedShifts(schedule, from, to)], from, to);
  });
}
