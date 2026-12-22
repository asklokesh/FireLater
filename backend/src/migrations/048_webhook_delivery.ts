import format from 'pg-format';
import { encrypt } from '../utils/encryption.js';
import type { MigrationDatabase } from './database.js';

export async function migration048WebhookDelivery(db: MigrationDatabase) {
  // Events and their business records commit together. New workspaces inherit the triggers during provisioning.
  await db.query(`
    CREATE OR REPLACE FUNCTION tenant_template.queue_workspace_webhooks() RETURNS trigger
    LANGUAGE plpgsql SET search_path TO pg_catalog AS $body$
    DECLARE
      row_data jsonb; old_data jsonb; event_names text[] := '{}'; payload jsonb; area text := TG_ARGV[0];
    BEGIN
      IF TG_OP = 'DELETE' THEN row_data := to_jsonb(OLD); ELSE row_data := to_jsonb(NEW); END IF;
      IF TG_OP = 'UPDATE' THEN old_data := to_jsonb(OLD); END IF;
      IF TG_TABLE_NAME = 'issue_comments' THEN
        IF COALESCE((row_data->>'is_internal')::boolean,false) THEN RETURN NULL; END IF;
        event_names := ARRAY['issue.comment_added'];
      ELSIF TG_OP = 'INSERT' THEN event_names := ARRAY[area || '.created'];
      ELSIF TG_OP = 'DELETE' THEN event_names := ARRAY[area || '.deleted'];
      ELSE
        IF area IN ('issue','change','problem','asset') AND
          (row_data - ARRAY['updated_at','sla_snapshot','sla_warnings_sent','sla_paused_minutes','sla_paused_at','response_due_at','resolution_due_at'])
           <> (old_data - ARRAY['updated_at','sla_snapshot','sla_warnings_sent','sla_paused_minutes','sla_paused_at','response_due_at','resolution_due_at'])
        THEN event_names := array_append(event_names,area || '.updated'); END IF;
        IF row_data->>'status' IS DISTINCT FROM old_data->>'status' THEN
          CASE
            WHEN area='issue' AND row_data->>'status' IN ('resolved','closed') THEN event_names:=array_append(event_names,'issue.'||(row_data->>'status'));
            WHEN area='change' AND row_data->>'status' IN ('approved','rejected') THEN event_names:=array_append(event_names,'change.'||(row_data->>'status'));
            WHEN area='change' AND row_data->>'status' IN ('implemented','completed') THEN event_names:=array_append(event_names,'change.implemented');
            WHEN area='problem' AND row_data->>'status'='resolved' THEN event_names:=array_append(event_names,'problem.resolved');
            WHEN area='request' AND row_data->>'status'='completed' THEN event_names:=array_append(event_names,'request.fulfilled');
            ELSE NULL;
          END CASE;
        END IF;
        IF area='issue' AND row_data->>'sla_breached'='true' AND old_data->>'sla_breached' IS DISTINCT FROM 'true'
          THEN event_names:=array_append(event_names,'sla.breached'); END IF;
        IF area='issue' AND jsonb_array_length(coalesce(row_data->'sla_warnings_sent','[]'))>jsonb_array_length(coalesce(old_data->'sla_warnings_sent','[]'))
          THEN event_names:=array_append(event_names,'sla.warning'); END IF;
      END IF;
      IF cardinality(event_names)=0 THEN RETURN NULL; END IF;
      payload := jsonb_strip_nulls(jsonb_build_object('id',row_data->'id','number',COALESCE(row_data->'issue_number',row_data->'request_number',row_data->'change_number',row_data->'problem_number',row_data->'asset_tag'),
        'title',COALESCE(row_data->'title',row_data->'name'),'status',row_data->'status','priority',row_data->'priority','issue_id',row_data->'issue_id'));
      EXECUTE format('INSERT INTO %I.webhook_deliveries(webhook_id,event,payload,status,next_retry_at)
        SELECT w.id,e,jsonb_build_object(''event'',e,''data'',$2),''pending'',now()
        FROM %I.webhooks w CROSS JOIN unnest($1) e WHERE w.is_active AND w.events ? e
          AND NOT EXISTS (SELECT FROM jsonb_each(coalesce(w.filters,''{}''::jsonb)) f
            WHERE NOT (coalesce($2->f.key = f.value,false) OR coalesce(jsonb_typeof(f.value)=''array'' AND f.value @> jsonb_build_array($2->f.key),false)))',
        TG_TABLE_SCHEMA,TG_TABLE_SCHEMA) USING event_names,payload;
      RETURN NULL;
    END $body$;
  `);
  const definition = (
    await db.query(
      "SELECT pg_get_functiondef('tenant_template.queue_workspace_webhooks()'::regprocedure) AS ddl",
    )
  ).rows[0].ddl as string;
  const schemas = await db.query(
    "SELECT nspname FROM pg_namespace WHERE nspname ~ '^tenant_[a-zA-Z0-9_]+$' AND to_regclass(format('%I.webhooks',nspname)) IS NOT NULL",
  );
  for (const { nspname } of schemas.rows) {
    const schema = format.ident(nspname);
    if (nspname !== 'tenant_template')
      await db.query(definition.replaceAll('tenant_template.', schema + '.'));
    await db.query(`ALTER TABLE ${schema}.webhooks ALTER COLUMN secret TYPE text;
      CREATE INDEX IF NOT EXISTS webhook_deliveries_due ON ${schema}.webhook_deliveries(next_retry_at) WHERE status IN ('pending','delivering')`);
    const existing = await db.query(`SELECT id,secret,custom_headers FROM ${schema}.webhooks`);
    for (const hook of existing.rows) {
      const headers = Object.fromEntries(
        Object.entries(hook.custom_headers || {}).map(([key, value]) => [
          key,
          'fl1.' + encrypt(String(value)),
        ]),
      );
      await db.query(`UPDATE ${schema}.webhooks SET secret=$2,custom_headers=$3 WHERE id=$1`, [
        hook.id,
        hook.secret ? 'fl1.' + encrypt(hook.secret) : null,
        JSON.stringify(headers),
      ]);
    }
    const sources = [
      ['issues', 'issue', 'INSERT OR UPDATE'],
      ['issue_comments', 'comment', 'INSERT'],
      ['change_requests', 'change', 'INSERT OR UPDATE'],
      ['problems', 'problem', 'INSERT OR UPDATE'],
      ['assets', 'asset', 'INSERT OR UPDATE OR DELETE'],
      ['service_requests', 'request', 'INSERT OR UPDATE'],
    ];
    for (const [table, area, events] of sources) {
      await db.query(`CREATE OR REPLACE TRIGGER workspace_webhook_event AFTER ${events} ON ${schema}.${table}
        FOR EACH ROW EXECUTE FUNCTION ${schema}.queue_workspace_webhooks('${area}')`);
    }
  }
}
