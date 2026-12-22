import format from 'pg-format';
import type { MigrationDatabase } from './database.js';

// Both attendee changes and their invitation deliveries commit in the business transaction.
export async function migration053CabInvitations(db: MigrationDatabase) {
  const schemas = await db.query(
    "SELECT nspname FROM pg_namespace WHERE nspname ~ '^tenant_[a-zA-Z0-9_]+$' AND to_regclass(format('%I.cab_meetings',nspname)) IS NOT NULL",
  );
  for (const { nspname } of schemas.rows) {
    const s = format.ident(nspname);
    await db.query(`CREATE TABLE IF NOT EXISTS ${s}.cab_invitation_deliveries (
      notice_id uuid NOT NULL REFERENCES ${s}.notifications(id) ON DELETE CASCADE,
      channel_id uuid NOT NULL REFERENCES ${s}.notification_channels(id) ON DELETE CASCADE,
      status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','delivering','sent','failed','skipped')),
      attempts int NOT NULL DEFAULT 0,
      due_at timestamptz DEFAULT now(), delivered_at timestamptz,
      PRIMARY KEY(notice_id,channel_id)
    );
    CREATE INDEX IF NOT EXISTS cab_invitations_due ON ${s}.cab_invitation_deliveries(due_at) WHERE due_at IS NOT NULL;
    CREATE INDEX IF NOT EXISTS cab_invitation_recipient ON ${s}.notifications(user_id,entity_id,created_at DESC) WHERE event_type='cab.invitation';
    CREATE OR REPLACE FUNCTION ${s}.notify_cab_attendees() RETURNS trigger LANGUAGE plpgsql SET search_path TO pg_catalog AS $fn$
    DECLARE
      meeting record; recipient uuid; audience uuid[]; action text; subject text; notice uuid; visible boolean;
    BEGIN
      IF TG_TABLE_NAME='cab_meetings' THEN
        IF TG_OP='DELETE' THEN meeting:=OLD; action:='cancelled';
        ELSE
          IF (NEW.title,NEW.meeting_date,NEW.meeting_end,NEW.location,NEW.meeting_link,NEW.status)
              IS NOT DISTINCT FROM (OLD.title,OLD.meeting_date,OLD.meeting_end,OLD.location,OLD.meeting_link,OLD.status) THEN RETURN NEW; END IF;
          meeting:=NEW;
          action:=CASE WHEN NEW.status='cancelled' THEN 'cancelled' ELSE 'updated' END;
        END IF;
        SELECT array_agg(user_id) INTO audience FROM ${s}.cab_meeting_attendees WHERE meeting_id=meeting.id;
      ELSE
        IF TG_OP='UPDATE' AND (NEW.role,NEW.attendance_status,NEW.notes) IS NOT DISTINCT FROM (OLD.role,OLD.attendance_status,OLD.notes) THEN RETURN NEW; END IF;
        SELECT m.* INTO meeting FROM ${s}.cab_meetings m WHERE m.id=CASE WHEN TG_OP='DELETE' THEN OLD.meeting_id ELSE NEW.meeting_id END;
        IF NOT FOUND THEN RETURN NULL; END IF;
        audience:=ARRAY[CASE WHEN TG_OP='DELETE' THEN OLD.user_id ELSE NEW.user_id END];
        action:=CASE TG_OP WHEN 'INSERT' THEN 'invited' WHEN 'DELETE' THEN 'withdrawn' ELSE 'attendance_updated' END;
      END IF;
      subject:=CASE action WHEN 'invited' THEN 'CAB invitation' WHEN 'withdrawn' THEN 'CAB invitation withdrawn'
        WHEN 'attendance_updated' THEN 'CAB attendance updated' WHEN 'cancelled' THEN 'CAB meeting cancelled' ELSE 'CAB meeting updated' END;
      FOREACH recipient IN ARRAY coalesce(audience,'{}'::uuid[]) LOOP
        IF NOT EXISTS(SELECT 1 FROM ${s}.users WHERE id=recipient AND status='active') THEN CONTINUE; END IF;
        SELECT NOT EXISTS(SELECT FROM ${s}.notification_channels WHERE type='in_app') OR EXISTS(
          SELECT FROM ${s}.notification_channels c LEFT JOIN ${s}.notification_preferences p
            ON p.channel_id=c.id AND p.user_id=recipient AND p.event_type='cab.invitation'
          WHERE c.type='in_app' AND c.is_active AND coalesce(p.enabled,c.is_default)) INTO visible;
        INSERT INTO ${s}.notifications(user_id,event_type,title,body,entity_type,entity_id,metadata)
          VALUES(recipient,'cab.invitation',left(subject||' · '||meeting.title,500),meeting.meeting_number,
            'cab_meeting',meeting.id,jsonb_build_object('action',action,'title',meeting.title,'number',meeting.meeting_number,
               'startsAt',meeting.meeting_date,'inApp',visible,'href','/my-work/cab/'||meeting.id)) RETURNING id INTO notice;
        INSERT INTO ${s}.cab_invitation_deliveries(notice_id,channel_id)
          SELECT notice,c.id FROM ${s}.notification_channels c LEFT JOIN ${s}.notification_preferences p
            ON p.channel_id=c.id AND p.user_id=recipient AND p.event_type='cab.invitation'
          WHERE c.type<>'in_app' AND c.is_active AND coalesce(p.enabled,c.is_default) ON CONFLICT DO NOTHING;
      END LOOP;
      IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
    END $fn$;
    CREATE OR REPLACE TRIGGER cab_attendee_notice AFTER INSERT OR UPDATE OR DELETE ON ${s}.cab_meeting_attendees
      FOR EACH ROW EXECUTE FUNCTION ${s}.notify_cab_attendees();
    CREATE OR REPLACE TRIGGER cab_meeting_notice BEFORE UPDATE OR DELETE ON ${s}.cab_meetings
      FOR EACH ROW EXECUTE FUNCTION ${s}.notify_cab_attendees();`);
  }
}
