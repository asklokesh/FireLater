import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { assetService } from '../services/asset.js';
import { requirePermission } from '../middleware/auth.js';
import { parsePagination, createPaginatedResponse } from '../utils/pagination.js';
import { NotFoundError } from '../utils/errors.js';
import { validate } from '../middleware/validation.js';
import {
  assetIdSchema, createAssetSchema, updateAssetSchema, assetRelationshipSchema,
  type CreateAssetInput, type UpdateAssetInput,
  listAssetsQuerySchema,
  type AssetIdInput,
  type ListAssetsQueryInput,
} from '../schemas/assets.js';


// Query parameter schemas


/**
 * Asset Management Routes
 * Full implementation with input validation
 */
export default async function assetRoutes(app: FastifyInstance) {
  // GET /api/assets/stats/overview - Get asset statistics
  app.get('/stats/overview', {
    preHandler: [requirePermission('assets:read')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { tenantSlug } = request.user;

    const stats = await assetService.getAssetStats(tenantSlug);

    reply.send(stats);
  });

  // GET /api/assets - List assets with filters and pagination
  app.get('/', {
    preHandler: [requirePermission('assets:read'), validate({ query: listAssetsQuerySchema })],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { tenantSlug } = request.user;
    const query = request.query as Record<string, string>;

    // Validate query parameters
    const validatedQuery = request.query as ListAssetsQueryInput;
    const pagination = parsePagination(query);

    const filters = {
      assetType: validatedQuery.asset_type,
      category: validatedQuery.category,
      status: validatedQuery.status,
      search: validatedQuery.search || validatedQuery.q,
      ownerId: validatedQuery.owner_id,
      assignedToId: validatedQuery.assigned_to_id,
      department: validatedQuery.department,
      page: pagination.page,
      limit: pagination.perPage,
    };

    const result = await assetService.listAssets(tenantSlug, filters);

    reply.send(createPaginatedResponse(result.assets, result.total, pagination));
  });

  // GET /api/assets/:id - Get asset by ID
  app.get<{ Params: { id: string } }>('/:id', {
    preHandler: [requirePermission('assets:read'), validate({ params: assetIdSchema })],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;

    // Validate ID parameter
    const { id } = request.params as AssetIdInput;

    const asset = await assetService.getAsset(tenantSlug, id);

    if (!asset) throw new NotFoundError('Asset', id);
    reply.send(asset);
  });

  app.post<{ Body: CreateAssetInput }>('/', {
    preHandler: [requirePermission('assets:create'), validate({ body: createAssetSchema })],
  }, async (request, reply) => {
    const asset = await assetService.createAsset(request.user.tenantSlug, request.body, request.user.userId);
    return reply.code(201).send(asset);
  });

  app.route<{ Params: AssetIdInput; Body: UpdateAssetInput }>({
    method: ['PUT', 'PATCH'], url: '/:id',
    preHandler: [requirePermission('assets:update'), validate({ params: assetIdSchema, body: updateAssetSchema })],
    handler: async request => {
      const asset = await assetService.updateAsset(request.user.tenantSlug, request.params.id, request.body);
      if (!asset) throw new NotFoundError('Asset', request.params.id);
      return asset;
    },
  });

  app.delete<{ Params: AssetIdInput }>('/:id', {
    preHandler: [requirePermission('assets:delete'), validate({ params: assetIdSchema })],
  }, async (request, reply) => {
    if (!(await assetService.deleteAsset(request.user.tenantSlug, request.params.id))) throw new NotFoundError('Asset', request.params.id);
    return reply.code(204).send();
  });

  app.get<{ Params: AssetIdInput }>('/:id/relationships', { preHandler: requirePermission('assets:read') },
    async request => assetService.getAssetRelationships(request.user.tenantSlug, request.params.id));
  app.post<{ Params: AssetIdInput; Body: { childAssetId: string; relationshipType: string } }>('/:id/relationships', {
    preHandler: [requirePermission('asset_relationships:create'), validate({ body: assetRelationshipSchema })],
  }, async (request, reply) => reply.code(201).send(await assetService.createAssetRelationship(
    request.user.tenantSlug, request.params.id, request.body.childAssetId, request.body.relationshipType)));

  app.delete<{ Params: AssetIdInput }>('/relationships/:id', { preHandler: requirePermission('asset_relationships:delete') },
    async (request, reply) => {
      if (!(await assetService.deleteAssetRelationship(request.user.tenantSlug, request.params.id))) {
        throw new NotFoundError('Asset relationship', request.params.id);
      }
      return reply.code(204).send();
    });

  app.get<{ Params: AssetIdInput }>('/:id/issues', { preHandler: [requirePermission('assets:read'), requirePermission('issues:read')] },
    async request => ({ data: await assetService.getAssetIssues(request.user.tenantSlug, request.params.id) }));
  app.get<{ Params: AssetIdInput }>('/:id/changes', { preHandler: [requirePermission('assets:read'), requirePermission('changes:read')] },
    async request => ({ data: await assetService.getAssetChanges(request.user.tenantSlug, request.params.id) }));

  app.route<{ Params: { id: string; issueId: string } }>({
    method: ['POST', 'DELETE'], url: '/:id/issues/:issueId',
    preHandler: [requirePermission('assets:link'), requirePermission('issues:update')],
    handler: async (request, reply) => {
      const { id, issueId } = request.params;
      if (request.method === 'POST') await assetService.linkAssetToIssue(request.user.tenantSlug, id, issueId);
      else await assetService.unlinkAssetFromIssue(request.user.tenantSlug, id, issueId);
      return reply.code(204).send();
    },
  });
}
