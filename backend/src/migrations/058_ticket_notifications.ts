import type { MigrationDatabase } from './database.js';
import { TICKET_TEMPLATES } from '../services/ticket-templates.js';
import { logger } from '../utils/logger.js';

// ============================================
// MIGRATION 058: Ticket notifications and watchers
// ============================================
// tenant_template is cloned (tables and rows) for new tenants; existing tenants
// are updated in place.

export async function migration058TicketNotifications(pool: MigrationDatabase): Promise<void> {
  await applyToSchema(pool, 'tenant_template');

  const tenants = await pool.query(`SELECT slug FROM tenants`);
  for (const tenant of tenants.rows) {
    // Same naming as tenantService.getSchemaName; importing it would open Redis
    // and keep the migration runner from exiting.
    await applyToSchema(pool, `tenant_${tenant.slug.replace(/[^a-z0-9-]/gi, '').replace(/-/g, '_')}`);
  }

  logger.info('Migration 058 completed: ticket notifications and watchers');
}

async function applyToSchema(pool: MigrationDatabase, schema: string): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.ticket_watchers (
      ticket_type VARCHAR(20) NOT NULL CHECK (ticket_type IN ('issue', 'request')),
      ticket_id UUID NOT NULL,
      user_id UUID NOT NULL REFERENCES ${schema}.users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      PRIMARY KEY (ticket_type, ticket_id, user_id)
    );

    -- The workflow add_comment action writes this column; without it, it always failed.
    ALTER TABLE ${schema}.issue_comments ADD COLUMN IF NOT EXISTS is_system BOOLEAN DEFAULT false;
    ALTER TABLE ${schema}.request_comments ADD COLUMN IF NOT EXISTS is_system BOOLEAN DEFAULT false;

    CREATE INDEX IF NOT EXISTS idx_notification_deliveries_event
      ON ${schema}.notification_deliveries ((metadata->>'eventId'));
  `);

  // Preferences are stored per channel, so users need channels to switch off.
  await pool.query(`
    INSERT INTO ${schema}.notification_channels (name, type, is_default)
    SELECT v.name, v.type, true
    FROM (VALUES ('In-app', 'in_app'), ('Email', 'email')) AS v(name, type)
    WHERE NOT EXISTS (SELECT 1 FROM ${schema}.notification_channels c WHERE c.type = v.type)
  `);

  for (const [eventType, template] of Object.entries(TICKET_TEMPLATES)) {
    await pool.query(
      `INSERT INTO ${schema}.notification_templates (event_type, channel_type, subject, body_template)
       VALUES ($1, 'email', $2, $3)
       ON CONFLICT (event_type, channel_type) DO NOTHING`,
      [eventType, template.subject, template.body]
    );
  }
}
