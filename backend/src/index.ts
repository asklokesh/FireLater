import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import jwt from '@fastify/jwt';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import csrf from '@fastify/csrf-protection';
import websocket from '@fastify/websocket';
import { config } from './config/index.js';
import { testConnection, closeDatabase } from './config/database.js';
import { testRedisConnection, closeRedis, redis } from './config/redis.js';
import { logger } from './utils/logger.js';
import errorHandlerPlugin from './plugins/errorHandler.js';
import { skipRateLimitDuringOutage } from './middleware/rateLimitOutage.js';
import { initErrorTracking } from './lib/errorTracking.js';
import { registerDefaultRecoveryHandlers } from './lib/errorRecovery.js';

import { validationPlugin } from './middleware/validation.js';
import authRoutes from './routes/auth.js';
import { registerAssistant } from './routes/assistant.js';
import { ActionCatalog } from './services/assistant/actions.js';
import userRoutes from './routes/users.js';
import groupRoutes from './routes/groups.js';
import roleRoutes from './routes/roles.js';
import applicationRoutes from './routes/applications.js';
import issueRoutes from './routes/issues.js';
import catalogRoutes from './routes/catalog.js';
import requestRoutes from './routes/requests.js';
import notificationRoutes from './routes/notifications.js';
import oncallRoutes from './routes/oncall.js';
import changeRoutes from './routes/changes.js';
import healthRoutes from './routes/health.js';
import cloudRoutes from './routes/cloud.js';
import reportingRoutes from './routes/reporting.js';
import jobsRoutes from './routes/jobs.js';
import attachmentsRoutes from './routes/attachments.js';
import auditRoutes from './routes/audit.js';
import myWorkRoutes from './routes/my-work.js';
import portalRoutes from './routes/portal.js';
import dashboardRoutes from './routes/dashboard.js';
import settingsRoutes from './routes/settings.js';
import problemRoutes from './routes/problems.js';
import knowledgeRoutes from './routes/knowledge.js';
import slaRoutes from './routes/sla.js';
import workflowRoutes from './routes/workflow.js';
import assetRoutes from './routes/assets.js';
import emailRoutes from './routes/email.js';
import integrationsRoutes from './routes/integrations.js';
import migrationRoutes from './routes/migration.js';
import ssoRoutes from './routes/sso.js';
import sodRoutes from './routes/sod.js';
import dataSecurityRoutes from './routes/data-security.js';
import makerCheckerRoutes from './routes/maker-checker.js';
import pamRoutes from './routes/pam.js';
import complianceReportRoutes from './routes/compliance-reports.js';
import recertificationRoutes from './routes/recertification.js';
import regulatorySlaRoutes from './routes/regulatory-sla.js';
import emergencyChangeRoutes from './routes/emergency-change.js';
import { vendorRiskRoutes } from './routes/vendor-risk.js';
import clientErrorRoutes from './routes/clientErrors.js';
import { installProcessErrorHandlers } from './lib/processErrors.js';
import searchRoutes from './routes/search.js';
import wsRoutes from './routes/ws.js';
import { realtimeBridge } from './lib/websocket/realtime-bridge.js';
import { hub as realtimeHub } from './routes/ws.js';
import { initializeJobs, shutdownJobs } from './jobs/index.js';
import { startSlaMonitorJob, stopSlaMonitorJob } from './jobs/slaMonitorJob.js';
import { startBulkWorker, stopBulkWorker } from './jobs/processors/bulkOperations.js';
import { closeBulkQueue } from './jobs/bulkQueue.js';
import { startTicketNotificationWorker, stopTicketNotificationWorker } from './jobs/processors/ticketNotifications.js';
import { closeTicketNotificationQueue } from './jobs/ticketNotificationQueue.js';
import bulkRoutes from './routes/bulk.js';
import directoryRoutes from './routes/directory.js';
import scimRoutes from './routes/scim.js';
import { setupSwagger } from './docs/swagger.js';
import { registerAuditHooks } from './middleware/auditHooks.js';
import { auditService } from './services/audit.js';
import { cacheSync } from './utils/cacheSync.js';
import { renderCacheMetrics } from './utils/cacheMetrics.js';

const app = Fastify({
  logger: {
    serializers: {
      req: req => ({ method: req.method, url: req.url?.split('?')[0], remoteAddress: req.ip }),
    },
    level: config.logging.level,
    transport: config.isDev
      ? {
          target: 'pino-pretty',
          options: {
            colorize: true,
            translateTime: 'SYS:standard',
            ignore: 'pid,hostname',
          },
        }
      : undefined,
  },
  bodyLimit: 10 * 1024 * 1024, // 10 MB limit for request bodies
});

async function registerPlugins() {
  // Setup Swagger documentation
  await setupSwagger(app);

  await app.register(cors, {
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    origin: config.cors.origin.split(',').map(origin => origin.trim()),
    credentials: true,
    exposedHeaders: ['Content-Disposition'],
  });

  await app.register(helmet, {
    contentSecurityPolicy: config.isProd,
  });

  await app.register(cookie, {
    secret: config.jwt.secret,
  });

  await app.register(csrf, {
    cookieOpts: {
      signed: true,
      httpOnly: true,
      sameSite: 'strict',
      secure: config.isProd && process.env.DISABLE_SECURE_COOKIES !== 'true',
    },
    sessionPlugin: '@fastify/cookie',
  });

  // API endpoint performance monitoring
  const SLOW_ENDPOINT_THRESHOLD = parseInt(process.env.SLOW_ENDPOINT_THRESHOLD || '500', 10);

  app.addHook('onRequest', async (request) => {
    request.startTime = Date.now();
  });

  app.addHook('onResponse', async (request, reply) => {
    const startTime = request.startTime;
    if (!startTime) return;

    const duration = Date.now() - startTime;
    const shouldLog = process.env.NODE_ENV === 'production' || process.env.LOG_ENDPOINT_TIMINGS === 'true';

    if (shouldLog && duration > SLOW_ENDPOINT_THRESHOLD) {
      logger.warn({
        method: request.method,
        url: request.url.split('?')[0],
        statusCode: reply.statusCode,
        duration,
        ip: request.ip,
        userAgent: request.headers['user-agent']
      }, 'Slow endpoint detected');
    }
  });

  const publicWrites = new Set([
    '/v1/auth/login', '/v1/auth/register', '/v1/auth/refresh', '/v1/auth/forgot-password',
    '/v1/auth/reset-password', '/v1/auth/verify-email', '/v1/auth/resend-verification',
  ]);
  app.addHook('onRequest', (request, reply, done) => {
    const path = request.routeOptions.url ?? '';
    const protectedMethod = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method);
    const providerCallback = path.startsWith('/v1/email/webhook/') || path === '/v1/sso/callback/:tenantSlug/:providerId';
    if (protectedMethod && !publicWrites.has(path) && !providerCallback && !request.headers.authorization?.startsWith('Bearer ')) {
      return app.csrfProtection(request, reply, done);
    }
    done();
  });

  await app.register(jwt, {
    secret: config.jwt.secret,
    sign: {
      expiresIn: config.jwt.accessExpiry,
    },
  });

  await app.register(rateLimit, {
    global: true,
    max: config.isDev ? 1200 : 300,
    keyGenerator: async request => {
      if (request.headers.authorization?.startsWith('Bearer ')) {
        try {
          await request.jwtVerify();
          return 'account:' + request.user.tenantId + ':' + request.user.userId;
        } catch { /* Count invalid credentials against the source IP. */ }
      }
      return 'ip:' + request.ip;
    },
    timeWindow: '1 minute',
    redis,
    allowList: (request) => skipRateLimitDuringOutage(request, redis.status),
  });

  // Register multipart only for file upload routes
  // Note: We don't register this globally to avoid interfering with JSON body parsing
  // Individual routes that need file uploads will handle multipart parsing
}

async function registerRoutes() {
  // Unified request sanitization + validation for every route registered below
  await app.register(validationPlugin);

  // CSRF token endpoint - must be called before any state-changing operations
  app.get('/csrf-token', async (request, reply) => {
    const token = await reply.generateCsrf();
    return { csrfToken: token };
  });

  // Basic liveness check - just confirms the server is running
  app.get('/health', async () => {
    return { status: 'ok', timestamp: new Date().toISOString() };
  });

  // Readiness check - confirms all dependencies are available
  app.get('/ready', async (request, reply) => {
    const dbOk = await testConnection();
    const redisOk = await testRedisConnection();

    const allHealthy = dbOk && redisOk;

    if (!allHealthy) {
      reply.status(503);
    }

    return {
      status: allHealthy ? 'ok' : 'degraded',
      timestamp: new Date().toISOString(),
      checks: {
        database: { status: dbOk ? 'healthy' : 'unhealthy' },
        redis: { status: redisOk ? 'healthy' : 'unhealthy' },
      },
    };
  });

  // Prometheus scrape target (monitoring/prometheus/prometheus.yml). Counts only, no tenant data;
  // the bundled nginx does not proxy it.
  app.get('/metrics', async (_request, reply) => {
    reply.type('text/plain; version=0.0.4; charset=utf-8');
    return renderCacheMetrics();
  });

  // Comprehensive health check with detailed status of all dependencies
  app.get('/health/detailed', async (request, reply) => {
    const startTime = Date.now();

    // Database check with latency
    let dbStatus = 'unhealthy';
    let dbLatency = 0;
    let dbVersion = '';
    try {
      const dbStart = Date.now();
      const dbOk = await testConnection();
      dbLatency = Date.now() - dbStart;
      if (dbOk) {
        dbStatus = 'healthy';
        // Get PostgreSQL version
        const { pool } = await import('./config/database.js');
        const versionResult = await pool.query('SELECT version()');
        dbVersion = versionResult.rows[0]?.version?.split(' ').slice(0, 2).join(' ') || 'unknown';
      }
    } catch {
      dbStatus = 'unhealthy';
    }

    // Redis check with latency and cache stats
    let redisStatus = 'unhealthy';
    let redisLatency = 0;
    let redisInfo = '';
    let cacheStats: { keys: number; memory: string; hitRate?: number } | undefined;
    try {
      const redisStart = Date.now();
      const redisOk = await testRedisConnection();
      redisLatency = Date.now() - redisStart;
      if (redisOk) {
        redisStatus = 'healthy';
        const { redis } = await import('./config/redis.js');
        const info = await redis.info('server');
        const versionMatch = info.match(/redis_version:(\S+)/);
        redisInfo = versionMatch ? `Redis ${versionMatch[1]}` : 'Redis';

        // Get cache statistics
        const { cacheService } = await import('./utils/cache.js');
        cacheStats = await cacheService.getStats();
      }
    } catch {
      redisStatus = 'unhealthy';
    }

    const allHealthy = dbStatus === 'healthy' && redisStatus === 'healthy';
    const totalLatency = Date.now() - startTime;

    if (!allHealthy) {
      reply.status(503);
    }

    return {
      status: allHealthy ? 'healthy' : 'degraded',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      version: process.env.npm_package_version || '1.0.0',
      environment: config.isDev ? 'development' : 'production',
      responseTime: `${totalLatency}ms`,
      checks: {
        database: {
          status: dbStatus,
          latency: `${dbLatency}ms`,
          version: dbVersion,
        },
        redis: {
          status: redisStatus,
          latency: `${redisLatency}ms`,
          version: redisInfo,
        },
      },
      cache: cacheStats
        ? {
            keys: cacheStats.keys,
            memory: cacheStats.memory,
            hitRate: cacheStats.hitRate
              ? `${cacheStats.hitRate.toFixed(2)}%`
              : 'N/A',
          }
        : undefined,
      memory: {
        heapUsed: `${Math.round(process.memoryUsage().heapUsed / 1024 / 1024)}MB`,
        heapTotal: `${Math.round(process.memoryUsage().heapTotal / 1024 / 1024)}MB`,
        rss: `${Math.round(process.memoryUsage().rss / 1024 / 1024)}MB`,
      },
    };
  });

  // List all registered API routes
  app.get('/api/routes', async () => {
    // Manually define API endpoints since Fastify doesn't expose routes directly
    const apiEndpoints = {
      health: [
        { method: 'GET', path: '/health', description: 'Basic liveness check' },
        { method: 'GET', path: '/ready', description: 'Readiness check with dependencies' },
        { method: 'GET', path: '/health/detailed', description: 'Comprehensive health with latencies' },
        { method: 'GET', path: '/api/routes', description: 'List all API routes' },
      ],
      auth: [
        { method: 'POST', path: '/v1/auth/register', description: 'Register new user' },
        { method: 'POST', path: '/v1/auth/login', description: 'Login user' },
        { method: 'POST', path: '/v1/auth/logout', description: 'Logout user' },
        { method: 'POST', path: '/v1/auth/refresh', description: 'Refresh access token' },
        { method: 'GET', path: '/v1/auth/me', description: 'Get current user' },
      ],
      users: [
        { method: 'GET', path: '/v1/users', description: 'List users' },
        { method: 'GET', path: '/v1/users/:id', description: 'Get user by ID' },
        { method: 'PUT', path: '/v1/users/:id', description: 'Update user' },
        { method: 'DELETE', path: '/v1/users/:id', description: 'Delete user' },
      ],
      groups: [
        { method: 'GET', path: '/v1/groups', description: 'List groups' },
        { method: 'POST', path: '/v1/groups', description: 'Create group' },
        { method: 'GET', path: '/v1/groups/:id', description: 'Get group by ID' },
        { method: 'PUT', path: '/v1/groups/:id', description: 'Update group' },
        { method: 'DELETE', path: '/v1/groups/:id', description: 'Delete group' },
      ],
      applications: [
        { method: 'GET', path: '/v1/applications', description: 'List applications' },
        { method: 'POST', path: '/v1/applications', description: 'Create application' },
        { method: 'GET', path: '/v1/applications/:id', description: 'Get application by ID' },
        { method: 'PUT', path: '/v1/applications/:id', description: 'Update application' },
        { method: 'DELETE', path: '/v1/applications/:id', description: 'Delete application' },
        { method: 'GET', path: '/v1/applications/:id/health', description: 'Get application health' },
      ],
      issues: [
        { method: 'GET', path: '/v1/issues', description: 'List issues' },
        { method: 'POST', path: '/v1/issues', description: 'Create issue' },
        { method: 'GET', path: '/v1/issues/:id', description: 'Get issue by ID' },
        { method: 'PUT', path: '/v1/issues/:id', description: 'Update issue' },
        { method: 'DELETE', path: '/v1/issues/:id', description: 'Delete issue' },
        { method: 'POST', path: '/v1/issues/:id/comments', description: 'Add comment to issue' },
      ],
      changes: [
        { method: 'GET', path: '/v1/changes', description: 'List change requests' },
        { method: 'POST', path: '/v1/changes', description: 'Create change request' },
        { method: 'GET', path: '/v1/changes/:id', description: 'Get change request by ID' },
        { method: 'PUT', path: '/v1/changes/:id', description: 'Update change request' },
        { method: 'DELETE', path: '/v1/changes/:id', description: 'Delete change request' },
      ],
      catalog: [
        { method: 'GET', path: '/v1/catalog', description: 'List catalog items' },
        { method: 'POST', path: '/v1/catalog', description: 'Create catalog item' },
        { method: 'GET', path: '/v1/catalog/:id', description: 'Get catalog item by ID' },
        { method: 'PUT', path: '/v1/catalog/:id', description: 'Update catalog item' },
        { method: 'DELETE', path: '/v1/catalog/:id', description: 'Delete catalog item' },
      ],
      requests: [
        { method: 'GET', path: '/v1/requests', description: 'List service requests' },
        { method: 'POST', path: '/v1/requests', description: 'Create service request' },
        { method: 'GET', path: '/v1/requests/:id', description: 'Get service request by ID' },
        { method: 'PUT', path: '/v1/requests/:id', description: 'Update service request' },
      ],
      oncall: [
        { method: 'GET', path: '/v1/oncall/schedules', description: 'List on-call schedules' },
        { method: 'POST', path: '/v1/oncall/schedules', description: 'Create on-call schedule' },
        { method: 'GET', path: '/v1/oncall/schedules/:id', description: 'Get schedule by ID' },
        { method: 'PUT', path: '/v1/oncall/schedules/:id', description: 'Update schedule' },
      ],
      cloud: [
        { method: 'GET', path: '/v1/cloud/providers', description: 'List cloud providers' },
        { method: 'GET', path: '/v1/cloud/resources', description: 'List cloud resources' },
      ],
      reports: [
        { method: 'GET', path: '/v1/reports', description: 'List reports' },
        { method: 'POST', path: '/v1/reports/generate', description: 'Generate report' },
      ],
      dashboard: [
        { method: 'GET', path: '/v1/dashboard/stats', description: 'Get dashboard statistics' },
      ],
      notifications: [
        { method: 'GET', path: '/v1/notifications', description: 'List notifications' },
        { method: 'PUT', path: '/v1/notifications/:id/read', description: 'Mark notification as read' },
      ],
      search: [
        { method: 'GET', path: '/v1/search', description: 'Unified full-text search with filters and facets' },
        { method: 'POST', path: '/v1/search/query', description: 'Search with a JSON filter tree' },
        { method: 'GET', path: '/v1/search/fields', description: 'Filterable fields per entity type' },
        { method: 'GET', path: '/v1/search/suggest', description: 'Autocomplete suggestions' },
        { method: 'GET', path: '/v1/search/history', description: 'Recent searches for the current user' },
        { method: 'DELETE', path: '/v1/search/history', description: 'Clear search history' },
        { method: 'DELETE', path: '/v1/search/history/:id', description: 'Delete a search history entry' },
        { method: 'GET', path: '/v1/search/templates', description: 'List saved search templates' },
        { method: 'POST', path: '/v1/search/templates', description: 'Save a search template' },
        { method: 'GET', path: '/v1/search/templates/:id', description: 'Get a saved search template' },
        { method: 'PATCH', path: '/v1/search/templates/:id', description: 'Update a saved search template' },
        { method: 'DELETE', path: '/v1/search/templates/:id', description: 'Delete a saved search template' },
        { method: 'POST', path: '/v1/search/templates/:id/use', description: 'Record use of a saved search template' },
        { method: 'GET', path: '/v1/search/analytics', description: 'Search analytics (admin and report readers)' },
      ],
    };

    const totalRoutes = Object.values(apiEndpoints).flat().length;

    return {
      total: totalRoutes,
      documentation: '/documentation',
      endpoints: apiEndpoints,
    };
  });

  // Application-wide audit trail (actions, field-level changes, denied access)
  registerAuditHooks(app);

  const assistantActions = new ActionCatalog();
  assistantActions.observe(app);
  await registerAssistant(app, assistantActions);
  await app.register(directoryRoutes, {prefix:'/v1/directory'});
  await app.register(scimRoutes, {prefix:'/scim/v2/:tenant'});
  await app.register(authRoutes, { prefix: '/v1/auth' });
  await app.register(userRoutes, { prefix: '/v1/users' });
  await app.register(groupRoutes, { prefix: '/v1/groups' });
  await app.register(roleRoutes, { prefix: '/v1/roles' });
  await app.register(applicationRoutes, { prefix: '/v1/applications' });
  await app.register(issueRoutes, { prefix: '/v1/issues' });
  await app.register(catalogRoutes, { prefix: '/v1/catalog' });
  await app.register(requestRoutes, { prefix: '/v1/requests' });
  await app.register(notificationRoutes, { prefix: '/v1/notifications' });
  await app.register(oncallRoutes, { prefix: '/v1/oncall' });
  await app.register(changeRoutes, { prefix: '/v1/changes' });
  await app.register(healthRoutes, { prefix: '/v1/health' });
  await app.register(cloudRoutes, { prefix: '/v1/cloud' });
  await app.register(reportingRoutes, { prefix: '/v1/reports' });
  await app.register(jobsRoutes, { prefix: '/v1/jobs' });
  await app.register(attachmentsRoutes, { prefix: '/v1/attachments' });
  await app.register(auditRoutes, { prefix: '/v1/audit' });
  await app.register(myWorkRoutes, { prefix: '/v1/my-work' });
  await app.register(portalRoutes, { prefix: '/v1/portal' });
  await app.register(dashboardRoutes, { prefix: '/v1/dashboard' });
  await app.register(settingsRoutes, { prefix: '/v1/settings' });
  await app.register(problemRoutes, { prefix: '/v1/problems' });
  await app.register(knowledgeRoutes, { prefix: '/v1/kb' });
  await app.register(slaRoutes, { prefix: '/v1/sla' });
  await app.register(workflowRoutes, { prefix: '/v1/workflows' });
  await app.register(assetRoutes, { prefix: '/v1/assets' });
  await app.register(bulkRoutes, { prefix: '/v1/bulk' });
  await app.register(emailRoutes, { prefix: '/v1/email' });
  await app.register(integrationsRoutes, { prefix: '/v1/integrations' });
  await app.register(migrationRoutes, { prefix: '/v1/migration' });
  await app.register(ssoRoutes, { prefix: '/v1/sso' });
  await app.register(sodRoutes, { prefix: '/v1/sod' });
  await app.register(dataSecurityRoutes, { prefix: '/v1/data-security' });
  await app.register(makerCheckerRoutes, { prefix: '/v1/maker-checker' });
  await app.register(pamRoutes, { prefix: '/v1/pam' });
  await app.register(complianceReportRoutes, { prefix: '/v1/compliance-reports' });
  await app.register(recertificationRoutes, { prefix: '/v1/recertification' });
  await app.register(regulatorySlaRoutes, { prefix: '/v1/regulatory-sla' });
  await app.register(emergencyChangeRoutes, { prefix: '/v1/emergency-changes' });
  await app.register(vendorRiskRoutes, { prefix: '/v1/vendor-risk' });
  await app.register(clientErrorRoutes, { prefix: '/v1/client-errors' });
  await app.register(searchRoutes, { prefix: '/v1/search' });

  // Real-time WebSocket endpoint
  await app.register(websocket, { options: { maxPayload: 64 * 1024 } });
  await app.register(wsRoutes, { prefix: '/v1/ws' });
}

async function registerErrorHandler() {
  await initErrorTracking();
  registerDefaultRecoveryHandlers();
  await app.register(errorHandlerPlugin);
}

async function start() {
  try {
    await registerPlugins();
    await registerErrorHandler();
    await registerRoutes();

    logger.info('Testing database connection...');
    const dbOk = await testConnection();
    if (!dbOk) {
      throw new Error('Database connection failed');
    }
    logger.info('Database connected');

    logger.info('Testing Redis connection...');
    const redisOk = await testRedisConnection();
    if (!redisOk) {
      throw new Error('Redis connection failed');
    }
    logger.info('Redis connected');

    // Redis Pub/Sub bridge for multi-instance realtime delivery (subscriber needs its own connection)
    await realtimeBridge.start(realtimeHub, redis, redis.duplicate());

    // Cross-instance cache sync (subscriber needs its own connection)
    await cacheSync.start(redis.duplicate());

    // Initialize background jobs
    logger.info('Initializing background jobs...');
    await initializeJobs();
    startBulkWorker();
    startTicketNotificationWorker();
    // Not awaited: startup must not wait for the schedule to reach Redis.
    void startSlaMonitorJob().catch((err) => logger.error({ err }, 'Failed to schedule the SLA monitor'));
    logger.info('Background jobs initialized');

    await app.listen({ port: config.port, host: config.host });
    logger.info(`Server listening on http://${config.host}:${config.port}`);

    // Load each tenant's audit masking list so even the first audit write uses it
    void auditService.warmSettings().catch((err) => logger.warn({ err }, 'Failed to warm audit settings'));
  } catch (err) {
    logger.error(err);
    process.exit(1);
  }
}

// Errors outside the request cycle (background jobs, timers) still reach error tracking
installProcessErrorHandlers();

async function shutdown() {
  logger.info('Shutting down...');
  // Before shutdownJobs: a sweep in progress still needs the queues it notifies through.
  await stopSlaMonitorJob();
  await shutdownJobs();
  await stopBulkWorker();
  await closeBulkQueue();
  await stopTicketNotificationWorker();
  await closeTicketNotificationQueue();
  await realtimeBridge.stop();
  await app.close();
  await cacheSync.stop();
  await closeDatabase();
  await closeRedis();
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

start();
