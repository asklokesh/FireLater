import type { FastifyRequest } from 'fastify';

/** Keep sensitive workflow values out of audit snapshots, request logs and error reporting. */
export function hasPrivatePayload(request: FastifyRequest): boolean {
  const path = request.routeOptions?.url ?? request.url?.split('?')[0] ?? '';
  return (
    request.headers?.['x-firelater-private-action'] === request.method + ' ' + path ||
    /^\/v1\/(?:sso|assistant)(?:\/|$)/.test(path) ||
    /^\/v1\/(?:integrations\/(?:webhooks|api-keys)|cloud\/accounts|email\/configs)(?:\/|$)/.test(path)
  );
}
