import { describe, it, expect, vi, beforeEach } from 'vitest';

// An in-memory stand-in for the few tables the alert lifecycle touches, so the
// tests can walk an alert through several steps.
interface FakeEvent {
  id: string;
  alert_id: string;
  event_type: string;
  step_number: number | null;
  cycle: number;
  user_id: string | null;
  channel: string | null;
  delivery_status: string | null;
  details: Record<string, any>;
}

const db = vi.hoisted(() => ({
  alert: null as any,
  issueStatus: 'new' as string | null,
  steps: [] as any[],
  policy: { repeat_count: 1, repeat_delay_minutes: 7 },
  owners: ['owner-1'] as string[],
  members: ['member-1', 'member-2'] as string[],
  events: [] as any[],
  delayMinutes: [] as number[],
  statements: [] as string[],
}));

function runQuery(sql: string, params: any[] = []): { rows: any[] } {
  db.statements.push(sql);
  const a = db.alert;
  const rows = (r: any[]) => ({ rows: r });
  if (/^\s*(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return rows([]);
  if (sql.includes('FOR UPDATE OF a')) {
    if (!a) return rows([]);
    return rows([{
      ...a,
      issue_status: db.issueStatus,
      found_issue_id: db.issueStatus === null ? null : a.issue_id,
      due: a.next_escalation_at !== null && a.next_escalation_at <= Date.now(),
    }]);
  }
  if (sql.includes('oncall_alerts WHERE id = $1 FOR UPDATE')) return rows(a ? [{ ...a }] : []);
  if (sql.includes('FROM tenant_acme.oncall_escalation_steps')) return rows(db.steps);
  if (sql.includes('SELECT repeat_count')) return rows([db.policy]);
  if (sql.includes('FROM tenant_acme.group_members WHERE')) return rows(db.members.map((user_id) => ({ user_id })));
  if (sql.includes('owner_user_id')) return rows(db.owners.map((user_id) => ({ user_id })));
  // The issue-closed statement also inserts events, so it is matched first.
  if (sql.includes('WITH closed AS')) {
    const open = a && a.status !== 'resolved' && (db.issueStatus === null || ['resolved', 'closed'].includes(db.issueStatus));
    if (!open) return rows([]);
    a.status = 'resolved';
    return rows([{ id: a.id }]);
  }
  if (sql.includes('INSERT INTO tenant_acme.oncall_alert_events')) {
    const [alert_id, event_type, step_number, cycle, user_id, channel, delivery_status, details] = params;
    db.events.push({
      id: `ev-${db.events.length + 1}`, alert_id, event_type, step_number, cycle, user_id, channel,
      delivery_status, details: JSON.parse(details),
    });
    return rows([]);
  }
  if (sql.includes('SET current_step = $2')) {
    a.current_step = params[1];
    a.cycle = params[2];
    db.delayMinutes.push(params[3]);
    a.next_escalation_at = Date.now() + params[3] * 60000;
    return rows([]);
  }
  if (sql.includes("SET status = 'exhausted'")) {
    a.status = 'exhausted';
    a.next_escalation_at = null;
    return rows([]);
  }
  if (sql.includes("SET status = 'acknowledged'")) {
    Object.assign(a, { status: 'acknowledged', acknowledged_by: params[1], acknowledged_at: new Date(), next_escalation_at: null });
    return rows([]);
  }
  if (sql.includes("SET status = 'resolved', resolved_at = NOW(), next_escalation_at = NULL\n               WHERE id = $1")) {
    Object.assign(a, { status: 'resolved', resolved_at: new Date(), next_escalation_at: null });
    return rows([]);
  }
  if (sql.includes("SET delivery_status = 'cancelled'")) {
    db.events.filter((e) => e.delivery_status === 'pending').forEach((e) => (e.delivery_status = 'cancelled'));
    return rows([]);
  }
  if (sql.includes('SET delivery_status = $2')) {
    const event = db.events.find((e) => e.id === params[0]);
    event.delivery_status = params[1];
    return rows([]);
  }
  if (sql.includes("e.delivery_status = 'pending'") && sql.includes('LEFT JOIN tenant_acme.users')) {
    return rows(db.events
      .filter((e) => e.event_type === 'notified' && e.delivery_status === 'pending')
      .map((e) => ({ ...e, email: e.user_id ? `${e.user_id}@acme.test` : null })));
  }
  if (sql.includes('AS recipient_names')) {
    return rows([{
      status: a.status, issue_id: db.issueStatus === null ? null : a.issue_id, issue_status: db.issueStatus,
      issue_number: 'ISS-1', title: 'Down', priority: 'critical', application_name: 'Shop', recipient_names: 'Ann',
    }]);
  }
  if (sql.includes('AS delay_ms') && sql.includes("status = 'triggered'")) {
    if (a?.status !== 'triggered') return rows([]);
    return rows([{ delay_ms: String(Math.max(0, a.next_escalation_at - Date.now())) }]);
  }
  if (sql.includes("event_type = 'notified' AND step_number IS NOT NULL")) {
    const found = db.events.filter(
      (e) => e.event_type === 'notified' && e.step_number !== null &&
        (e.user_id === params[1] || e.details.recipients?.includes(params[2]))
    );
    return rows(found.slice(-1));
  }
  if (sql.includes('acknowledged_by_name') && sql.includes('WHERE a.id = $1')) return rows(a ? [{ ...a }] : []);
  if (sql.includes('SELECT e.*, u.name AS user_name')) return rows(db.events);
  if (sql.includes('INSERT INTO tenant_acme.oncall_alerts')) return rows([{ id: 'alert-new' }]);
  throw new Error(`Unexpected query: ${sql}`);
}

vi.mock('../../../src/config/database.js', () => ({
  pool: {
    query: vi.fn(async (sql: string, params?: any[]) => runQuery(sql, params)),
    connect: vi.fn(async () => ({
      query: async (sql: string, params?: any[]) => runQuery(sql, params),
      release: vi.fn(),
    })),
  },
}));

vi.mock('../../../src/services/oncall.js', () => ({
  oncallScheduleService: { whoIsOnCall: vi.fn() },
}));

vi.mock('../../../src/services/notification-delivery.js', () => ({
  notificationDeliveryService: { deliverPage: vi.fn() },
}));

vi.mock('../../../src/jobs/oncallEscalationQueue.js', () => ({
  scheduleEscalation: vi.fn().mockResolvedValue(undefined),
  cancelEscalation: vi.fn().mockResolvedValue(undefined),
}));

import { oncallAlertService, effectiveOnCallUsers } from '../../../src/services/oncall-alerts.js';
import { oncallScheduleService } from '../../../src/services/oncall.js';
import { notificationDeliveryService } from '../../../src/services/notification-delivery.js';
import { cancelEscalation, scheduleEscalation } from '../../../src/jobs/oncallEscalationQueue.js';

const deliverPage = vi.mocked(notificationDeliveryService.deliverPage);
const whoIsOnCall = vi.mocked(oncallScheduleService.whoIsOnCall);

const events = (type: string): FakeEvent[] => db.events.filter((e) => e.event_type === type);
const paged = () => deliverPage.mock.calls.map((c) => `${c[1]}:${c[3] ?? '-'}`);

/** Pretend the current step's delay has passed. */
const elapse = () => {
  db.alert.next_escalation_at = Date.now() - 1;
};
const run = () => oncallAlertService.processAlert('acme', 'alert-1');

beforeEach(() => {
  vi.clearAllMocks();
  deliverPage.mockImplementation(async (_t, channel) => ({ success: true, channelType: channel }));
  whoIsOnCall.mockResolvedValue([{ user_id: 'oncall-1', shift_type: 'primary' }]);
  db.alert = {
    id: 'alert-1', issue_id: 'issue-1', application_id: 'app-1', policy_id: 'policy-1',
    status: 'triggered', current_step: 0, cycle: 0, next_escalation_at: Date.now() - 1,
  };
  db.issueStatus = 'new';
  db.policy = { repeat_count: 1, repeat_delay_minutes: 7 };
  db.owners = ['owner-1'];
  db.steps = [
    { step_number: 1, delay_minutes: 5, notify_type: 'schedule', schedule_id: 'sched-1', notification_channels: ['email'] },
    { step_number: 2, delay_minutes: 10, notify_type: 'user', user_id: 'user-2', notification_channels: ['email', 'slack'] },
  ];
  db.events = [];
  db.delayMinutes = [];
  db.statements = [];
});

describe('step progression', () => {
  it('pages the person on call for step 1 and waits the step delay', async () => {
    const delay = await run();

    expect(whoIsOnCall).toHaveBeenCalledWith('acme', 'sched-1');
    expect(paged()).toEqual(['email:oncall-1@acme.test']);
    expect(db.alert.current_step).toBe(1);
    expect(db.delayMinutes).toEqual([5]);
    expect(delay).toBeGreaterThan(4 * 60000);
    expect(events('notified')).toMatchObject([{ user_id: 'oncall-1', delivery_status: 'sent', step_number: 1 }]);
    expect(events('escalated')).toHaveLength(0);
  });

  it('does nothing when the job runs again before the step is due', async () => {
    await run();
    deliverPage.mockClear();

    await run();

    expect(deliverPage).not.toHaveBeenCalled();
    expect(db.alert.current_step).toBe(1);
  });

  it('escalates to the next step on its channels and records it', async () => {
    await run();
    deliverPage.mockClear();
    elapse();

    await run();

    expect(paged().sort()).toEqual(['email:user-2@acme.test', 'slack:-']);
    expect(events('escalated')).toMatchObject([{ step_number: 2, cycle: 0, details: { from_step: 1 } }]);
    // Last step: its own delay plus the repeat delay before starting over.
    expect(db.delayMinutes).toEqual([5, 17]);
  });

  it('pages every member of a group step', async () => {
    db.steps = [{ step_number: 1, delay_minutes: 5, notify_type: 'group', group_id: 'g1', notification_channels: ['email'] }];

    await run();

    expect(paged().sort()).toEqual(['email:member-1@acme.test', 'email:member-2@acme.test']);
  });

  it('uses email when a step only lists channels that cannot be paged', async () => {
    db.steps[0].notification_channels = ['sms', 'phone'];

    await run();

    expect(paged()).toEqual(['email:oncall-1@acme.test']);
  });

  it('records a skipped notification and still waits when nobody is on call', async () => {
    whoIsOnCall.mockResolvedValue([]);

    await run();

    expect(deliverPage).not.toHaveBeenCalled();
    expect(events('notified')).toMatchObject([{ delivery_status: 'skipped', details: { reason: 'no_targets' } }]);
    expect(db.alert.current_step).toBe(1);
  });

  it('records a failed delivery', async () => {
    deliverPage.mockResolvedValue({ success: false, channelType: 'email', error: 'nope' });

    await run();

    expect(events('notified')[0].delivery_status).toBe('failed');
  });

  it('sends a notification left pending by a crash without firing the step again', async () => {
    db.alert.current_step = 1;
    db.alert.next_escalation_at = Date.now() + 60000;
    db.events.push({
      id: 'ev-1', alert_id: 'alert-1', event_type: 'notified', step_number: 1, cycle: 0,
      user_id: 'oncall-1', channel: 'email', delivery_status: 'pending', details: {},
    });

    await run();
    await run();

    expect(paged()).toEqual(['email:oncall-1@acme.test']);
    expect(db.delayMinutes).toEqual([]);
  });

  it('resolves instead of paging when the issue was closed', async () => {
    db.issueStatus = 'closed';

    const delay = await run();

    expect(delay).toBeNull();
    expect(db.alert.status).toBe('resolved');
    expect(deliverPage).not.toHaveBeenCalled();
    expect(cancelEscalation).toHaveBeenCalledWith('alert-1');
  });

  it('cancels the notifications a step queued while the issue was being closed', async () => {
    // advanceIfDue commits its pending notifications while resolveForClosedIssues waits for the alert row lock.
    db.issueStatus = 'closed';
    db.events = [{
      id: 'ev-late', alert_id: 'alert-1', event_type: 'notified', step_number: 1, cycle: 0,
      user_id: 'oncall-1', channel: 'email', delivery_status: 'pending', details: {},
    }];

    await oncallAlertService.resolveForClosedIssues('acme', ['issue-1']);

    expect(db.alert.status).toBe('resolved');
    expect(db.events[0].delivery_status).toBe('cancelled');
    // The resolving statement reads its snapshot before it waits for the lock, so it cannot see those
    // rows: they have to be cancelled by a statement that runs after it.
    const resolvedAt = db.statements.findIndex((s) => s.includes('WITH closed AS'));
    const cancelledAt = db.statements.findIndex((s) => s.includes("SET delivery_status = 'cancelled'"));
    expect(resolvedAt).toBeGreaterThanOrEqual(0);
    expect(db.statements[resolvedAt]).not.toContain("delivery_status = 'cancelled'");
    expect(cancelledAt).toBeGreaterThan(resolvedAt);
    expect(cancelEscalation).toHaveBeenCalledWith('alert-1');
  });
});

describe('repeat and exhaustion', () => {
  it('repeats repeat_count times, then exhausts and notifies the application owner', async () => {
    db.policy = { repeat_count: 2, repeat_delay_minutes: 7 };
    const fired: string[] = [];

    for (let i = 0; i < 6; i++) {
      elapse();
      await run();
      fired.push(`${db.alert.cycle}.${db.alert.current_step}`);
    }
    expect(fired).toEqual(['0.1', '0.2', '1.1', '1.2', '2.1', '2.2']);
    // No repeat delay after the last step of the final cycle.
    expect(db.delayMinutes).toEqual([5, 17, 5, 17, 5, 10]);
    expect(db.alert.status).toBe('triggered');

    deliverPage.mockClear();
    elapse();
    const delay = await run();

    expect(delay).toBeNull();
    expect(db.alert.status).toBe('exhausted');
    expect(paged()).toEqual(['email:owner-1@acme.test']);
    expect(deliverPage.mock.calls[0][2].title).toContain('Unacknowledged alert');
    expect(events('escalated')).toHaveLength(6);
    expect(events('escalated').at(-1)!.details).toMatchObject({ reason: 'exhausted' });
  });

  it('records that there was no owner to notify', async () => {
    db.policy = { repeat_count: 0, repeat_delay_minutes: 7 };
    db.owners = [];
    db.alert.current_step = 2;

    await run();

    expect(db.alert.status).toBe('exhausted');
    expect(events('notified')).toMatchObject([{ delivery_status: 'skipped', details: { skipped: 'no_owner' } }]);
  });
});

describe('acknowledge', () => {
  const actor = (userId: string, canManage = false) => ({ userId, canManage });

  beforeEach(async () => {
    await run();
    deliverPage.mockClear();
  });

  it('records who answered, cancels the job and sends nothing more', async () => {
    await oncallAlertService.acknowledge('acme', 'alert-1', actor('oncall-1'));

    expect(db.alert).toMatchObject({ status: 'acknowledged', acknowledged_by: 'oncall-1' });
    expect(db.alert.acknowledged_at).toBeInstanceOf(Date);
    expect(cancelEscalation).toHaveBeenCalledWith('alert-1');
    expect(events('acknowledged')).toMatchObject([{ user_id: 'oncall-1', step_number: 1 }]);

    expect(await run()).toBeNull();
    expect(deliverPage).not.toHaveBeenCalled();
  });

  it('stops the remaining sends of a step that is being delivered', async () => {
    db.members = Array.from({ length: 12 }, (_, i) => `m${i}`);
    db.steps.push({ step_number: 3, delay_minutes: 5, notify_type: 'group', group_id: 'g', notification_channels: ['email'] });
    db.alert.current_step = 2;
    elapse();
    deliverPage.mockImplementationOnce(async () => {
      db.alert.status = 'acknowledged';
      return { success: true, channelType: 'email' };
    });

    await run();

    expect(deliverPage.mock.calls.length).toBeLessThan(12);
  });

  it('returns 403 for a user who was not paged and cannot manage', async () => {
    await expect(oncallAlertService.acknowledge('acme', 'alert-1', actor('stranger'))).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(db.alert.status).toBe('triggered');
    expect(cancelEscalation).not.toHaveBeenCalled();
  });

  it('returns 403 for a target of a later step that has not fired', async () => {
    await expect(oncallAlertService.acknowledge('acme', 'alert-1', actor('user-2'))).rejects.toMatchObject({
      statusCode: 403,
    });
  });

  it('lets a target of an earlier step answer after escalation', async () => {
    elapse();
    await run();

    await oncallAlertService.acknowledge('acme', 'alert-1', actor('oncall-1'));

    expect(events('acknowledged')).toMatchObject([{ step_number: 1, details: { current_step: 2 } }]);
  });

  it('lets a user paged only through a channel post answer', async () => {
    db.steps[1].notification_channels = ['slack'];
    elapse();
    await run();

    await oncallAlertService.acknowledge('acme', 'alert-1', actor('user-2'));

    expect(db.alert.status).toBe('acknowledged');
  });

  it('lets an on-call manager answer', async () => {
    await oncallAlertService.acknowledge('acme', 'alert-1', actor('boss', true));

    expect(db.alert.acknowledged_by).toBe('boss');
  });

  it.each(['acknowledged', 'resolved'])('returns 409 and changes nothing when already %s', async (status) => {
    db.alert.status = status;
    const before = JSON.stringify({ alert: db.alert, events: db.events });
    db.statements = [];

    await expect(oncallAlertService.acknowledge('acme', 'alert-1', actor('oncall-1'))).rejects.toMatchObject({
      statusCode: 409,
    });

    expect(JSON.stringify({ alert: db.alert, events: db.events })).toBe(before);
    expect(db.statements.some((s) => /^\s*(UPDATE|INSERT)/.test(s))).toBe(false);
    expect(db.statements).toContain('ROLLBACK');
    expect(cancelEscalation).not.toHaveBeenCalled();
  });

  it('returns 404 for an unknown alert', async () => {
    db.alert = null;

    await expect(oncallAlertService.acknowledge('acme', 'alert-1', actor('boss', true))).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('resolves an acknowledged alert once', async () => {
    await oncallAlertService.acknowledge('acme', 'alert-1', actor('oncall-1'));
    await oncallAlertService.resolve('acme', 'alert-1', actor('oncall-1'));

    expect(db.alert.status).toBe('resolved');
    await expect(oncallAlertService.resolve('acme', 'alert-1', actor('oncall-1'))).rejects.toMatchObject({
      statusCode: 409,
    });
  });
});

describe('trigger', () => {
  it('queues a job straight away for each new alert', async () => {
    await oncallAlertService.triggerForIssues('acme', ['issue-1']);

    expect(scheduleEscalation).toHaveBeenCalledWith('acme', 'alert-new', 0);
  });

  it('never fails the issue write', async () => {
    vi.mocked(scheduleEscalation).mockRejectedValueOnce(new Error('redis down'));
    await expect(oncallAlertService.handleIssuesRaised('acme', ['issue-1'])).resolves.toBeUndefined();
  });
});

describe('effectiveOnCallUsers', () => {
  const primary = (user_id: string) => ({ user_id, shift_type: 'primary' });
  const override = (user_id: string, original_user_id: string | null = null) => ({
    user_id, shift_type: 'override', original_user_id,
  });

  it('replaces the primary with an active override', () => {
    expect(effectiveOnCallUsers([primary('a'), override('b')])).toEqual(['b']);
  });

  it('keeps primaries an override does not replace', () => {
    expect(effectiveOnCallUsers([primary('a'), primary('c'), override('b', 'a')]).sort()).toEqual(['b', 'c']);
  });

  it('returns each primary once', () => {
    expect(effectiveOnCallUsers([primary('a'), primary('a')])).toEqual(['a']);
  });
});
