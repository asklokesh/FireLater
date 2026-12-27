import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { pool } from '../../config/database.js';
import { tenantService } from '../tenant.js';
import { auditService } from '../audit.js';
import { tokenRevocation } from '../token-revocation.js';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from '../../utils/errors.js';
import { encrypt } from '../../utils/encryption.js';
import { emitCacheEvent } from '../cache-events.js';

export const userUrn = 'urn:ietf:params:scim:schemas:core:2.0:User';
export const enterpriseUrn = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
const profileFields = {
  title: true,
  userType: true,
  preferredLanguage: true,
  locale: true,
  timezone: true,
  emails: true,
  phoneNumbers: true,
  addresses: true,
};
export const groupUrn = 'urn:ietf:params:scim:schemas:core:2.0:Group';
export const errorUrn = 'urn:ietf:params:scim:api:messages:2.0:Error';
export type Kind = 'Users' | 'Groups';
export interface Directory {
  db: PoolClient;
  s: string;
  changed?: boolean;
  /** Sign-ins ended by this transaction, audited once it has committed. */
  revoked?: Array<{ userId: string; sessionIds: string[]; tokens: number }>;
}
export const externalId = z.string().trim().min(1).max(255);
const name = z.string().trim().min(1).max(255);
const active = z.union([
  z.boolean(),
  z.enum(['True', 'False', 'true', 'false']).transform((v) => v.toLowerCase() === 'true'),
]);
export const userInput = z.object({
  externalId: externalId.optional(),
  userName: z
    .email()
    .max(255)
    .transform((v) => v.toLowerCase()),
  displayName: name.optional(),
  name: z
    .object({ formatted: name.optional(), givenName: name.optional(), familyName: name.optional() })
    .optional(),
  active: active.default(true),
  title: z.string().max(255).optional(),
  userType: z.string().max(255).optional(),
  preferredLanguage: z.string().max(80).optional(),
  locale: z.string().max(80).optional(),
  timezone: z.string().max(100).optional(),
  emails: z
    .array(
      z.object({
        type: z.string().max(50).optional(),
        primary: z.boolean().optional(),
        value: z.email().max(255),
      }),
    )
    .max(20)
    .optional(),
  phoneNumbers: z
    .array(
      z.object({
        type: z.string().max(50).optional(),
        primary: z.boolean().optional(),
        value: z.string().max(100),
      }),
    )
    .max(20)
    .optional(),
  addresses: z
    .array(
      z.object({
        type: z.string().max(50).optional(),
        primary: z.boolean().optional(),
        streetAddress: z.string().max(1000).optional(),
        postalCode: z.string().max(50).optional(),
        locality: z.string().max(120).optional(),
        region: z.string().max(120).optional(),
        country: z.string().max(120).optional(),
      }),
    )
    .max(20)
    .optional(),
  [enterpriseUrn]: z
    .object({
      employeeNumber: z.string().max(255).optional(),
      costCenter: z.string().max(255).optional(),
      organization: z.string().max(255).optional(),
      division: z.string().max(255).optional(),
      department: z.string().max(255).optional(),
      manager: z
        .object({ value: z.string().max(255).optional(), displayName: z.string().max(255).optional() })
        .optional(),
    })
    .optional(),
});
const member = z.object({ value: z.guid() });
export const groupInput = z.object({
  externalId: externalId.optional(),
  displayName: name,
  members: z.array(member).max(5000).optional(),
});
export const graphConfig = z
  .object({ tenantId: z.guid(), clientId: z.guid(), clientSecret: z.string().min(1).max(4096).optional() })
  .strict();

export async function directoryTx<T>(tenant: string, action: (d: Directory) => Promise<T>, bearer?: string) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(tenant)) throw new UnauthorizedError();
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['directory:' + tenant]);
    const workspace = await db.query("SELECT 1 FROM public.tenants WHERE slug=$1 AND status='active'", [
      tenant,
    ]);
    if (!workspace.rowCount) throw new UnauthorizedError();
    const s = tenantService.getSchemaName(tenant);
    if (bearer !== undefined) {
      const row = (await db.query(`SELECT token_hash FROM ${s}.directory_config WHERE singleton`)).rows[0];
      if (
        !row?.token_hash ||
        !/^fld_[a-f0-9]{64}$/.test(bearer) ||
        !timingSafeEqual(Buffer.from(row.token_hash, 'hex'), createHash('sha256').update(bearer).digest())
      )
        throw new UnauthorizedError();
    } else {
      await db.query(`INSERT INTO ${s}.directory_config DEFAULT VALUES ON CONFLICT DO NOTHING`);
    }
    const dir: Directory = { db, s };
    const result = await action(dir);
    await db.query('COMMIT');
    for (const { userId, sessionIds, tokens } of dir.revoked ?? []) {
      await Promise.all(sessionIds.map((sessionId) => tokenRevocation.revokeSession(tenant, sessionId)));
      void auditService.logSafe(tenant, {
        action: 'token_revoked',
        entityType: 'auth',
        userId,
        entityId: userId,
        metadata: { reason: 'directory_sync', targetUserId: userId, sessions: sessionIds.length, tokens },
      });
    }
    if (dir.changed)
      for (const entity of ['user', 'group'] as const) {
        await emitCacheEvent({ tenant, entity, action: 'update' });
      }
    return result;
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally {
    db.release();
  }
}

export async function settings({ db, s }: Directory) {
  return (
    await db.query(`SELECT token_hash IS NOT NULL AS token_enabled, graph_tenant_id AS tenant_id,
    client_id, client_secret IS NOT NULL AS graph_configured, reconciled_at,
    (SELECT count(*)::int FROM ${s}.directory_users WHERE NOT deleted) AS users,
    (SELECT count(*)::int FROM ${s}.directory_groups WHERE NOT deleted) AS groups
    FROM ${s}.directory_config`)
  ).rows[0];
}

export async function rotate({ db, s }: Directory, enable: boolean) {
  const token = enable ? 'fld_' + randomBytes(32).toString('hex') : null;
  await db.query(`UPDATE ${s}.directory_config SET token_hash=$1`, [
    token ? createHash('sha256').update(token).digest('hex') : null,
  ]);
  return token;
}

export async function configure(d: Directory, input: z.infer<typeof graphConfig>) {
  const initial = await settings(d);
  if (initial.tenant_id && initial.tenant_id !== input.tenantId)
    throw new ConflictError('This workspace already belongs to a different Microsoft directory.');
  if ((!initial.graph_configured || initial.client_id !== input.clientId) && !input.clientSecret)
    throw new BadRequestError('Enter the Microsoft application secret.');
  await d.db.query(
    `UPDATE ${d.s}.directory_config SET graph_tenant_id=$1,client_id=$2,
    client_secret=coalesce($3,client_secret),revision=revision+1`,
    [input.tenantId, input.clientId, input.clientSecret ? encrypt(input.clientSecret) : null],
  );
  return settings(d);
}

export async function revision(d: Directory) {
  const { db, s } = d;
  d.changed = true;
  await db.query(`UPDATE ${s}.directory_config SET revision=revision+1`);
}

export async function resource(
  d: Directory,
  kind: Kind,
  id: string,
  omitMembers = false,
): Promise<Record<string, unknown>> {
  if (!z.guid().safeParse(id).success) throw new NotFoundError('Directory resource', id);
  if (kind === 'Users') {
    const row = (
      await d.db.query(
        `SELECT u.id,u.email,u.name,u.status,m.external_id,m.profile FROM ${d.s}.users u
      JOIN ${d.s}.directory_users m ON u.id=m.user_id WHERE u.id=$1 AND NOT m.deleted`,
        [id],
      )
    ).rows[0];
    if (!row) throw new NotFoundError('Directory user', id);
    return {
      schemas: row.profile?.[enterpriseUrn] ? [userUrn, enterpriseUrn] : [userUrn],
      id,
      externalId: row.external_id ?? undefined,
      userName: row.email,
      displayName: row.name,
      name: { formatted: row.name },
      emails: [{ value: row.email, type: 'work', primary: true }],
      ...row.profile,
      active: row.status === 'active',
      meta: { resourceType: 'User' },
    };
  }
  const row = (
    await d.db.query(
      `SELECT g.name,m.external_id FROM ${d.s}.groups g JOIN ${d.s}.directory_groups m
    ON g.id=m.group_id WHERE g.id=$1 AND NOT m.deleted`,
      [id],
    )
  ).rows[0];
  if (!row) throw new NotFoundError('Directory group', id);
  const members = omitMembers
    ? undefined
    : (
        await d.db.query(
          `SELECT gm.user_id AS value FROM ${d.s}.group_members gm
    JOIN ${d.s}.directory_users u ON u.user_id=gm.user_id AND NOT u.deleted WHERE gm.group_id=$1 ORDER BY gm.user_id`,
          [id],
        )
      ).rows;
  return {
    schemas: [groupUrn],
    id,
    externalId: row.external_id ?? undefined,
    displayName: row.name,
    members,
    meta: { resourceType: 'Group' },
  };
}

export async function saveUser(d: Directory, body: unknown, id?: string) {
  const u = userInput.parse(body);
  const display =
    u.displayName ??
    u.name?.formatted ??
    ([u.name?.givenName, u.name?.familyName].filter(Boolean).join(' ') || u.userName);
  const { db, s } = d;
  if (id) {
    const old = await resource(d, 'Users', id);
    const roles = (
      await db.query(
        `SELECT r.name FROM ${s}.user_roles a JOIN ${s}.roles r ON r.id=a.role_id WHERE a.user_id=$1`,
        [id],
      )
    ).rows;
    if (
      roles.some((r) => r.name === 'admin') ||
      (old.userName !== u.userName && roles.some((r) => r.name !== 'requester'))
    )
      throw new ForbiddenError('Privileged accounts require local administrator review.');
    if (old.externalId && u.externalId && old.externalId !== u.externalId)
      throw new ConflictError('The directory identifier is already bound.');
  }
  const duplicate = await db.query(
    `SELECT 1 FROM ${s}.users WHERE lower(email)=lower($1) AND id IS DISTINCT FROM $2::uuid`,
    [u.userName, id ?? null],
  );
  if (duplicate.rowCount) throw new ConflictError('The email belongs to an existing workspace account.');
  if (!id) {
    if (
      u.externalId &&
      (await db.query(`SELECT 1 FROM ${s}.directory_users WHERE external_id=$1`, [u.externalId])).rowCount
    )
      throw new ConflictError('The directory identifier is already bound.');
    id = (
      await db.query(
        `INSERT INTO ${s}.users(email,name,status,auth_provider) VALUES ($1,$2,$3,'entra_directory') RETURNING id`,
        [u.userName, display, u.active ? 'active' : 'inactive'],
      )
    ).rows[0].id as string;
    await db.query(`INSERT INTO ${s}.directory_users(user_id,external_id) VALUES ($1,$2)`, [
      id,
      u.externalId ?? null,
    ]);
    await db.query(
      `INSERT INTO ${s}.user_roles(user_id,role_id) SELECT $1,id FROM ${s}.roles WHERE name='requester'`,
      [id],
    );
  } else {
    await db.query(
      `UPDATE ${s}.directory_users SET external_id=coalesce(external_id,$2),session_version=session_version+
      CASE WHEN EXISTS(SELECT 1 FROM ${s}.users WHERE id=$1 AND (email<>$3 OR status<>$4)) THEN 1 ELSE 0 END WHERE user_id=$1`,
      [id, u.externalId ?? null, u.userName, u.active ? 'active' : 'inactive'],
    );
    const ended = `WHERE user_id=$1 AND revoked_at IS NULL AND
      (NOT $2::boolean OR EXISTS (SELECT 1 FROM ${s}.users WHERE id=$1 AND email<>$3))`;
    const tokens = await db.query(`UPDATE ${s}.refresh_tokens SET revoked_at=now() ${ended}`, [id, u.active, u.userName]);
    const sessions = await db.query(
      `UPDATE ${s}.auth_sessions SET revoked_at=now(),revoked_reason='directory_sync' ${ended} RETURNING id`,
      [id, u.active, u.userName],
    );
    if (tokens.rowCount || sessions.rowCount)
      (d.revoked ??= []).push({
        userId: id!,
        sessionIds: sessions.rows.map((row) => row.id as string),
        tokens: tokens.rowCount ?? 0,
      });
    await db.query(`UPDATE ${s}.users SET email=$2,name=$3,status=$4,updated_at=now() WHERE id=$1`, [
      id,
      u.userName,
      display,
      u.active ? 'active' : 'inactive',
    ]);
  }
  const profile = Object.fromEntries(
    Object.entries(u).filter(
      ([field]) => field === 'name' || field === enterpriseUrn || Object.hasOwn(profileFields, field),
    ),
  );
  await db.query(`UPDATE ${s}.directory_users SET profile=$2::jsonb WHERE user_id=$1`, [
    id,
    JSON.stringify(profile),
  ]);
  return resource(d, 'Users', id);
}

export async function setMembers({ db, s }: Directory, id: string, members: string[]) {
  const ids = [...new Set(members)];
  const known = await db.query(
    `SELECT user_id FROM ${s}.directory_users WHERE NOT deleted AND user_id=ANY($1::uuid[])`,
    [ids],
  );
  if (known.rowCount !== ids.length)
    throw new BadRequestError('Group members must be provisioned users in this workspace.');
  await db.query(
    `WITH removed AS (DELETE FROM ${s}.directory_memberships WHERE group_id=$1 AND NOT (user_id=ANY($2::uuid[])) RETURNING user_id)
    DELETE FROM ${s}.group_members WHERE group_id=$1 AND role='member' AND user_id IN (SELECT user_id FROM removed)`,
    [id, ids],
  );
  await db.query(
    `WITH added AS (INSERT INTO ${s}.group_members(group_id,user_id) SELECT $1,unnest($2::uuid[])
    ON CONFLICT DO NOTHING RETURNING group_id,user_id) INSERT INTO ${s}.directory_memberships SELECT * FROM added ON CONFLICT DO NOTHING`,
    [id, ids],
  );
}

export async function saveGroup(d: Directory, body: unknown, id?: string) {
  const g = groupInput.parse(body);
  const { db, s } = d;
  if (id) {
    const old = await resource(d, 'Groups', id, true);
    if (old.externalId && g.externalId && old.externalId !== g.externalId)
      throw new ConflictError('The directory identifier is already bound.');
  }
  const duplicate = await db.query(
    `SELECT 1 FROM ${s}.groups WHERE lower(name)=lower($1) AND id IS DISTINCT FROM $2::uuid`,
    [g.displayName, id ?? null],
  );
  if (duplicate.rowCount) throw new ConflictError('A workspace group already uses this name.');
  if (!id) {
    id = (await db.query(`INSERT INTO ${s}.groups(name) VALUES ($1) RETURNING id`, [g.displayName])).rows[0]
      .id as string;
    await db.query(`INSERT INTO ${s}.directory_groups(group_id,external_id) VALUES ($1,$2)`, [
      id,
      g.externalId ?? null,
    ]);
  } else {
    await db.query(`UPDATE ${s}.groups SET name=$2,updated_at=now() WHERE id=$1`, [id, g.displayName]);
    await db.query(
      `UPDATE ${s}.directory_groups SET external_id=coalesce(external_id,$2) WHERE group_id=$1`,
      [id, g.externalId ?? null],
    );
  }
  if (g.members)
    await setMembers(
      d,
      id,
      g.members.map((m) => m.value),
    );
  return resource(d, 'Groups', id);
}

export async function retire(d: Directory, kind: Kind, id: string) {
  const current = await resource(d, kind, id);
  if (kind === 'Users') {
    await saveUser(d, { ...current, active: false }, id);
    await d.db.query(`UPDATE ${d.s}.directory_users SET deleted=true WHERE user_id=$1`, [id]);
    await d.db.query(
      `WITH removed AS (DELETE FROM ${d.s}.directory_memberships WHERE user_id=$1 RETURNING group_id)
      DELETE FROM ${d.s}.group_members WHERE user_id=$1 AND role='member' AND group_id IN (SELECT group_id FROM removed)`,
      [id],
    );
  } else {
    await setMembers(d, id, []);
    await d.db.query(`UPDATE ${d.s}.directory_groups SET deleted=true WHERE group_id=$1`, [id]);
  }
}

export async function createResource(d: Directory, kind: Kind, body: unknown) {
  const input = (kind === 'Users' ? userInput : groupInput).parse(body);
  const table = kind === 'Users' ? 'directory_users' : 'directory_groups';
  const col = kind === 'Users' ? 'user_id' : 'group_id';
  const old =
    input.externalId &&
    (
      await d.db.query(`SELECT ${col} AS id,deleted FROM ${d.s}.${table} WHERE external_id=$1`, [
        input.externalId,
      ])
    ).rows[0];
  if (old && !old.deleted) throw new ConflictError('The directory identifier is already bound.');
  if (old) await d.db.query(`UPDATE ${d.s}.${table} SET deleted=false WHERE ${col}=$1`, [old.id]);
  return kind === 'Users' ? saveUser(d, input, old?.id) : saveGroup(d, input, old?.id);
}
