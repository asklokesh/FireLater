import { FastifyInstance, FastifyRequest } from 'fastify';
import { pool } from '../config/database.js';
import { isDeploymentOperator, requireRole } from '../middleware/auth.js';
import { validate } from '../middleware/validation.js';
import { noQuerySchema } from '../schemas/common.js';
import { tenantService } from '../services/tenant.js';
import { queryMonitor, type QueryStats } from '../lib/query-monitor/monitor.js';
import { recommendIndexes } from '../lib/query-monitor/index-advisor.js';

const TOP = 20;

/** A tenant admin sees statements against their own schema; a deployment operator sees all of them. */
const scopeOf = (request: FastifyRequest): string | undefined => (isDeploymentOperator(request.user)
  ? undefined
  : tenantService.getSchemaName(request.user.tenantSlug).toLowerCase());

const view = (entry: QueryStats) => ({ ...entry, meanMs: entry.totalMs / entry.calls });

export default async function queryPerformanceRoutes(app: FastifyInstance) {
  app.get('/', {
    preHandler: [requireRole('admin'), validate({ query: noQuerySchema })],
  }, async (request) => {
    const scope = scopeOf(request);
    const entries = queryMonitor.list(scope).map(view);
    const total = (field: 'calls' | 'slowCalls' | 'errors') => entries.reduce((sum, entry) => sum + entry[field], 0);
    return {
      scope: scope === undefined ? 'all' : 'tenant',
      since: queryMonitor.since,
      monitoring: queryMonitor.options.enabled,
      slowThresholdMs: queryMonitor.options.slowThresholdMs,
      summary: { queries: entries.length, calls: total('calls'), slowCalls: total('slowCalls'), errors: total('errors') },
      slowest: [...entries].sort((a, b) => b.meanMs - a.meanMs).slice(0, TOP),
      mostFrequent: [...entries].sort((a, b) => b.calls - a.calls).slice(0, TOP),
    };
  });

  app.get('/index-recommendations', {
    preHandler: [requireRole('admin'), validate({ query: noQuerySchema })],
  }, async (request) => ({
    recommendations: await recommendIndexes(queryMonitor, pool, scopeOf(request)),
  }));
}
