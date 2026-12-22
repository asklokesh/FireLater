import type { MigrationDatabase } from './database.js';

export async function migration055ImportRecordItems(db: MigrationDatabase) {
  await db.query(`CREATE TABLE public.migration_record_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    imported_record_id uuid NOT NULL REFERENCES public.migration_imported_records(id) ON DELETE CASCADE,
    migration_job_id uuid NOT NULL REFERENCES public.migration_jobs(id) ON DELETE CASCADE,
    item_type text NOT NULL CHECK (item_type IN ('history','attachment')),
    source_id text NOT NULL, fingerprint char(64) NOT NULL,
    occurred_at timestamptz NOT NULL, internal boolean NOT NULL,
    data jsonb NOT NULL, attachment_id uuid,
    UNIQUE(imported_record_id,item_type,source_id)
  )`);
}
