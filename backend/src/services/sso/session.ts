import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { pool } from '../../config/database.js';
import { tenantService } from '../tenant.js';
import { UnauthorizedError } from '../../utils/errors.js';
import type { JwtPayload } from '../../types/index.js';
import type { Identity } from './protocol.js';

export async function issueSSOSession(tenantSlug: string, providerId: string, identity: Identity, sign: (value: JwtPayload) => string) {
  const tenant = await tenantService.findBySlug(tenantSlug);
  if (!tenant || tenant.status !== 'active') throw new UnauthorizedError('Workspace unavailable.');
  const email = z.email().max(255).safeParse(identity.email.trim());
  if (!email.success) throw new UnauthorizedError('A valid email address is required.');
  const address = email.data.toLowerCase();
  const subject = createHash('sha256').update(JSON.stringify([identity.issuer, identity.subject])).digest('hex');
  const schema = tenantService.getSchemaName(tenantSlug);
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const provider = await db.query(`SELECT enabled,auto_create_users,provider_type FROM ${schema}.sso_providers WHERE id=$1 FOR SHARE`, [providerId]);
    if (!provider.rows[0]?.enabled) throw new UnauthorizedError('Identity provider unavailable.');
    // Serialize initial account linking even when two callbacks finish simultaneously.
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [tenant.id + ':' + address]);
    const linked = await db.query(`SELECT u.id,u.name,u.email,u.status FROM ${schema}.sso_identities i
      JOIN ${schema}.users u ON u.id=i.user_id WHERE provider_id=$1 AND subject_hash=$2 FOR UPDATE OF u`, [providerId, subject]);
    let user = linked.rows[0];
    if (!user) {
      const existing = await db.query(`SELECT id,name,email,status FROM ${schema}.users WHERE lower(email)=$1 FOR UPDATE`, [address]);
      if (existing.rows.length > 1) throw new UnauthorizedError('The account requires manual verification.');
      user = existing.rows[0];
      if (!user) {
        if (!provider.rows[0].auto_create_users) throw new UnauthorizedError('An existing workspace account is required.');
        const created = await db.query(`INSERT INTO ${schema}.users (email,name,status,auth_provider,email_verified)
          VALUES ($1,$2,'active',$3,true) RETURNING id,name,email,status`, [address, (identity.name.trim() || address).slice(0,255), provider.rows[0].provider_type]);
        user = created.rows[0];
        const role = await db.query(`INSERT INTO ${schema}.user_roles (user_id,role_id)
          SELECT $1,id FROM ${schema}.roles WHERE name='requester' RETURNING role_id`, [user.id]);
        if (!role.rowCount) throw new Error('Workspace requester role is missing.');
      }
      const binding = await db.query(`INSERT INTO ${schema}.sso_identities(provider_id,subject_hash,user_id) VALUES ($1,$2,$3)
        ON CONFLICT DO NOTHING RETURNING user_id`, [providerId, subject, user.id]);
      if (!binding.rowCount) throw new UnauthorizedError('An existing identity binding requires administrator review.');
    }
    if (user.status !== 'active') throw new UnauthorizedError('Account is not active.');
    // The mapped manager is applied when it names another active account; otherwise it is left as it was.
    if (identity.managerEmail) {
      await db.query(`UPDATE ${schema}.users SET manager_id = m.id FROM (
          SELECT id FROM ${schema}.users WHERE lower(email) = $2 AND status = 'active' AND id <> $1 LIMIT 1) m
        WHERE users.id = $1`, [user.id, identity.managerEmail.trim().toLowerCase()]);
    }
    const assigned = await db.query(`SELECT r.name, (SELECT session_version FROM ${schema}.directory_users WHERE user_id=$1) AS directory_version FROM ${schema}.user_roles ur JOIN ${schema}.roles r ON r.id=ur.role_id WHERE ur.user_id=$1`, [user.id]);
    const roles = assigned.rows.map(r => r.name as string);
    const session = await db.query(`INSERT INTO ${schema}.sso_sessions (user_id,provider_id,expires_at)
      VALUES ($1,$2,now()+interval '7 days') RETURNING id`, [user.id,providerId]);
    const refreshToken = randomBytes(64).toString('hex');
    await db.query(`INSERT INTO ${schema}.refresh_tokens(user_id,token_hash,expires_at,sso_session_id)
      VALUES ($1,$2,now()+interval '7 days',$3)`, [user.id,createHash('sha256').update(refreshToken).digest('hex'),session.rows[0].id]);
    await db.query(`UPDATE ${schema}.users SET last_login_at=now() WHERE id=$1`, [user.id]);
    const accessToken = sign({ userId: user.id, tenantSlug, tenantId: tenant.id, email: user.email, roles, ...(assigned.rows[0]?.directory_version ? {directoryVersion:assigned.rows[0].directory_version} : {}) });
    await db.query('COMMIT');
    return { refreshToken, accessToken, tenantSlug, user: { id: user.id, name: user.name, email: user.email, roles } };
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally { db.release(); }
}
