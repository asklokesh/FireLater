import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockQuery, mockClientQuery } = vi.hoisted(() => ({ mockQuery: vi.fn(), mockClientQuery: vi.fn() }));
vi.mock('../../../src/config/database.js', () => ({
  pool: { query: mockQuery, connect: vi.fn(async () => ({ query: mockClientQuery, release: vi.fn() })) },
}));
vi.mock('../../../src/services/tenant.js', () => ({
  tenantService: { getSchemaName: (slug: string) => `tenant_${slug}` },
}));
vi.mock('../../../src/utils/cache.js', () => ({ cacheService: { invalidateTenant: vi.fn() } }));

import { addBusinessMinutes, businessMsBetween, type BusinessCalendar } from '../../../src/utils/businessTime.js';
import { buildIssueSlaClock, describeIssueSla, syncSlaClock } from '../../../src/services/sla-clock.js';
import { slaCalendarSchema } from '../../../src/schemas/sla.js';

const NEW_YORK: BusinessCalendar = {
  timezone: 'America/New_York',
  windows: [1, 2, 3, 4, 5].map((day) => ({ day, start: '09:00', end: '17:00' })),
  holidays: [],
};
const est = (local: string) => new Date(`${local}:00-05:00`);
const edt = (local: string) => new Date(`${local}:00-04:00`);
const add = (start: Date, hours: number, calendar: BusinessCalendar | null = NEW_YORK) =>
  addBusinessMinutes(start, hours * 60, calendar);

describe('addBusinessMinutes', () => {
  it('rolls over the weekend', () => {
    expect(add(est('2026-12-11T16:00'), 8)).toEqual(est('2026-12-14T16:00'));
    expect(add(est('2026-12-12T10:00'), 1)).toEqual(est('2026-12-14T10:00'));
  });

  it('skips a holiday', () => {
    expect(add(est('2026-12-11T16:00'), 8, { ...NEW_YORK, holidays: ['2026-12-14'] })).toEqual(est('2026-12-15T16:00'));
  });

  it('keeps local time across daylight saving changes', () => {
    expect(add(est('2027-03-12T16:00'), 8)).toEqual(edt('2027-03-15T16:00'));
    expect(add(edt('2026-10-30T16:00'), 8)).toEqual(est('2026-11-02T16:00'));
  });

  it('counts real elapsed time inside a window that contains the change', () => {
    const sundays: BusinessCalendar = { ...NEW_YORK, windows: [{ day: 0, start: '00:00', end: '24:00' }] };
    // 14 March 2027 has 23 hours, 1 November 2026 has 25.
    expect(businessMsBetween(est('2027-03-14T00:00'), edt('2027-03-15T00:00'), sundays)).toBe(23 * 3_600_000);
    expect(businessMsBetween(edt('2026-11-01T00:00'), est('2026-11-02T00:00'), sundays)).toBe(25 * 3_600_000);
  });

  it('handles split days and ends exactly at closing time', () => {
    const lunch: BusinessCalendar = {
      ...NEW_YORK,
      windows: [{ day: 1, start: '13:00', end: '17:00' }, { day: 1, start: '09:00', end: '12:00' }],
    };
    expect(add(est('2026-12-14T11:00'), 2, lunch)).toEqual(est('2026-12-14T14:00'));
    expect(add(est('2026-12-14T09:00'), 7, lunch)).toEqual(est('2026-12-14T17:00'));
  });

  it('runs 24x7 without a calendar', () => {
    expect(add(est('2026-12-11T17:00'), 8, null)).toEqual(est('2026-12-12T01:00'));
  });
});

describe('buildIssueSlaClock', () => {
  const policyRows = (calendarId: string | null) => ({
    rows: [
      { id: 'p1', calendar_id: calendarId, metric_type: 'response_time', target_minutes: 60 },
      { id: 'p1', calendar_id: calendarId, metric_type: 'resolution_time', target_minutes: 480 },
    ],
  });

  it('gives a policy without a calendar the same wall-clock due dates as before', async () => {
    const query = vi.fn().mockResolvedValueOnce(policyRows(null));
    const start = est('2026-12-11T17:00');
    const clock = await buildIssueSlaClock({ query }, 'tenant_a', 'high', start);
    expect(clock.responseDueAt).toEqual(new Date(start.getTime() + 60 * 60_000));
    expect(clock.resolutionDueAt).toEqual(new Date(start.getTime() + 480 * 60_000));
    expect(query).toHaveBeenCalledTimes(1);
  });
});

describe('syncSlaClock: pause and resume', () => {
  const issue = (over: object) => ({
    id: 'i1',
    status: 'pending',
    priority: 'high',
    sla_paused_at: null,
    sla_paused_minutes: 0,
    response_due_at: est('2026-12-14T11:00'),
    resolution_due_at: est('2026-12-14T16:00'),
    first_response_at: null,
    resolved_at: null,
    sla_snapshot: {
      calendar: { name: 'NY', ...NEW_YORK },
      targets: {},
      pauseStatuses: ['pending'],
      warningPercentages: [75, 90],
      priority: 'high',
      startedAt: est('2026-12-14T09:00').toISOString(),
      byPriority: {},
    },
    ...over,
  });
  const run = async (row: object, now: Date) => {
    mockClientQuery.mockImplementation(async (sql: string) => ({ rows: sql.includes('SELECT') ? [row] : [] }));
    await syncSlaClock('a', ['i1'], now);
    return mockClientQuery.mock.calls.find((c) => String(c[0]).includes('UPDATE tenant_a.issues'));
  };

  beforeEach(() => {
    mockClientQuery.mockReset();
  });

  it('records when the pause began', async () => {
    const update = await run(issue({}), est('2026-12-14T10:00'));
    expect(update![1]).toEqual(['i1', est('2026-12-14T10:00')]);
  });

  it('moves both due dates by the business time paused', async () => {
    const update = await run(
      issue({ status: 'in_progress', sla_paused_at: est('2026-12-14T10:00') }),
      est('2026-12-14T13:00')
    );
    expect(update![1]).toEqual([
      'i1', est('2026-12-14T14:00'), est('2026-12-15T11:00'), 180,
      expect.stringContaining('"pausedWallMs":10800000'),
    ]);
  });
});

describe('describeIssueSla', () => {
  it('reports a target as overdue before any further working time has passed', () => {
    // Due Monday 17:00, looked at that evening: no working time since, but it is late.
    const summary = describeIssueSla({
      status: 'new',
      response_due_at: est('2026-12-14T17:00'),
      resolution_due_at: est('2026-12-15T17:00'),
      sla_snapshot: { calendar: { ...NEW_YORK, name: 'NY' }, targets: {} },
    }, est('2026-12-14T20:00'));
    expect(summary?.responseRemainingMinutes).toBeLessThan(0);
    expect(summary?.resolutionRemainingMinutes).toBe(480);
  });
});

describe('calendar validation', () => {
  const valid = { name: 'x', timezone: 'Europe/London', workingWindows: [{ day: 1, start: '09:00', end: '17:00' }] };

  it('accepts adjacent windows and rejects bad zones, order and overlap', () => {
    const check = (over: object) => slaCalendarSchema.safeParse({ ...valid, ...over }).success;
    expect(check({ workingWindows: [{ day: 1, start: '09:00', end: '12:00' }, { day: 1, start: '12:00', end: '24:00' }] })).toBe(true);
    expect(check({ timezone: 'Mars/Olympus' })).toBe(false);
    // Abbreviations Intl resolves (pst to Los Angeles, bst to Dhaka) but that are not IANA time zones.
    expect(check({ timezone: 'pst' })).toBe(false);
    expect(check({ timezone: 'bst' })).toBe(false);
    for (const timezone of ['UTC', 'America/New_York', 'Asia/Kolkata', 'America/Argentina/Buenos_Aires']) {
      expect(check({ timezone }), timezone).toBe(true);
    }
    expect(check({ workingWindows: [{ day: 1, start: '17:00', end: '09:00' }] })).toBe(false);
    expect(check({ workingWindows: [{ day: 1, start: '09:00', end: '13:00' }, { day: 1, start: '12:00', end: '17:00' }] })).toBe(false);
  });
});
