/**
 * On-call over HTTP against a real database: schedules, rotations, shifts and
 * overrides, escalation policies, shift swaps and calendar feeds.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { servicesAvailable, startStack, type Stack } from '../../helpers/stack.js';
import { createFactories, type Actor } from '../../helpers/factories.js';

vi.unmock('../../../src/config/redis.js');

const MISSING = '00000000-0000-4000-8000-000000000000';
const day = (offset: number, hour = 9) => {
  const date = new Date(Date.now() + offset * 86_400_000);
  date.setUTCHours(hour, 0, 0, 0);
  return date.toISOString();
};

describe.skipIf(!servicesAvailable)('on-call routes', () => {
  let stack: Stack;
  let make: ReturnType<typeof createFactories>;
  let admin: Actor, agent: Actor, second: Actor, requester: Actor;
  let groupId: string;
  let scheduleId: string;
  let applicationId: string;
  const schema = 'tenant_acme';

  beforeAll(async () => {
    stack = await startStack('oncall');
    make = createFactories(stack);
    ({ admin } = await make.tenant('acme'));
    agent = await make.user(admin, 'agent');
    second = await make.user(admin, 'agent');
    requester = await make.user(admin, 'requester');
    groupId = await make.group(admin, [agent, second]);
    applicationId = (await make.ok(admin, 'POST', '/applications', { name: 'Billing', tier: 'P1' })).id;
  }, 180_000);

  afterAll(async () => {
    await stack?.close();
  }, 60_000);

  const rows = <T = Record<string, unknown>>(text: string, values?: unknown[]) => stack.sql<T>(text, values);

  describe('schedules', () => {
    it('are created, listed, edited and read back', async () => {
      const schedule = await make.ok(admin, 'POST', '/oncall/schedules', {
        name: 'Platform primary',
        description: 'Follow the sun',
        timezone: 'UTC',
        groupId,
        rotationType: 'weekly',
        rotationLength: 1,
        handoffTime: '09:00',
        handoffDay: 1,
        color: '#ff0000',
        metadata: { tier: 1 },
      });
      scheduleId = schedule.id;

      const listed = await make.ok(agent, 'GET', `/oncall/schedules?group_id=${groupId}`);
      expect(listed.data.map((row: { id: string }) => row.id)).toEqual([scheduleId]);

      await make.ok(admin, 'PUT', `/oncall/schedules/${scheduleId}`, {
        name: 'Platform on call',
        description: 'Primary rota',
        timezone: 'Europe/London',
        groupId,
        rotationType: 'daily',
        rotationLength: 2,
        handoffTime: '10:30',
        handoffDay: 2,
        color: '#00ff00',
        metadata: { tier: 2 },
      });
      const read = await make.ok(agent, 'GET', `/oncall/schedules/${scheduleId}`);
      expect(read).toMatchObject({ name: 'Platform on call', timezone: 'Europe/London', rotation_type: 'daily' });
    });

    it('answer 404 for an unknown schedule and refuse changes without permission', async () => {
      expect((await make.api(agent, 'GET', `/oncall/schedules/${MISSING}`)).statusCode).toBe(404);
      expect((await make.api(admin, 'PUT', `/oncall/schedules/${MISSING}`, { name: 'Ghost' })).statusCode).toBe(404);
      expect((await make.api(admin, 'DELETE', `/oncall/schedules/${MISSING}`)).statusCode).toBe(404);
      expect((await make.api(requester, 'POST', '/oncall/schedules', { name: 'Mine' })).statusCode).toBe(403);
    });

    it('rotate people, reorder them and remove them', async () => {
      const base = `/oncall/schedules/${scheduleId}/rotations`;
      const first = await make.ok(admin, 'POST', base, { userId: agent.id, position: 1 });
      await make.ok(admin, 'POST', base, { userId: second.id });
      const listed = await make.ok(agent, 'GET', base);
      expect(listed.data.map((row: { user_id: string }) => row.user_id)).toEqual([agent.id, second.id]);

      await make.ok(admin, 'PUT', `${base}/${first.id}`, { position: 2 });
      const reordered = await make.ok(agent, 'GET', base);
      expect(reordered.data.map((row: { user_id: string }) => row.user_id)).toEqual([second.id, agent.id]);

      expect((await make.api(admin, 'PUT', `${base}/${MISSING}`, { position: 1 })).statusCode).toBe(404);
      expect((await make.api(admin, 'DELETE', `${base}/${first.id}`)).statusCode).toBeLessThan(300);
      const remaining = await make.ok(agent, 'GET', base);
      expect(remaining.data.map((row: { user_id: string }) => row.user_id)).toEqual([second.id]);
    });

    it('record shifts and overrides, and say who is on call', async () => {
      const base = `/oncall/schedules/${scheduleId}`;
      const shift = await make.ok(admin, 'POST', `${base}/shifts`, {
        userId: agent.id,
        startTime: day(-1),
        endTime: day(1),
        shiftType: 'primary',
        layer: 1,
      });
      const override = await make.ok(admin, 'POST', `${base}/override`, {
        userId: second.id,
        startTime: day(-1, 0),
        endTime: day(1, 23),
        reason: 'Holiday cover',
        originalUserId: agent.id,
      });
      expect(await rows(`SELECT user_id FROM ${schema}.oncall_shifts WHERE id = $1`, [shift.id])).toEqual([
        { user_id: agent.id },
      ]);
      const covered = await make.ok(agent, 'GET', `${base}/shifts?start_date=${day(-3)}&end_date=${day(3)}`);
      expect(JSON.stringify(covered)).toContain(second.id);
      expect((await make.api(agent, 'GET', `${base}/shifts?start_date=not-a-date`)).statusCode).toBe(400);
      expect(
        (await make.api(agent, 'GET', `${base}/shifts?start_date=2030-01-01&end_date=2031-01-01`)).statusCode
      ).toBe(400);

      const now = await make.ok(agent, 'GET', `/oncall/who-is-on-call?schedule_id=${scheduleId}`);
      expect(JSON.stringify(now)).toContain(second.id);

      expect((await make.api(admin, 'DELETE', `${base}/shifts/${override.id}`)).statusCode).toBeLessThan(300);
      expect(await rows(`SELECT id FROM ${schema}.oncall_shifts WHERE id = $1`, [override.id])).toEqual([]);
      // Deleting what is not there succeeds and takes nothing else with it.
      await make.ok(admin, 'DELETE', `${base}/shifts/${MISSING}`);
      expect(await rows(`SELECT id FROM ${schema}.oncall_shifts WHERE id = $1`, [shift.id])).toHaveLength(1);
    });

    it('link and unlink applications', async () => {
      const base = `/oncall/schedules/${scheduleId}/applications`;
      await make.ok(admin, 'POST', base, { applicationId });
      const linked = await make.ok(agent, 'GET', base);
      expect(JSON.stringify(linked)).toContain('Billing');
      expect((await make.api(admin, 'DELETE', `${base}/${applicationId}`)).statusCode).toBeLessThan(300);
      expect((await make.ok(agent, 'GET', base)).data).toEqual([]);
    });

    it('export a calendar, directly and through a subscription token', async () => {
      const base = `/oncall/schedules/${scheduleId}/ical`;
      const direct = await make.api(agent, 'GET', `${base}?from=${day(-2)}&to=${day(30)}&user_id=${agent.id}`);
      expect(direct.statusCode).toBe(200);
      expect(direct.headers['content-type']).toContain('text/calendar');
      expect(direct.body).toContain('BEGIN:VCALENDAR');

      const subscription = await make.ok(agent, 'POST', `${base}/subscribe`);
      const token = String(subscription.url).split('/').pop()!.split('?')[0];
      const feed = await make.api(null, 'GET', `${base}/subscribe/${token}?from=${day(-2)}&to=${day(10)}`);
      expect(feed.statusCode).toBe(200);
      expect(feed.body).toContain('BEGIN:VCALENDAR');
      expect((await make.api(null, 'GET', `${base}/subscribe/wrong-token`)).statusCode).toBe(401);
      expect(
        (await make.api(agent, 'GET', `${base}?from=2030-01-01T00:00:00Z&to=2032-01-01T00:00:00Z`)).statusCode
      ).toBe(400);

      expect((await make.api(agent, 'DELETE', `${base}/subscribe`)).statusCode).toBeLessThan(300);
      expect((await make.api(null, 'GET', `${base}/subscribe/${token}`)).statusCode).toBe(401);
    });
  });

  describe('escalation policies', () => {
    it('are built step by step, edited and removed', async () => {
      const policy = await make.ok(admin, 'POST', '/oncall/escalation-policies', {
        name: 'Page then manager',
        description: 'Two levels',
        repeatCount: 2,
        repeatDelayMinutes: 10,
        isDefault: true,
        metadata: { owner: 'platform' },
      });
      const base = `/oncall/escalation-policies/${policy.id}`;
      const step = await make.ok(admin, 'POST', `${base}/steps`, {
        stepNumber: 1,
        delayMinutes: 0,
        notifyType: 'schedule',
        scheduleId,
        notificationChannels: ['email'],
      });
      await make.ok(admin, 'POST', `${base}/steps`, { notifyType: 'user', userId: agent.id, delayMinutes: 5 });
      await make.ok(admin, 'PUT', `${base}/steps/${step.id}`, {
        delayMinutes: 3,
        notifyType: 'group',
        groupId,
        notificationChannels: ['email', 'slack'],
      });
      const steps = await make.ok(agent, 'GET', `${base}/steps`);
      expect(steps.data).toHaveLength(2);
      expect(steps.data[0]).toMatchObject({ delay_minutes: 3, notify_type: 'group', group_id: groupId });

      await make.ok(admin, 'PUT', base, {
        name: 'Page twice',
        description: 'Changed',
        repeatCount: 3,
        repeatDelayMinutes: 15,
        isDefault: false,
        isActive: false,
        metadata: {},
      });
      expect(await make.ok(agent, 'GET', base)).toMatchObject({ name: 'Page twice', repeat_count: 3, is_active: false });
      const listed = await make.ok(agent, 'GET', '/oncall/escalation-policies');
      // The list shows active policies only, and this one was just switched off.
      expect(listed.data.map((row: { id: string }) => row.id)).not.toContain(policy.id);

      expect((await make.api(admin, 'DELETE', `${base}/steps/${step.id}`)).statusCode).toBeLessThan(300);
      expect((await make.ok(agent, 'GET', `${base}/steps`)).data).toHaveLength(1);
      await make.ok(admin, 'DELETE', `${base}/steps/${step.id}`);
      expect((await make.ok(agent, 'GET', `${base}/steps`)).data).toHaveLength(1);
      expect((await make.api(admin, 'PUT', `${base}/steps/${step.id}`, { delayMinutes: 1 })).statusCode).toBe(404);
      expect((await make.api(admin, 'DELETE', base)).statusCode).toBeLessThan(300);
      // Deleting retires the policy: the row stays for the alerts that used it, and is not offered again.
      expect(await rows(`SELECT is_active FROM ${schema}.oncall_escalation_policies WHERE id = $1`, [policy.id])).toEqual([
        { is_active: false },
      ]);
      const unknown = `/oncall/escalation-policies/${MISSING}`;
      expect((await make.api(admin, 'GET', unknown)).statusCode).toBe(404);
      expect((await make.api(admin, 'PUT', unknown, { name: 'Ghost' })).statusCode).toBe(404);
      expect((await make.api(admin, 'DELETE', unknown)).statusCode).toBe(404);
    });
  });

  describe('alerts', () => {
    it('lists nothing before any page was raised and answers 404 for an unknown alert', async () => {
      const listed = await make.ok(agent, 'GET', `/oncall/alerts?schedule_id=${scheduleId}&application_id=${applicationId}`);
      expect(listed.data).toEqual([]);
      expect((await make.api(agent, 'GET', `/oncall/alerts/${MISSING}`)).statusCode).toBe(404);
      for (const action of ['acknowledge', 'resolve']) {
        expect((await make.api(agent, 'POST', `/oncall/alerts/${MISSING}/${action}`, {})).statusCode).toBe(404);
      }
    });
  });

  describe('shift swaps', () => {
    let lead: Actor, peer: Actor;
    beforeAll(async () => {
      lead = await make.user(admin, 'manager');
      peer = await make.user(admin, 'manager');
      for (const person of [lead, peer]) {
        await make.ok(admin, 'POST', `/oncall/schedules/${scheduleId}/rotations`, { userId: person.id });
      }
    }, 60_000);
    const offer = (from: number, fields: Record<string, unknown> = {}) =>
      make.ok(lead, 'POST', '/oncall/shift-swaps', {
        scheduleId,
        originalStart: day(from),
        originalEnd: day(from + 1),
        ...fields,
      });
    const statusOf = async (id: string) =>
      (await rows<{ status: string }>(`SELECT status FROM ${schema}.shift_swap_requests WHERE id = $1`, [id]))[0].status;

    it('can be offered, changed, listed and accepted by the person offered', async () => {
      const swap = await offer(40, { offeredToUserId: peer.id, reason: 'Wedding', expiresAt: day(39) });
      await make.ok(lead, 'PUT', `/oncall/shift-swaps/${swap.id}`, {
        reason: 'Family wedding',
        offeredToUserId: peer.id,
        expiresAt: day(38),
      });
      expect((await make.ok(lead, 'GET', `/oncall/shift-swaps/${swap.id}`)).reason).toBe('Family wedding');
      const listed = await make.ok(
        agent,
        'GET',
        `/oncall/shift-swaps?schedule_id=${scheduleId}&status=pending&requester_id=${lead.id}`
      );
      expect(JSON.stringify(listed)).toContain(swap.id);
      expect(JSON.stringify(await make.ok(lead, 'GET', '/oncall/shift-swaps/my-requests'))).toContain(swap.id);
      expect(JSON.stringify(await make.ok(peer, 'GET', '/oncall/shift-swaps/available'))).toContain(swap.id);

      await make.ok(peer, 'POST', `/oncall/shift-swaps/${swap.id}/accept`, { message: 'Sure' });
      expect(['accepted', 'completed']).toContain(await statusOf(swap.id));
    });

    it('can be rejected, cancelled and approved by a manager', async () => {
      const rejected = await offer(50, { offeredToUserId: peer.id });
      await make.ok(peer, 'POST', `/oncall/shift-swaps/${rejected.id}/reject`, { message: 'Cannot' });
      expect(await statusOf(rejected.id)).toBe('rejected');

      const cancelled = await offer(60);
      await make.ok(lead, 'POST', `/oncall/shift-swaps/${cancelled.id}/cancel`);
      expect(await statusOf(cancelled.id)).toBe('cancelled');

      const approved = await offer(70);
      await make.ok(admin, 'POST', `/oncall/shift-swaps/${approved.id}/admin-approve`, { accepterUserId: peer.id });
      expect(['accepted', 'completed']).toContain(await statusOf(approved.id));

      const stats = await make.ok(admin, 'GET', `/oncall/shift-swaps/schedule/${scheduleId}/stats`);
      expect(stats).toBeTruthy();
      await make.ok(admin, 'GET', `/oncall/shift-swaps/schedule/${scheduleId}/stats?from_date=${day(0)}&to_date=${day(90)}`);
    });

    it('refuses swaps that make no sense', async () => {
      const swap = await offer(80, { offeredToUserId: peer.id });
      const url = `/oncall/shift-swaps/${swap.id}`;
      expect((await make.api(peer, 'PUT', url, { reason: 'Not mine' })).statusCode).toBeGreaterThanOrEqual(400);
      expect((await make.api(peer, 'POST', `${url}/cancel`)).statusCode).toBeGreaterThanOrEqual(400);
      expect((await make.api(lead, 'POST', `${url}/accept`, {})).statusCode).toBeGreaterThanOrEqual(400);
      expect(await statusOf(swap.id)).toBe('pending');
      expect((await make.api(lead, 'GET', `/oncall/shift-swaps/${MISSING}`)).statusCode).toBe(404);
      for (const action of ['accept', 'reject', 'cancel', 'admin-approve']) {
        expect((await make.api(admin, 'POST', `/oncall/shift-swaps/${MISSING}/${action}`, {})).statusCode).toBe(404);
      }
    });
  });

  it('refuses a swap from somebody who may only read the rota', async () => {
    const response = await make.api(agent, 'POST', '/oncall/shift-swaps', {
      scheduleId,
      originalStart: day(100),
      originalEnd: day(101),
    });
    expect(response.statusCode).toBe(403);
  });

  it('deletes a schedule', async () => {
    const spare = await make.ok(admin, 'POST', '/oncall/schedules', { name: 'Spare rota', groupId });
    expect((await make.api(admin, 'DELETE', `/oncall/schedules/${spare.id}`)).statusCode).toBeLessThan(300);
    expect((await make.api(admin, 'GET', `/oncall/schedules/${spare.id}`)).statusCode).toBe(404);
  });
});
