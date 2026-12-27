/**
 * Change management over HTTP against a real database: maintenance windows,
 * templates, the change workflow with its tasks and comments, and CAB meetings.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { servicesAvailable, startStack, type Stack } from '../../helpers/stack.js';
import { createFactories, type Actor } from '../../helpers/factories.js';

vi.unmock('../../../src/config/redis.js');

const MISSING = '00000000-0000-4000-8000-000000000000';

describe.skipIf(!servicesAvailable)('change management routes', () => {
  let stack: Stack;
  let make: ReturnType<typeof createFactories>;
  let admin: Actor, agent: Actor, manager: Actor, requester: Actor;
  const schema = 'tenant_acme';

  beforeAll(async () => {
    stack = await startStack('changes');
    make = createFactories(stack);
    ({ admin } = await make.tenant('acme'));
    agent = await make.user(admin, 'agent');
    manager = await make.user(admin, 'manager');
    requester = await make.user(admin, 'requester');
  }, 180_000);

  afterAll(async () => {
    await stack?.close();
  }, 60_000);

  const stored = async <T = Record<string, unknown>>(table: string, id: string) =>
    (await stack.sql<T>(`SELECT * FROM ${schema}.${table} WHERE id = $1`, [id]))[0];

  const newChange = (fields: Record<string, unknown> = {}) =>
    make.ok(agent, 'POST', '/changes', { title: 'Rotate the certificates', ...fields });

  describe('maintenance windows', () => {
    it('are created, listed, edited and removed', async () => {
      const window = await make.ok(admin, 'POST', '/changes/change-windows', {
        name: 'Saturday night',
        type: 'maintenance',
        recurrence: 'weekly',
        dayOfWeek: [6],
        startTime: '22:00',
        endTime: '23:30',
        startDate: '2030-01-05',
        timezone: 'UTC',
        tiers: ['P1', 'P2'],
        notifyBeforeMinutes: 60,
      });
      expect(window.name).toBe('Saturday night');

      const listed = await make.ok(agent, 'GET', '/changes/change-windows?type=maintenance&status=active');
      expect(listed.data.map((row: { id: string }) => row.id)).toContain(window.id);
      expect((await make.ok(agent, 'GET', '/changes/change-windows?type=freeze')).data).toEqual([]);
      expect((await make.api(agent, 'GET', '/changes/change-windows/upcoming?days=30')).statusCode).toBe(200);
      expect((await make.ok(agent, 'GET', `/changes/change-windows/${window.id}`)).name).toBe('Saturday night');

      await make.ok(admin, 'PUT', `/changes/change-windows/${window.id}`, {
        name: 'Sunday night',
        description: 'Moved',
        type: 'blackout',
        status: 'inactive',
        dayOfWeek: [0],
        startTime: '01:00',
        endTime: '02:00',
        startDate: '2030-02-01',
        endDate: '2030-12-01',
        timezone: 'Europe/Berlin',
        recurrence: 'monthly',
        recurrenceRule: 'FREQ=MONTHLY',
        tiers: ['P3'],
        notifyBeforeMinutes: 5,
        applications: [],
      });
      expect(await stored('change_windows', window.id)).toMatchObject({
        name: 'Sunday night',
        type: 'blackout',
        status: 'inactive',
      });

      expect((await make.api(admin, 'DELETE', `/changes/change-windows/${window.id}`)).statusCode).toBeLessThan(300);
      expect((await make.api(admin, 'GET', `/changes/change-windows/${window.id}`)).statusCode).toBe(404);
    });

    it('answer 404 for an unknown window and refuse people without the permission', async () => {
      expect((await make.api(admin, 'GET', `/changes/change-windows/${MISSING}`)).statusCode).toBe(404);
      expect((await make.api(admin, 'PUT', `/changes/change-windows/${MISSING}`, { name: 'Ghost' })).statusCode).toBe(404);
      expect((await make.api(admin, 'DELETE', `/changes/change-windows/${MISSING}`)).statusCode).toBe(404);
      const refused = await make.api(requester, 'POST', '/changes/change-windows', { name: 'Mine', type: 'freeze' });
      expect(refused.statusCode).toBe(403);
    });
  });

  describe('templates', () => {
    it('are created with default tasks, listed, edited and removed', async () => {
      const template = await make.ok(admin, 'POST', '/changes/change-templates', {
        name: 'Server patch',
        description: 'Monthly patching',
        type: 'standard',
        category: 'patching',
        defaultRiskLevel: 'low',
        implementationPlanTemplate: 'Patch',
        rollbackPlanTemplate: 'Restore',
        testPlanTemplate: 'Ping',
        defaultTasks: [{ title: 'Snapshot the host', taskType: 'pre_check', sortOrder: 1 }],
        approvalRequired: false,
      });

      const listed = await make.ok(agent, 'GET', '/changes/change-templates?type=standard');
      expect(listed.data.map((row: { id: string }) => row.id)).toContain(template.id);
      expect((await make.ok(agent, 'GET', `/changes/change-templates/${template.id}`)).name).toBe('Server patch');

      await make.ok(admin, 'PUT', `/changes/change-templates/${template.id}`, {
        name: 'Database patch',
        description: 'Quarterly',
        type: 'normal',
        category: 'databases',
        defaultRiskLevel: 'high',
        implementationPlanTemplate: 'Patch the replica first',
        rollbackPlanTemplate: 'Fail over',
        testPlanTemplate: 'Query',
        defaultTasks: [{ title: 'Back up' }],
        approvalRequired: true,
        isActive: true,
      });
      expect(await stored('change_templates', template.id)).toMatchObject({
        name: 'Database patch',
        default_risk_level: 'high',
        approval_required: true,
      });

      expect((await make.api(admin, 'DELETE', `/changes/change-templates/${template.id}`)).statusCode).toBeLessThan(300);
      const after = await make.api(admin, 'GET', `/changes/change-templates/${template.id}`);
      expect([200, 404]).toContain(after.statusCode);
    });

    it('answer 404 for an unknown template', async () => {
      expect((await make.api(admin, 'GET', `/changes/change-templates/${MISSING}`)).statusCode).toBe(404);
      expect((await make.api(admin, 'PUT', `/changes/change-templates/${MISSING}`, { name: 'Ghost' })).statusCode).toBe(404);
      expect((await make.api(admin, 'DELETE', `/changes/change-templates/${MISSING}`)).statusCode).toBe(404);
    });
  });

  describe('change requests', () => {
    it('are filtered in the list by every supported field', async () => {
      const change = await newChange({
        title: 'Upgrade the payroll database',
        type: 'emergency',
        riskLevel: 'critical',
        plannedStart: '2031-03-01T10:00:00.000Z',
        plannedEnd: '2031-03-01T11:00:00.000Z',
      });
      const query =
        `status=draft&type=emergency&risk_level=critical&requester_id=${agent.id}` +
        '&search=payroll&active_only=true&start_date=2031-03-01&end_date=2031-03-02&page=1&per_page=5';
      const found = await make.ok(agent, 'GET', `/changes?${query}`);
      expect(found.data.map((row: { id: string }) => row.id)).toEqual([change.id]);
      const none = await make.ok(agent, 'GET', `/changes?implementer_id=${MISSING}&application_id=${MISSING}`);
      expect(none.data).toEqual([]);
    });

    it('can be edited, with a stale revision refused', async () => {
      const change = await newChange();
      const updated = await make.ok(agent, 'PUT', `/changes/${change.id}`, {
        title: 'Rotate every certificate',
        description: 'All of them',
        justification: 'Expiry',
        type: 'normal',
        category: 'security',
        riskLevel: 'medium',
        impact: 'minor',
        urgency: 'high',
        implementerId: agent.id,
        plannedStart: '2031-04-01T10:00:00.000Z',
        plannedEnd: '2031-04-01T11:00:00.000Z',
        downtimeMinutes: 5,
        implementationPlan: 'Swap',
        rollbackPlan: 'Swap back',
        testPlan: 'Browse',
        communicationPlan: 'Email',
        riskAssessment: { score: 2 },
        cabRequired: true,
        cabNotes: 'none',
      });
      expect(updated.title).toBe('Rotate every certificate');
      expect(await stored('change_requests', change.id)).toMatchObject({
        implementer_id: agent.id,
        risk_level: 'medium',
        downtime_minutes: 5,
      });
      const stale = await make.api(agent, 'PUT', `/changes/${change.id}`, { title: 'Too late now', expectedRevision: '999' });
      expect(stale.statusCode).toBe(409);
      expect((await make.api(agent, 'GET', `/changes/${MISSING}`)).statusCode).toBe(404);
      expect((await make.api(agent, 'PUT', `/changes/${MISSING}`, { title: 'Nothing here' })).statusCode).toBe(404);
    });

    it('records rejection, cancellation, failure and rollback outcomes', async () => {
      const statusOf = async (id: string) => (await stored<{ status: string }>('change_requests', id)).status;

      const rejected = await newChange({ type: 'normal' });
      await make.ok(admin, 'POST', `/changes/${rejected.id}/submit`);
      await make.ok(admin, 'POST', `/changes/${rejected.id}/reject`, { reason: 'No rollback plan' });
      expect(await statusOf(rejected.id)).toBe('rejected');

      const cancelled = await newChange();
      await make.ok(admin, 'DELETE', `/changes/${cancelled.id}`, { reason: 'Not needed' });
      expect(await statusOf(cancelled.id)).toBe('cancelled');

      for (const [outcome, expected] of [
        ['fail', 'failed'],
        ['rollback', 'rolled_back'],
      ] as const) {
        const change = await newChange({ type: 'normal' });
        await make.ok(admin, 'POST', `/changes/${change.id}/submit`);
        await make.ok(admin, 'POST', `/changes/${change.id}/approve`, { comments: 'fine' });
        await make.ok(admin, 'POST', `/changes/${change.id}/schedule`, {
          plannedStart: '2031-05-01T10:00:00.000Z',
          plannedEnd: '2031-05-01T11:00:00.000Z',
        });
        await make.ok(admin, 'POST', `/changes/${change.id}/start`);
        await make.ok(admin, 'POST', `/changes/${change.id}/${outcome}`, { outcomeNotes: 'Service did not return' });
        expect(await statusOf(change.id)).toBe(expected);

        const history = await make.ok(admin, 'GET', `/changes/${change.id}/history`);
        expect(history.data.length).toBeGreaterThan(2);
        const approvals = await make.ok(admin, 'GET', `/changes/${change.id}/approvals`);
        expect(Array.isArray(approvals.data)).toBe(true);
      }
    });

    it('refuses invalid transitions and missing permissions', async () => {
      const change = await newChange();
      expect((await make.api(admin, 'POST', `/changes/${change.id}/approve`, {})).statusCode).toBeGreaterThanOrEqual(400);
      expect((await make.api(admin, 'POST', `/changes/${change.id}/complete`, {})).statusCode).toBeGreaterThanOrEqual(400);
      expect(
        (await make.api(admin, 'POST', `/changes/${change.id}/fail`, { outcomeNotes: 'no' })).statusCode
      ).toBeGreaterThanOrEqual(400);
      expect((await make.api(admin, 'POST', `/changes/${MISSING}/submit`)).statusCode).toBeGreaterThanOrEqual(400);
      expect((await make.api(requester, 'DELETE', `/changes/${change.id}`, {})).statusCode).toBe(403);
      expect((await make.api(agent, 'POST', `/changes/${change.id}/approve`, {})).statusCode).toBe(403);
    });

    it('tracks tasks from creation to completion', async () => {
      const change = await newChange();
      const task = await make.ok(agent, 'POST', `/changes/${change.id}/tasks`, {
        title: 'Drain the node',
        description: 'Before patching',
        taskType: 'pre_check',
        sortOrder: 1,
        assignedTo: agent.id,
        plannedStart: '2031-06-01T10:00:00.000Z',
        plannedEnd: '2031-06-01T10:30:00.000Z',
        durationMinutes: 30,
        isBlocking: true,
      });
      await make.ok(agent, 'PUT', `/changes/${change.id}/tasks/${task.id}`, {
        title: 'Drain both nodes',
        description: 'Both',
        taskType: 'implementation',
        sortOrder: 2,
        assignedTo: admin.id,
        plannedStart: '2031-06-01T11:00:00.000Z',
        plannedEnd: '2031-06-01T11:30:00.000Z',
        durationMinutes: 20,
        isBlocking: false,
        status: 'pending',
        notes: 'careful',
      });
      expect(await stored('change_tasks', task.id)).toMatchObject({ title: 'Drain both nodes', assigned_to: admin.id });

      await make.ok(admin, 'POST', `/changes/${change.id}/tasks/${task.id}/start`);
      expect(await stored('change_tasks', task.id)).toMatchObject({ status: 'in_progress' });
      await make.ok(admin, 'POST', `/changes/${change.id}/tasks/${task.id}/complete`, { notes: 'drained' });
      expect(await stored('change_tasks', task.id)).toMatchObject({
        status: 'completed',
        notes: 'drained',
        actual_end: expect.any(Date),
      });

      const listed = await make.ok(agent, 'GET', `/changes/${change.id}/tasks`);
      expect(listed.data).toHaveLength(1);
      expect((await make.api(agent, 'DELETE', `/changes/${change.id}/tasks/${task.id}`)).statusCode).toBeLessThan(300);
      expect((await make.ok(agent, 'GET', `/changes/${change.id}/tasks`)).data).toEqual([]);
      expect((await make.api(agent, 'DELETE', `/changes/${change.id}/tasks/${task.id}`)).statusCode).toBe(404);
      expect((await make.api(admin, 'POST', `/changes/${change.id}/tasks/${MISSING}/start`)).statusCode).toBe(404);
    });

    it('keeps comments', async () => {
      const change = await newChange();
      await make.ok(agent, 'POST', `/changes/${change.id}/comments`, { content: 'Window agreed', isInternal: true });
      const listed = await make.ok(agent, 'GET', `/changes/${change.id}/comments`);
      expect(JSON.stringify(listed.data)).toContain('Window agreed');
    });
  });

  describe('CAB meetings', () => {
    it('gather attendees and changes, record the outcome and finish', async () => {
      const change = await newChange({ type: 'normal', cabRequired: true });
      await make.ok(admin, 'POST', `/changes/${change.id}/submit`);

      const pending = await make.ok(manager, 'GET', '/changes/cab-meetings/pending-changes');
      expect(JSON.stringify(pending)).toContain(change.id);

      const meeting = await make.ok(manager, 'POST', '/changes/cab-meetings', {
        title: 'Weekly board',
        description: 'Review',
        meetingDate: '2031-07-01T09:00:00.000Z',
        meetingEnd: '2031-07-01T10:00:00.000Z',
        location: 'Room 1',
        meetingLink: 'https://meet.example.test/cab',
      });
      const base = `/changes/cab-meetings/${meeting.id}`;
      const listed = await make.ok(
        manager,
        'GET',
        `/changes/cab-meetings?status=scheduled&organizer_id=${manager.id}&from_date=2031-01-01&to_date=2031-12-31`
      );
      expect(listed.data.map((row: { id: string }) => row.id)).toEqual([meeting.id]);
      expect((await make.api(manager, 'GET', '/changes/cab-meetings/upcoming')).statusCode).toBe(200);

      await make.ok(manager, 'PUT', base, { title: 'Monthly board', location: 'Room 2', agenda: 'Patches' });
      expect((await make.ok(manager, 'GET', base)).title).toBe('Monthly board');

      await make.ok(manager, 'POST', `${base}/attendees`, { userId: agent.id, role: 'member' });
      await make.ok(manager, 'POST', `${base}/attendees`, { userId: admin.id, role: 'chair' });
      // An invitee may answer for themselves.
      await make.ok(agent, 'PUT', `${base}/attendees/${agent.id}`, { status: 'accepted', notes: 'I will join' });
      // But not for somebody else.
      expect((await make.api(agent, 'PUT', `${base}/attendees/${admin.id}`, { status: 'declined' })).statusCode).toBe(403);
      const attendees = await make.ok(manager, 'GET', `${base}/attendees`);
      expect(attendees.data).toEqual(
        expect.arrayContaining([expect.objectContaining({ user_id: agent.id, attendance_status: 'accepted' })])
      );
      expect((await make.api(manager, 'DELETE', `${base}/attendees/${admin.id}`)).statusCode).toBeLessThan(300);

      await make.ok(manager, 'POST', `${base}/changes`, { changeId: change.id, timeAllocatedMinutes: 15, sortOrder: 1 });
      await make.ok(manager, 'PUT', `${base}/changes/${change.id}`, {
        discussionNotes: 'Low risk',
        timeAllocatedMinutes: 20,
        sortOrder: 2,
      });
      const agendaItems = await make.ok(manager, 'GET', `${base}/changes`);
      expect(agendaItems.data).toHaveLength(1);

      await make.ok(manager, 'POST', `${base}/generate-agenda`);
      await make.ok(manager, 'POST', `${base}/start`);
      expect(await stored('cab_meetings', meeting.id)).toMatchObject({ status: 'in_progress' });
      await make.ok(manager, 'POST', `${base}/minutes`, { minutes: 'Approved the certificate rotation.' });
      await make.ok(manager, 'POST', `${base}/decisions`, { changeId: change.id, decision: 'approved', notes: 'go' });
      await make.ok(manager, 'POST', `${base}/action-items`, {
        description: 'Tell the service desk',
        assigneeId: agent.id,
        dueDate: '2031-07-08T09:00:00.000Z',
      });
      await make.ok(manager, 'POST', `${base}/complete`);
      expect(await stored('cab_meetings', meeting.id)).toMatchObject({ status: 'completed' });

      expect((await make.api(manager, 'DELETE', `${base}/changes/${change.id}`)).statusCode).toBeLessThan(500);
    });

    it('can be cancelled and deleted, and unknown meetings are 404', async () => {
      const meeting = await make.ok(manager, 'POST', '/changes/cab-meetings', {
        title: 'Ad hoc board',
        meetingDate: '2031-08-01T09:00:00.000Z',
      });
      await make.ok(manager, 'POST', `/changes/cab-meetings/${meeting.id}/cancel`);
      expect(await stored('cab_meetings', meeting.id)).toMatchObject({ status: 'cancelled' });
      expect((await make.api(manager, 'DELETE', `/changes/cab-meetings/${meeting.id}`)).statusCode).toBeLessThan(500);

      const unknown = `/changes/cab-meetings/${MISSING}`;
      expect((await make.api(manager, 'GET', unknown)).statusCode).toBe(404);
      expect((await make.api(manager, 'PUT', unknown, { title: 'Ghost board' })).statusCode).toBe(404);
      expect((await make.api(manager, 'DELETE', unknown)).statusCode).toBe(404);
      expect((await make.api(manager, 'POST', `${unknown}/start`)).statusCode).toBeGreaterThanOrEqual(400);
      expect(
        (await make.api(requester, 'POST', '/changes/cab-meetings', { title: 'Mine', meetingDate: '2031-08-01T09:00:00.000Z' }))
          .statusCode
      ).toBe(403);
    });
  });
});
