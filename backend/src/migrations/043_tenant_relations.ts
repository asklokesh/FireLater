import type { MigrationDatabase } from './database.js';

// CREATE TABLE LIKE INCLUDING ALL copies indexes and checks. Foreign keys and
// triggers must be installed after both the referenced tables and their seeds exist.
export async function migration043TenantRelations(db: MigrationDatabase) {
  await db.query(`
    CREATE OR REPLACE FUNCTION public.install_tenant_relations(target_schema text, fresh boolean)
    RETURNS void LANGUAGE plpgsql SET search_path TO pg_catalog AS $fn$
    DECLARE
      spec record;
      definition text;
    BEGIN
      IF target_schema !~ '^tenant_[a-zA-Z0-9_]+$' OR target_schema = 'tenant_template' THEN
        RAISE EXCEPTION 'Invalid tenant schema';
      END IF;
      FOR spec IN
        SELECT c.conname, t.relname, pg_get_constraintdef(c.oid) AS ddl
        FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'tenant_template' AND c.contype = 'f'
        ORDER BY t.relname, c.conname
      LOOP
        IF to_regclass(format('%I.%I',target_schema,spec.relname)) IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass(format('%I.%I',target_schema,spec.relname))
          AND conname = spec.conname
        ) THEN
          definition := replace(spec.ddl,'tenant_template.',quote_ident(target_schema)||'.');
          EXECUTE format('ALTER TABLE %I.%I ADD CONSTRAINT %I %s %s',target_schema,spec.relname,
            spec.conname,definition,CASE WHEN fresh THEN '' ELSE 'NOT VALID' END);
        END IF;
      END LOOP;
      FOR spec IN
        SELECT t.tgname, rel.relname, pg_get_triggerdef(t.oid) AS ddl, pg_get_functiondef(t.tgfoid) AS func
        FROM pg_trigger t JOIN pg_class rel ON rel.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = rel.relnamespace
        WHERE n.nspname = 'tenant_template' AND NOT t.tgisinternal
      LOOP
        IF to_regclass(format('%I.%I',target_schema,spec.relname)) IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass(format('%I.%I',target_schema,spec.relname))
          AND tgname = spec.tgname
        ) THEN
          EXECUTE replace(spec.func,'tenant_template.',quote_ident(target_schema)||'.');
          EXECUTE replace(spec.ddl,'tenant_template.',quote_ident(target_schema)||'.');
        END IF;
      END LOOP;
    END
    $fn$;
    SELECT public.install_tenant_relations('tenant_' || replace(slug,'-','_'), false) FROM public.tenants;
  `);
}
