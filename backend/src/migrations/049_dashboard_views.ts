import type { MigrationDatabase } from './database.js';

export async function migration049DashboardViews(db: MigrationDatabase) {
  await db.query(`
    DO $migration$
    DECLARE target text;
    BEGIN
      FOR target IN SELECT 'tenant_template' UNION ALL SELECT 'tenant_' || replace(slug, '-', '_') FROM public.tenants LOOP
        IF to_regclass(format('%I.users', target)) IS NULL THEN CONTINUE; END IF;
        EXECUTE format($ddl$
          CREATE TABLE IF NOT EXISTS %1$I.dashboard_views (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            owner_id uuid NOT NULL REFERENCES %1$I.users(id) ON DELETE CASCADE,
            name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
            widgets text[] NOT NULL CHECK (cardinality(widgets) BETWEEN 1 AND 4 AND widgets <@ ARRAY['volume','priorities','activity','changes']::text[]),
            days smallint NOT NULL CHECK (days IN (7,14,30)),
            shared boolean NOT NULL DEFAULT false,
            created_at timestamptz NOT NULL DEFAULT now()
          )
        $ddl$, target);
        EXECUTE format('CREATE INDEX IF NOT EXISTS dashboard_views_by_owner ON %I.dashboard_views(owner_id)', target);
      END LOOP;
    END $migration$;
  `);
}
