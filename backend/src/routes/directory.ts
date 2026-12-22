import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../middleware/auth.js';
import { validate } from '../middleware/validation.js';
import { applyGraph, previewGraph, testGraph } from '../services/directory/graph.js';
import { configure, directoryTx, graphConfig, rotate, settings } from '../services/directory/store.js';

export default async function directoryRoutes(app: FastifyInstance) {
  const admin = requirePermission('admin:write');
  app.get('/', { preHandler: admin }, async (r) => directoryTx(r.user.tenantSlug, settings));
  app.put<{ Body: z.infer<typeof graphConfig> }>(
    '/connection',
    { preHandler: [admin, validate({ body: graphConfig })] },
    async (r) => directoryTx(r.user.tenantSlug, (d) => configure(d, r.body)),
  );
  app.delete('/connection', { preHandler: admin }, async (r) =>
    directoryTx(r.user.tenantSlug, async (d) => {
      await d.db.query(
        `UPDATE ${d.s}.directory_config SET client_secret=NULL,client_id=NULL,revision=revision+1`,
      );
      await d.db.query(`DELETE FROM ${d.s}.directory_previews`);
      return settings(d);
    }),
  );
  app.post('/token', { preHandler: admin }, async (r, reply) => {
    const token = await directoryTx(r.user.tenantSlug, (d) => rotate(d, true));
    reply.header('Cache-Control', 'no-store');
    return { token };
  });
  app.delete('/token', { preHandler: admin }, async (r) => {
    await directoryTx(r.user.tenantSlug, (d) => rotate(d, false));
    return { revoked: true };
  });
  app.post('/test', { preHandler: admin }, async (r) => testGraph(r.user.tenantSlug));
  app.post('/preview', { preHandler: admin }, async (r) => previewGraph(r.user.tenantSlug, r.user.userId));
  const input = z.object({ previewId: z.guid() }).strict();
  app.post<{ Body: z.infer<typeof input> }>(
    '/apply',
    { preHandler: [admin, validate({ body: input })] },
    async (r) => applyGraph(r.user.tenantSlug, r.user.userId, r.body.previewId),
  );
}
