import { pool } from '../../config/database.js';
import { tenantService } from '../tenant.js';
import { UnauthorizedError } from '../../utils/errors.js';
import type { JwtPayload } from '../../types/index.js';

export async function assertDirectorySession(user?: JwtPayload) {
  if (user?.directoryVersion === undefined) return;
  const s = tenantService.getSchemaName(user.tenantSlug);
  const allowed = await pool.query(
    `SELECT 1 FROM ${s}.directory_users d JOIN ${s}.users u ON u.id=d.user_id
    WHERE d.user_id=$1 AND NOT d.deleted AND u.status='active' AND d.session_version=$2`,
    [user.userId, user.directoryVersion],
  );
  if (!allowed.rowCount) throw new UnauthorizedError('Directory access was revoked. Sign in again.');
}
