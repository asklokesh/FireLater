import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { pool } from '../../src/config/database.js';
import { tenantService } from '../../src/services/tenant.js';
import { cabMeetingService } from '../../src/services/cabMeetings.js';
import { deliverCabInvitations, getCabInvitation } from '../../src/services/cab-invitations.js';
import { emailService } from '../../src/services/email.js';
import { notificationService } from '../../src/services/notifications.js';

const url = vi.hoisted(() => {
  const value = process.env.RELEASE_TEST_DATABASE_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
describe.skipIf(!url)('CAB invitations and delivery', () => {
  const slug = 'cab-' + randomUUID().slice(0, 8),
    schema = tenantService.getSchemaName(slug);
  let owner: string, first: string, second: string, external: string, meeting: string;
  beforeAll(async () => {
    await tenantService.create({
      slug,
      name: 'CAB invitations',
      adminName: 'Chair',
      adminEmail: 'chair@example.test',
      adminPassword: randomUUID() + 'Aa1!',
    });
    // Start without the default channels so only the CAB test channel delivers.
    await pool.query(`DELETE FROM ${schema}.notification_channels WHERE name IN ('In-app','Email')`);
    owner = (await pool.query(`SELECT id FROM ${schema}.users WHERE email='chair@example.test'`)).rows[0].id;
    const members = await pool.query(
      `INSERT INTO ${schema}.users(name,email,status) VALUES ('First','first@example.test','active'),('Second','second@example.test','active') RETURNING id`,
    );
    [first, second] = members.rows.map((row) => row.id);
    meeting = (
      (await cabMeetingService.create(slug, owner, {
        title: 'Release review',
        meetingDate: '2030-09-15T12:00:00Z',
        meetingLink: 'https://example.test/cab',
      })) as { id: string }
    ).id;
    external = (
      await pool.query(
        `INSERT INTO ${schema}.notification_channels(name,type,is_default) VALUES ('CAB email','email',true) RETURNING id`,
      )
    ).rows[0].id;
  });
  afterAll(async () => {
    try {
      await tenantService.delete(slug);
    } finally {
      await pool.end();
      vi.restoreAllMocks();
    }
  });
  it('commits one notice per attendee, respects preferences and retries only failed recipient deliveries', async () => {
    await pool.query(
      `INSERT INTO ${schema}.notification_preferences(user_id,event_type,channel_id,enabled) VALUES ($1,'cab.invitation',$2,false)`,
      [second, external],
    );
    const tx = await pool.connect();
    try {
      await tx.query('BEGIN');
      await tx.query(
        `INSERT INTO ${schema}.cab_meeting_attendees(meeting_id,user_id,role) VALUES($1,$2,'guest')`,
        [meeting, first],
      );
      await tx.query('ROLLBACK');
    } finally {
      tx.release();
    }
    await expect(getCabInvitation(slug, meeting, first)).rejects.toThrow();
    await cabMeetingService.addAttendee(slug, meeting, first);
    await cabMeetingService.addAttendee(slug, meeting, second);
    await expect(cabMeetingService.addAttendee(slug, meeting, first)).rejects.toThrow('already an attendee');
    const received = await notificationService.list(slug, first, { page: 1, perPage: 10 });
    expect(received.total).toBe(1);
    expect(received.notifications[0].metadata.href).toBe('/my-work/cab/' + meeting);
    const email = vi
      .spyOn(emailService, 'sendNotificationEmail')
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    await Promise.all([deliverCabInvitations(slug), deliverCabInvitations(slug)]);
    expect(email).toHaveBeenCalledTimes(1);
    expect(email.mock.calls[0][0]).toBe('first@example.test');
    expect(email.mock.calls[0][2]).toContain('/my-work/cab/' + meeting);
    await pool.query(`UPDATE ${schema}.cab_invitation_deliveries SET due_at=now() WHERE status='pending'`);
    await deliverCabInvitations(slug);
    await deliverCabInvitations(slug);
    expect(email).toHaveBeenCalledTimes(2);
    const ledger = await pool.query(
      `SELECT status,attempts FROM ${schema}.cab_invitation_deliveries WHERE channel_id=$1`,
      [external],
    );
    expect(ledger.rows).toEqual([{ status: 'sent', attempts: 2 }]);
  });
  it('updates attendance and schedule once per effective change and removes private meeting details on withdrawal', async () => {
    await cabMeetingService.updateAttendeeStatus(slug, meeting, first, 'accepted');
    await cabMeetingService.updateAttendeeStatus(slug, meeting, first, 'accepted');
    await cabMeetingService.update(slug, meeting, { meetingDate: '2030-09-16T12:00:00Z' });
    await cabMeetingService.update(slug, meeting, { meetingDate: '2030-09-16T12:00:00Z' });
    await cabMeetingService.removeAttendee(slug, meeting, first);
    const notices = await notificationService.list(slug, first, { page: 1, perPage: 10 });
    expect(notices.notifications.map((n) => n.metadata.action).sort()).toEqual([
      'attendance_updated',
      'invited',
      'updated',
      'withdrawn',
    ]);
    expect(await getCabInvitation(slug, meeting, first)).toMatchObject({
      status: 'withdrawn',
      meetingLink: null,
    });
    expect(await getCabInvitation(slug, meeting, second)).toMatchObject({
      status: 'scheduled',
      meetingLink: 'https://example.test/cab',
    });
    await expect(getCabInvitation(slug, meeting, randomUUID())).rejects.toThrow();
  });
  it('honors an inbox opt-out and a channel preference disabled between scheduling and delivery', async () => {
    const inbox = (
      await pool.query(
        `INSERT INTO ${schema}.notification_channels(name,type,is_active,is_default) VALUES ('CAB inbox','in_app',true,true) RETURNING id`,
      )
    ).rows[0].id;
    await pool.query(
      `INSERT INTO ${schema}.notification_preferences(user_id,event_type,channel_id,enabled) VALUES($1,'cab.invitation',$2,false)`,
      [first, inbox],
    );
    const before = await notificationService.getUnreadCount(slug, first);
    await cabMeetingService.addAttendee(slug, meeting, first);
    expect(await notificationService.getUnreadCount(slug, first)).toBe(before);
    const notice = (
      await pool.query(
        `SELECT id FROM ${schema}.notifications WHERE user_id=$1 AND metadata->>'inApp'='false' ORDER BY created_at DESC LIMIT 1`,
        [first],
      )
    ).rows[0].id;
    await pool.query(
      `INSERT INTO ${schema}.notification_preferences(user_id,event_type,channel_id,enabled) VALUES($1,'cab.invitation',$2,false)
      ON CONFLICT(user_id,event_type,channel_id) DO UPDATE SET enabled=false`,
      [first, external],
    );
    await deliverCabInvitations(slug);
    expect(
      (
        await pool.query(`SELECT status FROM ${schema}.cab_invitation_deliveries WHERE notice_id=$1`, [
          notice,
        ])
      ).rows,
    ).toEqual([{ status: 'skipped' }]);
  });
});
