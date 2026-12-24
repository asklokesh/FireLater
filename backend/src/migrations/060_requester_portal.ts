import type { MigrationDatabase } from './database.js';
import { logger } from '../utils/logger.js';

/**
 * Migration 060: commenting gets its own permission.
 *
 * Adds issues:comment and requests:comment and grants them to the built-in roles, so a
 * requester can reply to a ticket without being able to update it. Applies to
 * tenant_template (cloned for new tenants) and every existing tenant. Safe to repeat.
 */
export async function migration060RequesterPortal(pool: MigrationDatabase): Promise<void> {
  const schemas = (await pool.query(`SELECT nspname FROM pg_namespace WHERE nspname LIKE 'tenant\\_%'`))
    .rows.map((r: { nspname: string }) => r.nspname);

  for (const schema of schemas) {
    // tenantService.getSchemaName() only emits letters, digits and underscores.
    if (!/^tenant_[A-Za-z0-9_]+$/.test(schema)) throw new Error(`Unexpected tenant schema name: ${schema}`);
    if (!(await pool.query('SELECT to_regclass($1) AS t', [`"${schema}".permissions`])).rows[0].t) continue;

    await pool.query(`
      INSERT INTO "${schema}".permissions (resource, action, description) VALUES
        ('issues', 'comment', 'Reply to and attach files to issues'),
        ('requests', 'comment', 'Reply to and attach files to service requests')
      ON CONFLICT (resource, action) DO NOTHING
    `);
    await pool.query(`
      INSERT INTO "${schema}".role_permissions (role_id, permission_id)
      SELECT r.id, p.id FROM "${schema}".roles r, "${schema}".permissions p
      WHERE r.name IN ('admin', 'manager', 'agent', 'requester')
        AND p.action = 'comment' AND p.resource IN ('issues', 'requests')
      ON CONFLICT DO NOTHING
    `);
  }

  logger.info('Migration 060 completed: requester portal permissions');
}
