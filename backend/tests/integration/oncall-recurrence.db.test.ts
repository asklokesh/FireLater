import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const database = vi.hoisted(() => {
  const url = process.env.RELEASE_TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return url;
});
describe.skipIf(!database)('effective on-call coverage on PostgreSQL', () => {
  const tenant = 'rotation-' + randomUUID().slice(0, 8);
  const schema = 'tenant_' + tenant.replaceAll('-', '_');
  let pool: typeof import('../../src/config/database.js').pool;
  let service: typeof import('../../src/services/oncall.js').oncallScheduleService;
  let calendar: typeof import('../../src/services/oncall.js').icalExportService;
  let tenantId: string, a: string, b: string, c: string;
  beforeAll(async () => {
    ({ pool } = await import('../../src/config/database.js'));
    ({ oncallScheduleService: service, icalExportService: calendar } =
      await import('../../src/services/oncall.js'));
    const { tenantService } = await import('../../src/services/tenant.js');
    tenantId = (
      await tenantService.create({
        slug: tenant,
        name: tenant,
        adminEmail: 'a@example.test',
        adminName: 'A responder',
        adminPassword: randomUUID(),
      })
    ).id;
    a = (await pool.query(`SELECT id FROM ${schema}.users WHERE email='a@example.test'`)).rows[0].id;
    [b, c] = (
      await pool.query(`INSERT INTO ${schema}.users(name,email,password_hash)
      VALUES ('B responder','b@example.test','test'),('C responder','c@example.test','test') RETURNING id`)
    ).rows.map((x) => x.id);
  });
  afterAll(async () => {
    if (tenantId) {
      await pool.query('DROP SCHEMA ' + schema + ' CASCADE');
      await pool.query('DELETE FROM public.tenants WHERE id=$1', [tenantId]);
    }
    await pool?.end();
  });
  async function rotation(overrides: Partial<Parameters<typeof service.create>[1]> = {}) {
    const schedule = await service.create(
      tenant,
      {
        name: 'Coverage',
        timezone: 'America/New_York',
        rotationType: 'daily',
        handoffTime: '09:00',
        ...overrides,
      },
      a,
    );
    for (const id of [a, b, c]) await service.addToRotation(tenant, schedule.id, id);
    return schedule.id;
  }
  async function book(id: string, start: string, end: string, user = a) {
    return service.createShift(
      tenant,
      { scheduleId: id, userId: user, startTime: new Date(start), endTime: new Date(end) },
      a,
    );
  }
  const now = (id: string, at: string) => service.whoIsOnCall(tenant, id, undefined, new Date(at));
  it('persists the first booking as the anchor, rotates in member order and jumps to distant windows', async () => {
    const id = await rotation();
    expect(await now(id, '2026-03-05T15:00Z')).toEqual([]);
    await book(id, '2026-03-06T14:00Z', '2026-03-07T14:00Z');
    await book(id, '2026-04-11T13:00Z', '2026-04-12T13:00Z', c);
    expect((await now(id, '2026-03-07T13:59:59Z'))[0].user_id).toBe(a);
    expect((await now(id, '2026-03-07T14:00Z'))[0]).toMatchObject({
      user_id: b,
      generated: true,
      end_time: new Date('2026-03-08T13:00Z'),
    });
    expect((await now(id, '2026-03-08T13:00Z'))[0].user_id).toBe(c);
    const [future] = await now(id, '2042-04-10T18:00Z');
    expect(future.generated).toBe(true);
    expect(future.end_time.getTime() - future.start_time.getTime()).toBe(86_400_000);
    expect(
      await service.getShifts(tenant, id, new Date('2026-03-07T14:00Z'), new Date('2026-03-08T13:00Z')),
    ).toEqual([expect.objectContaining({ user_id: b, generated: true })]);
  });
  it('applies Sunday, rotation length, custom day counts and biweekly handoffs across daylight-saving changes', async () => {
    const id = await rotation({
      rotationType: 'weekly',
      rotationLength: 2,
      handoffTime: '01:30',
      handoffDay: 0,
    });
    await book(id, '2026-10-17T12:00Z', '2026-10-18T05:30Z');
    expect((await now(id, '2026-10-18T05:30Z'))[0].end_time.toISOString()).toBe('2026-11-01T05:30:00.000Z');
    expect((await now(id, '2026-11-01T06:30Z'))[0].end_time.toISOString()).toBe('2026-11-15T06:30:00.000Z');
    const bi = await rotation({ rotationType: 'bi_weekly', handoffDay: 0 });
    await book(bi, '2026-02-28T14:00Z', '2026-03-01T14:00Z');
    expect((await now(bi, '2026-03-01T14:00Z'))[0].end_time.toISOString()).toBe('2026-03-15T13:00:00.000Z');
    const custom = await rotation({ rotationType: 'custom', rotationLength: 3, handoffTime: '02:30' });
    await book(custom, '2026-03-04T07:30Z', '2026-03-05T07:30Z');
    expect((await now(custom, '2026-03-05T07:30Z'))[0].end_time.toISOString()).toBe(
      '2026-03-08T07:30:00.000Z',
    );
    expect((await now(custom, '2026-03-08T07:30Z'))[0].end_time.toISOString()).toBe(
      '2026-03-11T06:30:00.000Z',
    );
  });
  it('uses identical handoffs, bookings and override precedence for the calendar, iCal and escalation reader', async () => {
    const id = await rotation();
    await book(id, '2026-06-01T13:00Z', '2026-06-02T13:00Z');
    await book(id, '2026-06-02T15:00Z', '2026-06-02T17:00Z', c);
    await service.createOverride(
      tenant,
      {
        scheduleId: id,
        userId: a,
        originalUserId: c,
        startTime: new Date('2026-06-02T16:00Z'),
        endTime: new Date('2026-06-02T16:30Z'),
      },
      a,
    );
    const from = new Date('2026-06-02T13:00Z'),
      to = new Date('2026-06-03T13:00Z');
    const events = await service.getShifts(tenant, id, from, to);
    expect(events.map((row) => (row as { user_id: string }).user_id)).toEqual([b, c, a, c, b]);
    for (const row of events as Awaited<ReturnType<typeof service.whoIsOnCall>>) {
      expect(await now(id, row.start_time.toISOString())).toEqual([
        expect.objectContaining({
          user_id: row.user_id,
          start_time: row.start_time,
          end_time: row.end_time,
          segment_id: row.segment_id,
        }),
      ]);
    }
    const feed = await calendar.generateICalendar(tenant, { scheduleId: id, from, to, userId: c });
    expect(feed.match(/BEGIN:VEVENT/g)).toHaveLength(2);
    expect(feed).toContain('DTSTART:20260602T163000Z');
    await service.update(tenant, id, { isActive: false }, a);
    expect(await now(id, '2026-06-02T16:15Z')).toEqual([]);
  });
  it('reorders the actual handoff, including concurrent roster edits', async () => {
    const id = await rotation();
    await book(id, '2026-03-06T14:00Z', '2026-03-07T14:00Z');
    const members = (await service.getRotations(tenant, id)) as {
      id: string;
      user_id: string;
      position: number;
    }[];
    const last = members.find((row) => row.user_id === c)!;
    await service.updateRotationPosition(tenant, id, last.id, 2);
    expect((await now(id, '2026-03-07T14:00Z'))[0].user_id).toBe(c);
    await Promise.all([
      service.updateRotationPosition(tenant, id, last.id, 1),
      service.addToRotation(tenant, id, b, 1),
    ]);
    const roster = (await service.getRotations(tenant, id)) as typeof members;
    expect(roster.map((row) => row.position)).toEqual([1, 2, 3]);
    expect(new Set(roster.map((row) => row.user_id)).size).toBe(3);
  });
  it('preserves manual schedules and suppresses automatic coverage when no members remain', async () => {
    const id = await rotation({ rotationEnabled: false });
    await book(id, '2026-06-01T13:00Z', '2026-06-02T13:00Z');
    expect((await now(id, '2026-06-02T10:00Z'))[0].user_id).toBe(a);
    expect(await now(id, '2026-06-02T13:00Z')).toEqual([]);
    await service.update(tenant, id, { rotationEnabled: true }, a);
    await book(id, '2026-07-01T13:00Z', '2026-07-02T13:00Z');
    expect((await now(id, '2026-07-02T13:00Z'))[0].user_id).toBe(b);
    const members = (await service.getRotations(tenant, id)) as { id: string }[];
    for (const member of members) await service.removeFromRotation(tenant, id, member.id);
    expect(await now(id, '2026-07-02T13:00Z')).toEqual([]);
  });
});
