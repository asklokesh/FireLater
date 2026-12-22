import type { MigrationDatabase } from './database.js';

export async function migration044ReportSnapshots(pool: MigrationDatabase): Promise<void> {
  await pool.query(`
    DO $$
    DECLARE target text;
    BEGIN
      FOR target IN SELECT 'tenant_template' UNION ALL SELECT 'tenant_' || replace(slug,'-','_') FROM public.tenants LOOP
        IF to_regclass(format('%I.report_executions',target)) IS NOT NULL THEN
          EXECUTE format('ALTER TABLE %I.report_executions ADD COLUMN IF NOT EXISTS result_data jsonb',target);
        END IF;
      END LOOP;
    END $$;
  `);
}
