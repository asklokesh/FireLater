import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, userHasPermission } from '../middleware/auth.js';
import { validate } from '../middleware/validation.js';
import { getMyWork, workTypes, type WorkType } from '../services/my-work.js';
import { isPortalUser } from '../services/ticket-access.js';

const query = z.object({
  type: z.enum(['all', ...workTypes]).default('all'),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export default async function myWorkRoutes(app: FastifyInstance) {
  app.get('/', { preHandler: [authenticate, validate({ query })] }, async (request) => {
    const { tenantSlug, userId } = request.user;
    const { type, page, limit } = request.query as z.infer<typeof query>;
    const allowed: WorkType[] = [];
    for (const kind of workTypes) {
      if (await userHasPermission(request, kind + 's:read')) allowed.push(kind);
    }
    return getMyWork(tenantSlug, userId, allowed, type, page, limit, isPortalUser(request.user));
  });
}
