import { pool } from '../config/database.js';
import { tenantService } from './tenant.js';
import { notificationDeliveryService } from './notification-delivery.js';
import { NotFoundError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { DEFAULT_LANGUAGE, languageOf, translate, type Language } from '../i18n/index.js';

export async function getCabInvitation(tenant: string, meetingId: string, userId: string) {
  const s = tenantService.getSchemaName(tenant);
  const { rows } = await pool.query(
    `WITH attendee AS (
    SELECT m.id,m.title,m.meeting_number AS number,m.meeting_date AS "startsAt",m.meeting_end AS "endsAt",
      m.status,m.location,CASE WHEN m.status IN ('scheduled','in_progress') THEN m.meeting_link END AS "meetingLink",
      a.attendance_status AS attendance,a.role
    FROM ${s}.cab_meetings m JOIN ${s}.cab_meeting_attendees a ON a.meeting_id=m.id
    WHERE m.id=$1 AND a.user_id=$2
  ), last_notice AS (
    SELECT n.metadata FROM ${s}.notifications n
    WHERE n.event_type='cab.invitation' AND n.entity_id=$1 AND n.user_id=$2 ORDER BY n.created_at DESC,n.id DESC LIMIT 1
  ) SELECT * FROM attendee UNION ALL
    SELECT $1::uuid,metadata->>'title',metadata->>'number',(metadata->>'startsAt')::timestamptz,NULL,
      CASE WHEN metadata->>'action'='cancelled' THEN 'cancelled' ELSE 'withdrawn' END,NULL,NULL,NULL,NULL
    FROM last_notice WHERE NOT EXISTS (SELECT FROM attendee)`,
    [meetingId, userId],
  );
  if (!rows[0]) throw new NotFoundError('CAB invitation', meetingId);
  return rows[0];
}

const CAB_SUBJECTS: Record<string, string> = {
  invited: 'cabInvited', withdrawn: 'cabWithdrawn', attendance_updated: 'cabAttendanceUpdated',
  cancelled: 'cabCancelled', updated: 'cabUpdated',
};

/** The stored title is "<what happened> · <meeting>" in English; only the first part is ours to translate. */
export function localizedCabTitle(
  notice: { title: string; metadata?: { action?: string; title?: string } },
  language: Language,
) {
  const key = CAB_SUBJECTS[notice.metadata?.action ?? ''];
  if (language === DEFAULT_LANGUAGE || !key || !notice.metadata?.title) return notice.title;
  return `${translate(language, 'email', key)} · ${notice.metadata.title}`;
}

export async function deliverCabInvitations(tenant: string) {
  const s = tenantService.getSchemaName(tenant);
  const { rows } = await pool.query(`WITH due AS (
    SELECT notice_id,channel_id FROM ${s}.cab_invitation_deliveries WHERE due_at<=now()
    ORDER BY due_at LIMIT 8 FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE ${s}.cab_invitation_deliveries d SET status='delivering',attempts=attempts+1,due_at=now()+interval '5 minutes'
    FROM due WHERE (d.notice_id,d.channel_id)=(due.notice_id,due.channel_id)
    RETURNING d.notice_id,d.channel_id,d.attempts
  ) SELECT d.*,n.user_id,n.title,n.body,n.metadata,n.entity_id,u.name,u.email,u.preferred_language,c.type,c.config,
    (u.status='active' AND c.is_active AND coalesce(p.enabled,c.is_default)) AS enabled
    FROM claimed d JOIN ${s}.notifications n ON n.id=d.notice_id JOIN ${s}.users u ON u.id=n.user_id
    JOIN ${s}.notification_channels c ON c.id=d.channel_id LEFT JOIN ${s}.notification_preferences p
      ON p.channel_id=c.id AND p.user_id=u.id AND p.event_type='cab.invitation'`);
  await Promise.all(
    rows.map(async (row) => {
      let status = 'skipped';
      if (row.enabled) {
        const url = new URL(
          '/my-work/cab/' + row.entity_id,
          process.env.APP_BASE_URL || 'http://localhost:3000',
        ).href;
        const payload = {
          id: row.notice_id,
          eventType: 'cab.invitation',
          entityType: 'cab_meeting',
          entityId: row.entity_id,
          title: localizedCabTitle(row, languageOf(row.preferred_language) ?? DEFAULT_LANGUAGE),
          body: row.body + ' · ' + row.metadata.startsAt + '\n' + url,
          user: { id: row.user_id, name: row.name, email: row.email, language: row.preferred_language },
          metadata: { ...row.metadata, url },
        };
        try {
          const result = await notificationDeliveryService.deliverToChannel(
            tenant,
            { id: row.channel_id, type: row.type, config: row.config },
            payload,
          );
          status = result.success ? 'sent' : 'failed';
        } catch {
          status = 'failed';
        }
        if (status === 'failed' && row.attempts < 5) status = 'pending';
      }
      await pool.query(
        `UPDATE ${s}.cab_invitation_deliveries SET status=$4,
      due_at=CASE WHEN $4='pending' THEN now()+($5::int*interval '1 second') END,
      delivered_at=CASE WHEN $4='sent' THEN now() END
      WHERE notice_id=$1 AND channel_id=$2 AND attempts=$3 AND status='delivering'`,
        [row.notice_id, row.channel_id, row.attempts, status, 2 ** row.attempts * 5],
      );
    }),
  );
  return rows.length;
}

export async function dispatchCabInvitations() {
  const { rows } = await pool.query("SELECT slug FROM public.tenants WHERE status='active' ORDER BY slug");
  for (const row of rows) {
    try {
      await deliverCabInvitations(row.slug);
    } catch {
      logger.error({ tenant: row.slug }, 'Could not dispatch CAB invitations');
    }
  }
}
