import type { FastifyPluginAsync } from 'fastify';
import { ARCHIVE_LIMIT } from '../services/migration/archive.js';
import multipart from '@fastify/multipart';
import { z } from 'zod';
import { migrationService } from '../services/migration/index.js';
import { requirePermission } from '../middleware/auth.js';
import { validate } from '../middleware/validation.js';
import { BadRequestError, ForbiddenError } from '../utils/errors.js';
import {
  supportedSource,
  supportedEntity,
  executeMigrationBodySchema,
  saveMappingTemplateSchema,
  type SaveMappingTemplateInput,
  jobIdParamSchema,
} from '../schemas/migration.js';

const fieldsSchema = z
  .object({
    sourceSystem: supportedSource,
    entityType: supportedEntity,
    mappingTemplateId: z.guid().optional(),
    tenantSlug: z.string().optional(),
    dryRun: z.enum(['true', 'false']).optional(),
  })
  .strict();
function scoped(actorTenant: string, supplied?: string) {
  if (supplied && actorTenant !== supplied) throw new ForbiddenError('Workspace access denied.');
  return actorTenant;
}
const migrationRoutes: FastifyPluginAsync = async (app) => {
  await app.register(multipart, {
    limits: { files: 1, fileSize: ARCHIVE_LIMIT, fields: 5, parts: 6, fieldSize: 512 },
  });
  const onRequest = [requirePermission('admin:write')];
  app.post('/upload', { onRequest }, async (request, reply) => {
    if (!request.isMultipart()) throw new BadRequestError('Upload a multipart file.');
    let file: Buffer | undefined,
      name = '';
    const fields: Record<string, string> = Object.create(null);
    for await (const part of request.parts()) {
      if (part.type === 'file') {
        if (file || part.fieldname !== 'file') throw new BadRequestError('Upload one file named file.');
        file = await part.toBuffer();
        name = part.filename.replaceAll('\\', '/').split('/').pop()?.slice(0, 255) || 'upload';
      } else {
        if (Object.hasOwn(fields, part.fieldname)) throw new BadRequestError('Duplicate upload field.');
        fields[part.fieldname] = String(part.value);
      }
    }
    const parsed = fieldsSchema.safeParse(fields);
    if (!file || !parsed.success)
      throw new BadRequestError('Select one file, a supported source and a record type.');
    const { sourceSystem, entityType, mappingTemplateId, tenantSlug } = parsed.data;
    const result = await migrationService.createMigrationJob(
      {
        tenantSlug: scoped(request.user.tenantSlug, tenantSlug),
        sourceSystem,
        entityType,
        mappingTemplateId,
        file,
        filename: name,
      },
      request.user.userId,
    );
    return reply.code(200).send(result);
  });
  app.get<{ Querystring: { tenantSlug?: string; limit?: number } }>(
    '/',
    {
      onRequest,
      preHandler: [
        validate({
          query: z.object({
            tenantSlug: z.string().optional(),
            limit: z.coerce.number().int().min(1).max(100).optional(),
          }),
        }),
      ],
    },
    async (request) =>
      migrationService.listJobs(
        scoped(request.user.tenantSlug, request.query.tenantSlug),
        request.query.limit,
      ),
  );
  app.get<{ Params: { jobId: string } }>(
    '/:jobId',
    { onRequest, preHandler: [validate({ params: jobIdParamSchema })] },
    async (request) => migrationService.getJobById(request.user.tenantSlug, request.params.jobId),
  );
  app.post<{ Params: { jobId: string }; Body: { continueOnError?: boolean } }>(
    '/:jobId/execute',
    { onRequest, preHandler: [validate({ params: jobIdParamSchema, body: executeMigrationBodySchema })] },
    async (request) =>
      migrationService.executeMigration(
        request.user.tenantSlug,
        request.params.jobId,
        request.user.userId,
        request.body?.continueOnError,
      ),
  );
  app.post<{ Body: SaveMappingTemplateInput }>(
    '/templates',
    { onRequest, preHandler: [validate({ body: saveMappingTemplateSchema })] },
    async (request, reply) => {
      const data = request.body;
      const templateId = await migrationService.saveMappingTemplate(
        scoped(request.user.tenantSlug, data.tenantSlug),
        data.name,
        data,
        request.user.userId,
      );
      return reply.code(201).send({ templateId });
    },
  );
};
export default migrationRoutes;
