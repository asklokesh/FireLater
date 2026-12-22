import type { MigrationDatabase } from './database.js';

export async function migration047ImportInput(db: MigrationDatabase) {
  await db.query(`ALTER TABLE public.migration_jobs ADD COLUMN IF NOT EXISTS source_data BYTEA,
    ADD COLUMN IF NOT EXISTS preview_data JSONB;
    CREATE INDEX IF NOT EXISTS migration_source_identity ON public.migration_imported_records(tenant_id,entity_type,source_id);`);
}
