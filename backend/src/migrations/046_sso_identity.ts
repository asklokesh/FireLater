import format from 'pg-format';
import type { MigrationDatabase } from './database.js';
import { storeConfiguration } from '../services/sso/configuration.js';

export async function migration046SSOIdentity(db: MigrationDatabase) {
  const schemas = await db.query("SELECT 'tenant_template' AS name UNION ALL SELECT 'tenant_' || replace(slug,'-','_') FROM public.tenants");
  for (const { name } of schemas.rows) {
    const schema = format.ident(name);
    const exists = await db.query("SELECT to_regclass($1) AS active", [schema + '.users']);
    if (!exists.rows[0].active) continue;
    // Migration 026 originally installed provider tables only in the template.
    if (name !== 'tenant_template') {
      await db.query(`CREATE TABLE IF NOT EXISTS ${schema}.sso_providers (LIKE tenant_template.sso_providers INCLUDING ALL)`);
      await db.query(`CREATE TABLE IF NOT EXISTS ${schema}.sso_sessions (LIKE tenant_template.sso_sessions INCLUDING ALL)`);
    }
    await db.query(`CREATE TABLE ${schema}.sso_identities (
      provider_id uuid NOT NULL REFERENCES ${schema}.sso_providers ON DELETE CASCADE,
      subject_hash text NOT NULL, user_id uuid NOT NULL REFERENCES ${schema}.users ON DELETE CASCADE,
      PRIMARY KEY(provider_id,subject_hash), UNIQUE(provider_id,user_id))`);
    await db.query(`ALTER TABLE ${schema}.refresh_tokens ADD COLUMN sso_session_id uuid REFERENCES ${schema}.sso_sessions ON DELETE CASCADE`);
    if (name !== 'tenant_template') await db.query('SELECT public.install_tenant_relations($1,false)', [name]);
    const configs = await db.query(`SELECT id,configuration FROM ${schema}.sso_providers`);
    for (const row of configs.rows) {
      await db.query(`UPDATE ${schema}.sso_providers SET configuration=$2 WHERE id=$1`, [row.id, storeConfiguration(row.configuration)]);
    }
    // Older handlers retained identity-provider tokens and full assertion attributes in session metadata.
    await db.query(`UPDATE ${schema}.sso_sessions SET metadata='{}' WHERE metadata <> '{}'::jsonb`);
  }
}
