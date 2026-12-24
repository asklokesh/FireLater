import format from 'pg-format';
import type { MigrationDatabase } from './database.js';

// ============================================
// MIGRATION 060: Workflow automation
// ============================================
// Loop depth on workflow-made changes, group balancing, scheduled rules, and a
// default category for issues created from email. Existing workspaces get their
// active rules paused until an administrator reviews them.

export async function migration060WorkflowAutomation(db: MigrationDatabase) {
  const schemas = await db.query(
    "SELECT nspname FROM pg_namespace WHERE nspname ~ '^tenant_[a-z0-9_]+$' AND to_regclass(format('%I.workflow_rules',nspname)) IS NOT NULL",
  );
  for (const { nspname } of schemas.rows) await installWorkflowAutomation(db, nspname);
}

export async function installWorkflowAutomation(db: MigrationDatabase, schemaName: string) {
  const s = format.ident(schemaName);
  await db.query(`
    ALTER TABLE ${s}.workflow_rules
      ADD COLUMN IF NOT EXISTS run_on_rule_changes boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS paused_for_review boolean NOT NULL DEFAULT false;
    ALTER TABLE ${s}.workflow_events
      ADD COLUMN IF NOT EXISTS depth integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS origin_rule_id uuid;
    CREATE TABLE IF NOT EXISTS ${s}.workflow_round_robin (
      group_id uuid PRIMARY KEY, last_user_id uuid, updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS ${s}.workflow_scheduled_runs (
      rule_id uuid NOT NULL, entity_id uuid NOT NULL, rule_revision text NOT NULL,
      ran_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (rule_id, entity_id)
    );
    ALTER TABLE IF EXISTS ${s}.email_configs ADD COLUMN IF NOT EXISTS default_category_id uuid;

    CREATE OR REPLACE FUNCTION ${s}.capture_workflow_event() RETURNS trigger
    LANGUAGE plpgsql SET search_path TO pg_catalog AS $fn$
    DECLARE
      kind text := TG_ARGV[0]; triggers text[]; current_data jsonb; prior_data jsonb;
      chain integer := COALESCE(NULLIF(current_setting('firelater.workflow_depth',true),''),'0')::integer;
      origin uuid := NULLIF(current_setting('firelater.workflow_rule',true),'')::uuid;
      wanted text[] := ARRAY['id','title','description','priority','status','impact','urgency','severity','category','category_id',
        'assigned_to','assigned_group','implementer_id','fulfillment_group_id','reporter_id','requester_id','requested_for_id',
        'source','type','change_type','risk_level','application_id','environment_id','notes','root_cause','workaround',
        'resolution','tags','rca_data','financial_impact_estimated','financial_impact_actual','financial_impact_currency',
        'financial_impact_notes','cost_breakdown','planned_start','planned_end','catalog_item_id','problem_type','issue_type'];
    BEGIN
      IF current_setting('firelater.suppress_workflow',true) = 'on' OR NOT EXISTS
        (SELECT 1 FROM ${s}.workflow_rules WHERE is_active AND entity_type=kind AND trigger_type <> 'scheduled')
      THEN RETURN NULL; END IF;
      SELECT jsonb_object_agg(key,value) INTO current_data FROM jsonb_each(to_jsonb(NEW)) WHERE key=ANY(wanted);
      IF TG_OP='INSERT' THEN triggers := ARRAY['on_create'];
      ELSE
        SELECT jsonb_object_agg(key,value) INTO prior_data FROM jsonb_each(to_jsonb(OLD)) WHERE key=ANY(wanted);
        IF prior_data = current_data THEN RETURN NULL; END IF;
        triggers := ARRAY['on_update'];
        IF current_data->'status' IS DISTINCT FROM prior_data->'status' THEN triggers := array_append(triggers,'on_status_change'); END IF;
        IF (current_data->'assigned_to',current_data->'assigned_group',current_data->'implementer_id',current_data->'fulfillment_group_id')
          IS DISTINCT FROM (prior_data->'assigned_to',prior_data->'assigned_group',prior_data->'implementer_id',prior_data->'fulfillment_group_id')
        THEN triggers := array_append(triggers,'on_assignment'); END IF;
      END IF;
      -- A change made by a rule (depth > 0) only reaches rules that opted in to it.
      INSERT INTO ${s}.workflow_events(entity_type,entity_id,trigger_type,event_data,rules,depth,origin_rule_id)
        SELECT kind,NEW.id,t.trigger_type,current_data,
          jsonb_agg(jsonb_build_object('id',w.id,'revision',w.xmin::text) ORDER BY w.execution_order,w.created_at DESC,w.id),
          chain,origin
        FROM unnest(triggers) WITH ORDINALITY t(trigger_type,sort_order)
        JOIN ${s}.workflow_rules w ON w.is_active AND w.entity_type=kind AND w.trigger_type=t.trigger_type
          AND (chain = 0 OR w.run_on_rule_changes)
        GROUP BY t.trigger_type,t.sort_order ORDER BY t.sort_order;
      RETURN NULL;
    END $fn$;
  `);
  // The template only seeds new workspaces; nothing in it has ever run.
  if (schemaName !== 'tenant_template') {
    await db.query(`UPDATE ${s}.workflow_rules SET is_active=false, paused_for_review=true WHERE is_active`);
  }
}
