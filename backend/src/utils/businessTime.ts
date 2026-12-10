/**
 * Business-hours arithmetic for SLA clocks.
 *
 * Working windows and holidays are wall-clock values in the calendar's time
 * zone, so a 09:00 start stays 09:00 on both sides of a daylight saving change.
 * Durations are real elapsed time inside those windows.
 *
 * A null calendar means 24x7.
 */

export interface WorkingWindow {
  /** 0 = Sunday ... 6 = Saturday */
  day: number;
  /** HH:MM */
  start: string;
  /** HH:MM, after start; 24:00 is the end of the day */
  end: string;
}

export interface BusinessCalendar {
  timezone: string;
  windows: WorkingWindow[];
  /** YYYY-MM-DD */
  holidays: string[];
}

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** Stops a calendar that can never absorb the duration from looping forever. */
const MAX_DAYS = 36_600;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timezone: string): Intl.DateTimeFormat {
  let f = formatters.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timezone, f);
  }
  return f;
}

export function isValidTimeZone(timezone: string): boolean {
  // Intl also accepts fixed offsets such as "+05:00", which are not IANA names.
  if (!/^[A-Za-z]/.test(timezone)) return false;
  // And ICU aliases such as "pst", or "bst" (which it reads as Dhaka): require UTC or Area/Location.
  if (timezone !== 'UTC' && !timezone.includes('/')) return false;
  try {
    formatter(timezone);
    return true;
  } catch {
    return false;
  }
}

export function parseTimeOfDay(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return Number(match[2]) < 60 && minutes <= 24 * 60 ? minutes : null;
}

/** Wall-clock time of an instant in the zone, encoded as if it were UTC. */
function wallClock(instant: number, timezone: string): number {
  const parts: Record<string, number> = {};
  for (const part of formatter(timezone).formatToParts(instant)) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  const wholeSeconds = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return wholeSeconds + (((instant % 1000) + 1000) % 1000);
}

/**
 * The instant at which the zone's clocks show `wall`. A time that happens twice
 * resolves to the first occurrence; a time skipped by spring-forward resolves
 * to the same distance past the change.
 */
function instantOf(wall: number, timezone: string): number {
  const offsets = [wall - DAY_MS, wall + DAY_MS].map((probe) => wallClock(probe, timezone) - probe);
  const matches = offsets.map((o) => wall - o).filter((t) => wallClock(t, timezone) === wall);
  return matches.length > 0 ? Math.min(...matches) : wall - offsets[0];
}

/** Midnight (UTC encoding) of the local calendar day containing the instant. */
function localDay(instant: number, timezone: string): number {
  return Math.floor(wallClock(instant, timezone) / DAY_MS) * DAY_MS;
}

/** Working intervals of one local day as [from, to] instants, in order. */
function intervalsOn(day: number, calendar: BusinessCalendar): Array<[number, number]> {
  const date = new Date(day);
  if (calendar.holidays.includes(date.toISOString().slice(0, 10))) return [];
  return calendar.windows
    .filter((w) => w.day === date.getUTCDay())
    .map((w): [number, number] => [
      instantOf(day + (parseTimeOfDay(w.start) as number) * MINUTE_MS, calendar.timezone),
      instantOf(day + (parseTimeOfDay(w.end) as number) * MINUTE_MS, calendar.timezone),
    ])
    .sort((a, b) => a[0] - b[0]);
}

export function addBusinessMinutes(start: Date, minutes: number, calendar: BusinessCalendar | null): Date {
  let remaining = Math.round(minutes * MINUTE_MS);
  if (!calendar) return new Date(start.getTime() + remaining);
  if (remaining <= 0) return new Date(start.getTime());

  const from = start.getTime();
  let day = localDay(from, calendar.timezone);
  for (let i = 0; i < MAX_DAYS; i++, day += DAY_MS) {
    for (const [open, close] of intervalsOn(day, calendar)) {
      const begin = Math.max(open, from);
      if (close <= begin) continue;
      if (close - begin >= remaining) return new Date(begin + remaining);
      remaining -= close - begin;
    }
  }
  throw new Error('Business calendar has too little working time for this duration');
}

/** Working time between two instants in milliseconds; negative when `to` is earlier. */
export function businessMsBetween(from: Date, to: Date, calendar: BusinessCalendar | null): number {
  const a = from.getTime();
  const b = to.getTime();
  if (!calendar) return b - a;
  if (b < a) return -businessMsBetween(to, from, calendar);

  let total = 0;
  const last = localDay(b, calendar.timezone);
  for (let day = localDay(a, calendar.timezone); day <= last; day += DAY_MS) {
    for (const [open, close] of intervalsOn(day, calendar)) {
      total += Math.max(0, Math.min(close, b) - Math.max(open, a));
    }
  }
  return total;
}
