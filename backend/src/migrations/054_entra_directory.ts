import format from 'pg-format';
import type { MigrationDatabase } from './database.js';

export async function migration054EntraDirectory(db: MigrationDatabase) {
  const schemas = await db.query(
    "SELECT 'tenant_template' AS name UNION ALL SELECT 'tenant_' || replace(slug,'-','_') FROM public.tenants",
  );
  for (const { name } of schemas.rows) {
    const s = format.ident(name);
    if (!(await db.query('SELECT to_regclass($1) AS users', [s + '.users'])).rows[0].users) continue;
    await db.query(`CREATE TABLE ${s}.directory_config (
      singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), token_hash text, graph_tenant_id uuid,
      client_id uuid, client_secret text, revision bigint NOT NULL DEFAULT 0, reconciled_at timestamptz);
      CREATE TABLE ${s}.directory_users (
        user_id uuid PRIMARY KEY REFERENCES ${s}.users ON DELETE CASCADE, external_id text UNIQUE,
        graph_owned boolean NOT NULL DEFAULT false, profile jsonb NOT NULL DEFAULT '{}', deleted boolean NOT NULL DEFAULT false, session_version int NOT NULL DEFAULT 1);
      CREATE TABLE ${s}.directory_groups (
        group_id uuid PRIMARY KEY REFERENCES ${s}.groups ON DELETE CASCADE, external_id text UNIQUE,
        graph_owned boolean NOT NULL DEFAULT false, deleted boolean NOT NULL DEFAULT false);
      CREATE TABLE ${s}.directory_memberships (
        group_id uuid REFERENCES ${s}.directory_groups ON DELETE CASCADE, user_id uuid REFERENCES ${s}.directory_users ON DELETE CASCADE,
        PRIMARY KEY(group_id,user_id));
      CREATE TABLE ${s}.directory_previews (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_by uuid NOT NULL REFERENCES ${s}.users,
        revision bigint NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), snapshot jsonb NOT NULL, plan jsonb NOT NULL);`);
  }
}
