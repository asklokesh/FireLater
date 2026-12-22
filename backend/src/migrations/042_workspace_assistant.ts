import type { MigrationDatabase } from './database.js';

export async function migration042WorkspaceAssistant(pool: MigrationDatabase): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.assistant_preferences (
      tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
      user_id UUID NOT NULL,
      active_provider TEXT,
      providers JSONB NOT NULL DEFAULT '{}',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (tenant_id, user_id),
      CHECK (active_provider IS NULL OR providers ? active_provider)
    )
  `);
}
