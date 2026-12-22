import type { FastifyRequest } from 'fastify';

// The rate limiter counts in Redis, so without it every request fails. A Redis
// outage must not stop ticket work, so ticket routes go uncounted while Redis
// is down. Everything else (login included) keeps failing closed.

const TICKET_ROUTES = ['/v1/issues', '/v1/requests', '/v1/bulk', '/v1/email/webhook/'];

export function skipRateLimitDuringOutage(request: FastifyRequest, redisStatus: string): boolean {
  if (redisStatus === 'ready') return false;
  const route = request.routeOptions?.url ?? '';
  return TICKET_ROUTES.some((prefix) => route.startsWith(prefix));
}
