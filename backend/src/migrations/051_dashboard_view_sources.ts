import type { MigrationDatabase } from './database.js';

export async function migration051DashboardViewSources(db: MigrationDatabase) {
  await db.query(`
    DO $migration$
    DECLARE target text;
    BEGIN
      FOR target IN SELECT 'tenant_template' UNION ALL SELECT 'tenant_' || replace(slug, '-', '_') FROM public.tenants LOOP
        IF to_regclass(format('%I.dashboard_views', target)) IS NULL THEN CONTINUE; END IF;
        EXECUTE format($ddl$
          ALTER TABLE %I.dashboard_views
            ADD COLUMN volume_source text NOT NULL DEFAULT 'issues' CHECK (volume_source IN ('issues','changes')),
            ADD COLUMN activity_source text NOT NULL DEFAULT 'all' CHECK (activity_source IN ('all','issue','request','change'))
        $ddl$, target);
      END LOOP;
    END $migration$;
  `);
}
