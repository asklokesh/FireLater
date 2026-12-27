import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { authService } from '../services/auth.js';
import { tenantService } from '../services/tenant.js';
import { validate } from '../middleware/validation.js';
import { userLanguageService } from '../services/user-language.js';
import { languagePreferenceSchema } from '../schemas/auth.js';
import { authenticate, requirePermission, userHasPermission } from '../middleware/auth.js';
import { BadRequestError, ConflictError, ForbiddenError } from '../utils/errors.js';
import { config } from '../config/index.js';
import { parseDurationSeconds } from '../lib/duration.js';
import type { ClientContext } from '../services/session-repository.js';
import {
  sessionParamsSchema, userSessionsParamsSchema, authAuditQuerySchema,
  loginSchema, refreshSchema, changePasswordSchema, forgotPasswordSchema, resetPasswordSchema,
  verifyEmailSchema, resendVerificationSchema, registerTenantSchema, registerUserSchema,
  type LoginInput, type RefreshInput, type ChangePasswordInput, type ForgotPasswordInput,
  type ResetPasswordInput, type VerifyEmailInput, type ResendVerificationInput,
  type RegisterUserInput,
  type RegisterTenantInput,
} from '../schemas/auth.js';
import { logger } from '../utils/logger.js';
import { auditService, type AuditAction } from '../services/audit.js';

// Security warning: log if secure cookies are disabled in production
const isSecureCookiesDisabled = process.env.NODE_ENV === 'production' && process.env.DISABLE_SECURE_COOKIES === 'true';
if (isSecureCookiesDisabled) {
  logger.warn({
    setting: 'DISABLE_SECURE_COOKIES',
    environment: process.env.NODE_ENV
  }, 'SECURITY WARNING: Secure cookies are disabled in production. This should only be used behind a trusted reverse proxy with TLS termination.');
}

// Centralized cookie options for security consistency
export const getRefreshTokenCookieOptions = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production' && !isSecureCookiesDisabled,
  sameSite: 'strict' as const,
  path: '/',
  maxAge: parseDurationSeconds(config.jwt.refreshExpiry, 7 * 24 * 60 * 60),
});

/** Who is calling: IP, User-Agent and the optional client device id (header or body). */
export const clientContext = (request: FastifyRequest, bodyDeviceId?: string): ClientContext => {
  const header = request.headers['x-device-id'];
  return {
    ipAddress: request.ip,
    userAgent: request.headers['user-agent'],
    deviceId: (Array.isArray(header) ? header[0] : header) || bodyDeviceId || undefined,
    requestId: request.id,
  };
};

export default async function authRoutes(app: FastifyInstance) {
  // Register endpoint - handles both tenant creation and user registration
  // Body schema depends on the x-tenant-slug header (user vs tenant registration).
  app.post('/register', {
    preHandler: [validate({
      body: (request) => (request.headers['x-tenant-slug'] ? registerUserSchema : registerTenantSchema),
    })],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const tenantSlug = request.headers['x-tenant-slug'] as string | undefined;

    // If tenant slug in header, this is user registration in existing tenant
    if (tenantSlug) {
      const body = request.body as RegisterUserInput;
      const tenant = await tenantService.findBySlug(tenantSlug);
      if (!tenant || tenant.status !== 'active') throw new ForbiddenError('Workspace registration unavailable');
      if (tenant.settings.allowSelfRegistration !== true) {
        await authenticate(request, reply);
        if (request.user.tenantId !== tenant.id || !(await userHasPermission(request, 'users:create'))) {
          throw new ForbiddenError('Workspace membership requires an administrator');
        }
      }
      const schema = tenantService.getSchemaName(tenantSlug);

      // Register user in tenant
      const { pool } = await import('../config/database.js');
      const bcrypt = await import('bcrypt');
      const hashedPassword = await bcrypt.hash(body.password, 10);

      // Check if user already exists
      const existingUser = await pool.query(
        `SELECT id FROM ${schema}.users WHERE email = $1`,
        [body.email]
      );

      if (existingUser.rows.length > 0) {
        throw new ConflictError('User with this email already exists');
      }

      // Create user
      const result = await pool.query(
        `INSERT INTO ${schema}.users (email, password_hash, name, status)
         VALUES ($1, $2, $3, 'active')
         RETURNING id, email, name, created_at`,
        [body.email, hashedPassword, body.name]
      );

      const user = result.rows[0];

      // Auto-login after registration
      const loginResult = await authService.login(
        {
          tenantSlug,
          email: body.email,
          password: body.password,
          context: clientContext(request, body.deviceId),
        },
        (payload) => app.jwt.sign(payload)
      );

      reply.setCookie('refreshToken', loginResult.refreshToken, getRefreshTokenCookieOptions());
      reply.status(201).send({
        accessToken: loginResult.accessToken,
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
        },
      });
    } else {
      // No tenant slug - this is tenant registration
      const body = request.body as RegisterTenantInput;

      const tenant = await tenantService.create({
        name: body.tenantName,
        slug: body.tenantSlug,
        adminEmail: body.adminEmail,
        adminName: body.adminName,
        adminPassword: body.adminPassword,
      });

      // Auto-login after registration
      const loginResult = await authService.login(
        {
          tenantSlug: body.tenantSlug,
          email: body.adminEmail,
          password: body.adminPassword,
          context: clientContext(request, body.deviceId),
        },
        (payload) => app.jwt.sign(payload)
      );

      reply.setCookie('refreshToken', loginResult.refreshToken, getRefreshTokenCookieOptions());
      reply.status(201).send({
        tenant: {
          id: tenant.id,
          name: tenant.name,
          slug: tenant.slug,
        },
        accessToken: loginResult.accessToken,
        user: loginResult.user,
      });
    }
  });

  // Login
  app.post('/login', {
    preHandler: [validate({ body: loginSchema })],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = request.body as LoginInput;
    const tenantSlug = (request.headers['x-tenant-slug'] as string) || body.tenant;

    if (!tenantSlug) {
      throw new BadRequestError('Tenant is required (provide x-tenant-slug header or tenant in body)');
    }

    let result: Awaited<ReturnType<typeof authService.login>>;
    try {
      result = await authService.login(
        {
          tenantSlug,
          email: body.email,
          password: body.password,
          context: clientContext(request, body.deviceId),
        },
        (payload) => app.jwt.sign(payload)
      );
    } catch (error) {
      // Failed logins feed the brute-force alert rule. Never block the response.
      void auditService.logSafe(tenantSlug, {
        userEmail: body.email,
        action: 'login_failed',
        entityType: 'auth',
        ipAddress: request.ip,
        userAgent: request.headers['user-agent'],
        requestId: request.id,
        severity: 'medium',
        outcome: 'failure',
        httpMethod: request.method,
        requestPath: '/v1/auth/login',
        statusCode: (error as { statusCode?: number }).statusCode ?? 401,
      });
      throw error;
    }

    void auditService.logSafe(tenantSlug, {
      userId: result.user?.id,
      userEmail: result.user?.email ?? body.email,
      userName: result.user?.name,
      action: 'login',
      entityType: 'auth',
      ipAddress: request.ip,
      userAgent: request.headers['user-agent'],
      requestId: request.id,
      httpMethod: request.method,
      requestPath: '/v1/auth/login',
      statusCode: 200,
    });

    // Set refresh token as httpOnly cookie
    reply.setCookie('refreshToken', result.refreshToken, getRefreshTokenCookieOptions());

    reply.send({
      accessToken: result.accessToken,
      user: result.user,
    });
  });

  // Logout
  app.post('/logout', {
    preHandler: [authenticate],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const refreshToken = request.cookies.refreshToken;

    await authService.logout(refreshToken, request.user.tenantSlug, clientContext(request), request.user.sid);

    reply.clearCookie('refreshToken', { path: '/' });
    reply.send({ message: 'Logged out successfully' });
  });

  // Refresh token
  app.post('/refresh', {
    preHandler: [validate({ body: refreshSchema })],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = request.body as RefreshInput;
    const refreshToken = body.refreshToken || request.cookies.refreshToken;
    const tenantSlug = (request.headers['x-tenant-slug'] as string) || body.tenant;

    if (!refreshToken) {
      throw new BadRequestError('Refresh token is required');
    }

    if (!tenantSlug) {
      throw new BadRequestError('Tenant is required (provide x-tenant-slug header or tenant in body)');
    }

    const result = await authService.refresh(
      refreshToken,
      tenantSlug,
      (payload) => app.jwt.sign(payload),
      clientContext(request, body.deviceId)
    );

    reply.setCookie('refreshToken', result.refreshToken, getRefreshTokenCookieOptions());

    reply.send({
      accessToken: result.accessToken,
    });
  });

  // Handler for getting current user profile
  const getCurrentUser = async (request: FastifyRequest, reply: FastifyReply) => {
    const { userId, tenantSlug, roles } = request.user;
    const schema = tenantService.getSchemaName(tenantSlug);

    const { pool } = await import('../config/database.js');
    const result = await pool.query(
      `SELECT id, email, name, avatar_url, phone, timezone, status, settings, preferred_language, created_at
       FROM ${schema}.users WHERE id = $1`,
      [userId]
    );

    const user = result.rows[0];
    if (!user) {
      throw new BadRequestError('User not found');
    }

    // Get permissions
    const permissions = await authService.getUserPermissions(userId, schema);

    reply.send({
      ...user,
      roles,
      permissions,
    });
  };

  // Get current user - primary endpoint
  app.get('/me', {
    preHandler: [authenticate],
  }, getCurrentUser);

  // Get current user - alias for /me
  app.get('/profile', {
    preHandler: [authenticate],
  }, getCurrentUser);

  // Change password
  app.put('/password', {
    preHandler: [authenticate, validate({ body: changePasswordSchema })],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = request.body as ChangePasswordInput;
    const { userId, tenantSlug, email } = request.user;
    const schema = tenantService.getSchemaName(tenantSlug);

    await authService.changePassword(
      userId,
      body.oldPassword,
      body.newPassword,
      schema,
      tenantSlug,
      clientContext(request),
      email
    );

    reply.clearCookie('refreshToken', { path: '/' });
    reply.send({ message: 'Password changed successfully' });
  });

  // The signed-in user's own interface, API message and email language
  app.put('/me/language', {
    preHandler: [authenticate, validate({ body: languagePreferenceSchema })],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { language } = request.body as { language: string };
    const { userId, tenantSlug } = request.user;
    await userLanguageService.set(tenantSlug, userId, language);
    reply.send({ preferred_language: language });
  });

  // ---- Session management ----

  const presentSession = (session: Awaited<ReturnType<typeof authService.listSessions>>[number], currentSid?: string) => ({
    id: session.id,
    ipAddress: session.ip_address,
    userAgent: session.user_agent,
    deviceId: session.device_id,
    deviceBound: !!session.device_fingerprint,
    createdAt: session.created_at,
    lastUsedAt: session.last_used_at,
    expiresAt: session.expires_at,
    rotationCount: session.rotation_count,
    current: session.id === currentSid,
  });

  // Active sessions of the signed-in user
  app.get('/sessions', {
    preHandler: [authenticate],
  }, async (request: FastifyRequest) => {
    const { userId, tenantSlug, sid } = request.user;
    const sessions = await authService.listSessions(tenantSlug, userId);
    return { sessions: sessions.map((s) => presentSession(s, sid)) };
  });

  // Revoke every session of the signed-in user (including this one)
  app.post('/sessions/revoke-all', {
    preHandler: [authenticate],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { userId, tenantSlug, email } = request.user;
    const revoked = await authService.revokeAllSessions(
      tenantSlug, userId, 'revoked_all', { userId, email }, clientContext(request)
    );
    reply.clearCookie('refreshToken', { path: '/' });
    reply.send({ revoked });
  });

  // Revoke one of the signed-in user's sessions
  app.delete('/sessions/:sessionId', {
    preHandler: [authenticate, validate({ params: sessionParamsSchema })],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { sessionId } = request.params as { sessionId: string };
    const { userId, tenantSlug, email } = request.user;
    await authService.revokeSession(tenantSlug, userId, sessionId, { userId, email }, clientContext(request));
    reply.send({ message: 'Session revoked' });
  });

  // Admin: sessions of any user
  app.get('/users/:userId/sessions', {
    preHandler: [requirePermission('admin:read'), validate({ params: userSessionsParamsSchema })],
  }, async (request: FastifyRequest) => {
    const { userId } = request.params as { userId: string };
    const sessions = await authService.listSessions(request.user.tenantSlug, userId);
    return { sessions: sessions.map((s) => presentSession(s)) };
  });

  // Admin: revoke every session of a user (compromised account, offboarding)
  app.post('/users/:userId/revoke-sessions', {
    preHandler: [requirePermission('admin:write'), validate({ params: userSessionsParamsSchema })],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { userId } = request.params as { userId: string };
    const { tenantSlug, userId: actorId, email } = request.user;
    const revoked = await authService.revokeAllSessions(
      tenantSlug, userId, 'admin_revoked', { userId: actorId, email }, clientContext(request)
    );
    reply.send({ revoked });
  });

  // Admin: security review of authentication events (issue, refresh, revoke, reuse, device mismatch)
  app.get('/audit', {
    preHandler: [requirePermission('admin:read'), validate({ query: authAuditQuerySchema })],
  }, async (request: FastifyRequest) => {
    const q = request.query as {
      userId?: string; action?: string; limit?: number; offset?: number; startDate?: Date; endDate?: Date;
    };
    return auditService.query(request.user.tenantSlug, {
      entityType: 'auth',
      userId: q.userId,
      action: q.action as AuditAction | undefined,
      startDate: q.startDate,
      endDate: q.endDate,
      limit: q.limit,
      offset: q.offset,
    });
  });

  // Forgot password - request reset token
  app.post('/forgot-password', {
    preHandler: [validate({ body: forgotPasswordSchema })],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = request.body as ForgotPasswordInput;

    await authService.requestPasswordReset(body.tenant, body.email);

    // Always return success to prevent email enumeration
    reply.send({
      message: 'If an account exists with this email, a password reset link has been sent.',
    });
  });

  // Reset password with token
  app.post('/reset-password', {
    preHandler: [validate({ body: resetPasswordSchema })],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = request.body as ResetPasswordInput;

    await authService.resetPassword(body.tenant, body.token, body.newPassword, clientContext(request));

    reply.send({ message: 'Password has been reset successfully. You can now login with your new password.' });
  });

  // Verify email
  app.post('/verify-email', {
    preHandler: [validate({ body: verifyEmailSchema })],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = request.body as VerifyEmailInput;

    const result = await authService.verifyEmail(body.tenant, body.token);

    reply.send({
      message: 'Email verified successfully. You can now login.',
      email: result.email,
    });
  });

  // Resend verification email
  app.post('/resend-verification', {
    preHandler: [validate({ body: resendVerificationSchema })],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = request.body as ResendVerificationInput;

    await authService.resendVerificationEmail(body.tenant, body.email);

    // Always return success to prevent email enumeration
    reply.send({
      message: 'If your email is registered and not yet verified, a new verification link has been sent.',
    });
  });
}
