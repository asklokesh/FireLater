import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, userHasPermission } from '../middleware/auth.js';
import { validate } from '../middleware/validation.js';
import { listPortalItems } from '../services/portal.js';
import type { TicketKind } from '../services/ticket-access.js';
import { createPaginatedResponse, parsePagination } from '../utils/pagination.js';

const itemsQuery = z.object({
  state: z.enum(['open', 'closed']).default('open'),
  q: z.string().max(200).optional(),
  page: z.string().optional(),
  per_page: z.string().optional(),
});

export default async function portalRoutes(app: FastifyInstance) {
  // Always the caller's own tickets, for staff too: this is their view as an employee.
  app.get('/items', { preHandler: [authenticate, validate({ query: itemsQuery })] }, async (request) => {
    const { tenantSlug, userId } = request.user;
    const query = request.query as z.infer<typeof itemsQuery>;
    const pagination = parsePagination(query);
    const kinds: TicketKind[] = [];
    for (const kind of ['issue', 'request'] as const) {
      if (await userHasPermission(request, kind + 's:read')) kinds.push(kind);
    }
    const { items, total } = await listPortalItems(tenantSlug, userId, kinds, {
      state: query.state, search: query.q, page: pagination.page, perPage: pagination.perPage,
    });
    return createPaginatedResponse(items, total, pagination);
  });
}
