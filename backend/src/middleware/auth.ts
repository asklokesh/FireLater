import { FastifyRequest, FastifyReply } from 'fastify';
import { assertDirectorySession } from '../services/directory/session.js';
import { config } from '../config/index.js';
import { UnauthorizedError, ForbiddenError } from '../utils/errors.js';
import { authService } from '../services/auth.js';
import { tenantService } from '../services/tenant.js';
import { tokenRevocation } from '../services/token-revocation.js';

export async function authenticate(
  request: FastifyRequest,
  _reply: FastifyReply
): Promise<void> {
  try {
    await request.jwtVerify();
    await assertDirectorySession(request.user);
  } catch {
    throw new UnauthorizedError('Invalid or expired token');
  }

  // Valid signature, but the session or the user's token version may have been revoked since.
  if (await tokenRevocation.isAccessTokenRevoked(request.user)) {
    throw new UnauthorizedError('Token has been revoked');
  }
}

export async function loadPermissions(userId: string, tenantSlug: string): Promise<string[]> {
  // Check cache first
  let userPermissions = await authService.getCachedPermissions(userId, tenantSlug);

  if (!userPermissions) {
    const schema = tenantService.getSchemaName(tenantSlug);
    userPermissions = await authService.getUserPermissions(userId, schema);
    await authService.cacheUserPermissions(userId, tenantSlug, userPermissions);
  }

  return userPermissions;
}

/** For handlers where a permission is one of several ways to gain access. */
export async function userHasPermission(request: FastifyRequest, permission: string): Promise<boolean> {
  if (request.user.roles.includes('admin')) {
    return true;
  }
  const { userId, tenantSlug } = request.user;
  return (await loadPermissions(userId, tenantSlug)).includes(permission);
}

export interface RouteAccessRule { kind: 'permission' | 'role' | 'operator'; any: string[] }
const accessRules = new WeakMap<object, RouteAccessRule>();
export function registeredAccessRule(handler: object) { return accessRules.get(handler); }

export function isDeploymentOperator(user: { tenantId: string; userId: string }) {
  return config.deploymentOperators.includes((user.tenantId + ':' + user.userId).toLowerCase());
}

export async function requireDeploymentOperator(request: FastifyRequest, reply: FastifyReply) {
  await authenticate(request, reply);
  if (!isDeploymentOperator(request.user)) throw new ForbiddenError('Deployment operator access is required.');
}
accessRules.set(requireDeploymentOperator, { kind: 'operator', any: [] });

export function requirePermission(...permissions: string[]) {
  const guard = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    await authenticate(request, reply);

    const { userId, tenantSlug } = request.user;
    const userPermissions = await loadPermissions(userId, tenantSlug);

    // Admin has all permissions
    if (request.user.roles.includes('admin')) {
      return;
    }

    // Check if user has any of the required permissions
    const hasPermission = permissions.some((p) => userPermissions.includes(p));

    if (!hasPermission) {
      throw new ForbiddenError('You do not have permission to perform this action');
    }
  };
  accessRules.set(guard, { kind: 'permission', any: permissions });
  return guard;
}

export function requireRole(...roles: string[]) {
  const guard = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    await authenticate(request, reply);

    const hasRole = roles.some((role) => request.user.roles.includes(role));

    if (!hasRole) {
      throw new ForbiddenError('You do not have the required role');
    }
  };
  accessRules.set(guard, { kind: 'role', any: roles });
  return guard;
}

export async function optionalAuth(
  request: FastifyRequest,
  _reply: FastifyReply
): Promise<void> {
  try {
    await request.jwtVerify();
    if (await tokenRevocation.isAccessTokenRevoked(request.user)) {
      (request as { user?: unknown }).user = undefined;
    }
  } catch {
    return;
  }
  await assertDirectorySession(request.user);
}
