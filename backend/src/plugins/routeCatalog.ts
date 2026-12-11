/**
 * Records every /v1 route registered after it, with the schemas that validate
 * it. The AI assistant builds its tools from this list, so what it can call
 * (and how) follows the real routes instead of a hand-written copy.
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeAny } from 'zod';
import { validatorSchemas } from '../middleware/validation.js';

export interface ApiRoute {
  method: string;
  /** Fastify route pattern without a trailing slash, e.g. /v1/issues/:id */
  url: string;
  query?: ZodTypeAny;
  body?: ZodTypeAny;
}

declare module 'fastify' {
  interface FastifyInstance {
    apiRoutes: () => ApiRoute[];
  }
}

export async function routeCatalogPlugin(app: FastifyInstance): Promise<void> {
  const routes = new Map<string, ApiRoute>();
  app.decorate('apiRoutes', () => [...routes.values()]);

  app.addHook('onRoute', (options) => {
    const url = options.url.length > 1 && options.url.endsWith('/') ? options.url.slice(0, -1) : options.url;
    if (!url.startsWith('/v1/') || options.websocket) return;

    for (const method of [options.method].flat()) {
      if (method === 'HEAD' || method === 'OPTIONS') continue;
      const { query, body } = validatorSchemas(options.preHandler);
      routes.set(`${method} ${url}`, {
        method,
        url,
        // Schema choosers (functions of the request) cannot be described up front.
        query: typeof query === 'function' ? undefined : query,
        body: typeof body === 'function' || method === 'GET' ? undefined : body,
      });
    }
  });
}

// Not encapsulated: the hook must see routes registered by sibling plugins.
(routeCatalogPlugin as unknown as Record<symbol, unknown>)[Symbol.for('skip-override')] = true;
