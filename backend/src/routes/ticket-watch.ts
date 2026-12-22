import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeAny } from 'zod';
import { requirePermission } from '../middleware/auth.js';
import { validate } from '../middleware/validation.js';
import { ticketWatcherService } from '../services/ticket-watchers.js';
import type { TicketType } from '../services/ticket-events.js';
import { NotFoundError } from '../utils/errors.js';

/**
 * GET, POST and DELETE /:id/watch for a ticket resource. Anyone who can read
 * the ticket may watch it; only their own subscription is changed.
 * POST /:id/unwatch is the same as DELETE, for the browser app: the API's CORS
 * policy does not let it send DELETE.
 */
export function registerWatchRoutes(
  app: FastifyInstance,
  options: {
    ticketType: TicketType;
    permission: string;
    resourceName: string;
    paramsSchema: ZodTypeAny;
    findById: (tenantSlug: string, id: string) => Promise<{ id: string } | null>;
  }
): void {
  const { ticketType, permission, resourceName, paramsSchema, findById } = options;

  const handle = (action: 'get' | 'watch' | 'unwatch') => async (request: FastifyRequest) => {
    const { tenantSlug, userId } = request.user;
    const { id } = request.params as { id: string };
    const ticket = await findById(tenantSlug, id);
    if (!ticket) {
      throw new NotFoundError(resourceName, id);
    }
    return ticketWatcherService[action](tenantSlug, ticketType, ticket.id, userId);
  };

  const preHandler = [requirePermission(permission), validate({ params: paramsSchema })];
  app.get('/:id/watch', { preHandler }, handle('get'));
  app.post('/:id/watch', { preHandler }, handle('watch'));
  app.delete('/:id/watch', { preHandler }, handle('unwatch'));
  app.post('/:id/unwatch', { preHandler }, handle('unwatch'));
}
