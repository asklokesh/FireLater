import format from 'pg-format';
import type { MigrationDatabase } from './database.js';
import { logger } from '../utils/logger.js';

/**
 * Migration 060: multi-step approvals and fulfillment tasks for catalog requests
 *
 * - catalog_item_approval_steps / catalog_item_tasks: the plan per catalog item.
 * - service_requests.plan: the copy of that plan taken at submission.
 * - request_tasks: the fulfillment tasks of one request.
 * - users.manager_id, catalog_items.fallback_group_id.
 * - request_approvals.updated_at and request_status_history.notes (delegation).
 * - Each existing approval_group_id becomes a one-step plan.
 *
 * tenant_template comes first: tenant tables are cloned from it and
 * install_tenant_relations copies its foreign keys.
 */
export async function migration060RequestApprovalPlans(db: MigrationDatabase): Promise<void> {
  await upgradeTemplate(db);

  const { rows } = await db.query(
    `SELECT nspname FROM pg_namespace
      WHERE nspname LIKE 'tenant\\_%' AND nspname <> 'tenant_template'
        AND to_regclass(format('%I.service_requests', nspname)) IS NOT NULL`
  );
  const tenants = await db.query('SELECT slug FROM public.tenants');
  const registered = new Set(tenants.rows.map((r: { slug: string }) => 'tenant_' + r.slug.replace(/-/g, '_')));

  for (const { nspname } of rows as { nspname: string }[]) {
    logger.info({ schema: nspname }, 'Applying request approval plan migration');
    const s = format.ident(nspname);
    await addColumns(db, s);
    for (const table of ['catalog_item_approval_steps', 'catalog_item_tasks', 'request_tasks']) {
      await db.query(`CREATE TABLE IF NOT EXISTS ${s}.${table} (LIKE tenant_template.${table} INCLUDING ALL)`);
    }
    if (registered.has(nspname)) await db.query('SELECT public.install_tenant_relations($1, false)', [nspname]);
    await convertApprovalGroups(db, s);
  }
}

async function addColumns(db: MigrationDatabase, s: string): Promise<void> {
  await db.query(`
    ALTER TABLE ${s}.users ADD COLUMN IF NOT EXISTS manager_id UUID;
    ALTER TABLE ${s}.catalog_items ADD COLUMN IF NOT EXISTS fallback_group_id UUID;
    ALTER TABLE ${s}.service_requests ADD COLUMN IF NOT EXISTS plan JSONB;
    ALTER TABLE ${s}.request_approvals ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
    ALTER TABLE ${s}.request_status_history ADD COLUMN IF NOT EXISTS notes TEXT;
  `);
}

async function upgradeTemplate(db: MigrationDatabase): Promise<void> {
  const s = 'tenant_template';
  await addColumns(db, s);
  await db.query(`
    ALTER TABLE ${s}.users DROP CONSTRAINT IF EXISTS users_manager_id_fkey;
    ALTER TABLE ${s}.users ADD CONSTRAINT users_manager_id_fkey
      FOREIGN KEY (manager_id) REFERENCES ${s}.users(id) ON DELETE SET NULL;
    ALTER TABLE ${s}.catalog_items DROP CONSTRAINT IF EXISTS catalog_items_fallback_group_id_fkey;
    ALTER TABLE ${s}.catalog_items ADD CONSTRAINT catalog_items_fallback_group_id_fkey
      FOREIGN KEY (fallback_group_id) REFERENCES ${s}.groups(id) ON DELETE SET NULL;

    CREATE TABLE IF NOT EXISTS ${s}.catalog_item_approval_steps (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      item_id UUID NOT NULL REFERENCES ${s}.catalog_items(id) ON DELETE CASCADE,
      step_number INTEGER NOT NULL,
      name VARCHAR(255) NOT NULL,
      approver_type VARCHAR(10) NOT NULL CHECK (approver_type IN ('user', 'group', 'manager')),
      approver_user_id UUID REFERENCES ${s}.users(id) ON DELETE SET NULL,
      approver_group_id UUID REFERENCES ${s}.groups(id) ON DELETE SET NULL,
      mode VARCHAR(3) NOT NULL DEFAULT 'any' CHECK (mode IN ('any', 'all')),
      condition JSONB,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (item_id, step_number)
    );

    CREATE TABLE IF NOT EXISTS ${s}.catalog_item_tasks (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      item_id UUID NOT NULL REFERENCES ${s}.catalog_items(id) ON DELETE CASCADE,
      task_key VARCHAR(64) NOT NULL,
      name VARCHAR(255) NOT NULL,
      description TEXT,
      group_id UUID REFERENCES ${s}.groups(id) ON DELETE SET NULL,
      due_offset_days INTEGER,
      required BOOLEAN NOT NULL DEFAULT true,
      depends_on TEXT[] NOT NULL DEFAULT '{}',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (item_id, task_key)
    );

    CREATE TABLE IF NOT EXISTS ${s}.request_tasks (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      request_id UUID NOT NULL REFERENCES ${s}.service_requests(id) ON DELETE CASCADE,
      task_key VARCHAR(64) NOT NULL,
      name VARCHAR(255) NOT NULL,
      description TEXT,
      group_id UUID REFERENCES ${s}.groups(id) ON DELETE SET NULL,
      due_offset_days INTEGER,
      required BOOLEAN NOT NULL DEFAULT true,
      depends_on TEXT[] NOT NULL DEFAULT '{}',
      sort_order INTEGER NOT NULL DEFAULT 0,
      status VARCHAR(20) NOT NULL DEFAULT 'waiting'
        CHECK (status IN ('waiting', 'open', 'in_progress', 'completed', 'cancelled')),
      assigned_to UUID REFERENCES ${s}.users(id) ON DELETE SET NULL,
      due_date TIMESTAMPTZ,
      opened_at TIMESTAMPTZ,
      started_at TIMESTAMPTZ,
      completed_at TIMESTAMPTZ,
      completed_by UUID REFERENCES ${s}.users(id) ON DELETE SET NULL,
      notes TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (request_id, task_key)
    );

    CREATE INDEX IF NOT EXISTS idx_request_tasks_assignee ON ${s}.request_tasks(assigned_to, status);
    CREATE INDEX IF NOT EXISTS idx_request_tasks_group ON ${s}.request_tasks(group_id, status);
  `);
  await convertApprovalGroups(db, s);
}

async function convertApprovalGroups(db: MigrationDatabase, s: string): Promise<void> {
  await db.query(`
    INSERT INTO ${s}.catalog_item_approval_steps (item_id, step_number, name, approver_type, approver_group_id, mode)
    SELECT id, 1, 'Approval', 'group', approval_group_id, 'any'
      FROM ${s}.catalog_items WHERE approval_group_id IS NOT NULL
    ON CONFLICT (item_id, step_number) DO NOTHING
  `);
}
