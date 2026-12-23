import { FastifyPluginAsync, FastifyRequest, FastifyReply } from 'fastify';
import multipart from '@fastify/multipart';
import { authenticate, requirePermission, userHasPermission } from '../middleware/auth.js';
import { ForbiddenError, NotFoundError } from '../utils/errors.js';
import { tenantService } from '../services/tenant.js';
import { validate } from '../middleware/validation.js';
import { entityParams, uploadUrlSchema, confirmUploadSchema } from '../schemas/attachments.js';
import { storageService, EntityType } from '../services/storage.js';
import { assertAttachmentTargetAccess, isPortalUser } from '../services/ticket-access.js';

// ============================================
// ATTACHMENTS ROUTES
// ============================================

const moduleFor = { issue: 'issues', comment: 'issues', change: 'changes', request: 'requests', application: 'applications' };
function visibilityFlag(metadata: Record<string, unknown> | undefined, flag: 'internal'|'restricted') {
  const origin = metadata?.legacyImport;
  return !!origin && typeof origin === 'object' && (origin as Record<string,unknown>)[flag] === true;
}
/** Adding a file to a ticket is a reply, so the comment permission covers it. */
async function mayWrite(request: FastifyRequest, type: EntityType) {
  const module = moduleFor[type];
  if (await userHasPermission(request, module + ':update')) return true;
  return (module === 'issues' || module === 'requests') && userHasPermission(request, module + ':comment');
}
function attachmentAccess(action: 'read' | 'write' | 'delete') {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    await authenticate(request, reply);
    const params = request.params as { id?: string; entityType?: EntityType };
    const body = request.body as { entityType?: EntityType; entityId?: string } | undefined;
    let type = params.entityType || body?.entityType;
    let target = (params as { entityId?: string }).entityId || body?.entityId;
    let uploadedBy: string | undefined;
    if (params.id) {
      const file = await storageService.getById(request.user.tenantSlug, params.id);
      if (!file) throw new NotFoundError('Attachment', params.id);
      type = file.entity_type as EntityType;
      target = file.entity_id;
      uploadedBy = file.uploaded_by;
      if (isPortalUser(request.user)) {
        // Another person's attachment reads as missing, under the id that was asked for.
        await assertAttachmentTargetAccess(request.user, type, target).catch((error) => {
          throw error instanceof NotFoundError ? new NotFoundError('Attachment', params.id) : error;
        });
      }
      if ((visibilityFlag(file.metadata,'restricted') && !request.user.roles.includes('admin')) ||
          (visibilityFlag(file.metadata,'internal') && (isPortalUser(request.user) || !(await userHasPermission(request, moduleFor[type] + ':update'))))) {
        throw new NotFoundError('Attachment', params.id);
      }
    }
    if (!type || !Object.hasOwn(moduleFor, type)) {
      throw new ForbiddenError('Attachment access is restricted for this record.');
    }
    if (!params.id) await assertAttachmentTargetAccess(request.user, type, String(target));
    let allowed: boolean;
    if (action === 'read') {
      allowed = await userHasPermission(request, moduleFor[type] + ':read');
    } else {
      // Someone who may only reply can take back their own upload, never another person's.
      allowed = (await mayWrite(request, type)) && (action === 'write' || uploadedBy === request.user.userId ||
        (await userHasPermission(request, moduleFor[type] + ':update')));
    }
    if (!allowed) throw new ForbiddenError('Attachment access is restricted for this record.');
  };
}

const attachmentsRoutes: FastifyPluginAsync = async (app) => {
  // Register multipart for file uploads in this route only
  await app.register(multipart, {
    limits: {
      fileSize: 50 * 1024 * 1024, // 50 MB
    },
  });
  // Get presigned URL for direct upload
  app.post<{
    Body: {
      entityType: EntityType;
      entityId: string;
      filename: string;
      mimeType: string;
      fileSize: number;
    };
  }>(
    '/upload-url',
    {
      preHandler: [validate({ body: uploadUrlSchema }), attachmentAccess('write')],
    },
    async (request, _reply) => {
      const { tenantSlug } = request.user;
      const { entityType, entityId, filename, mimeType, fileSize } = request.body;

      const result = await storageService.generateUploadUrl(
        tenantSlug,
        entityType,
        entityId,
        filename,
        mimeType,
        fileSize
      );

      return result;
    }
  );

  // Confirm upload (after direct upload to S3)
  app.post<{
    Body: {
      entityType: EntityType;
      entityId: string;
      storageKey: string;
      filename: string;
      mimeType: string;
      fileSize: number;
      checksum?: string;
      metadata?: Record<string, unknown>;
    };
  }>(
    '/confirm-upload',
    {
      preHandler: [validate({ body: confirmUploadSchema }), attachmentAccess('write')],
    },
    async (request, _reply) => {
      const { tenantSlug, userId } = request.user;
      const { entityType, entityId, storageKey, filename, mimeType, fileSize, checksum, metadata } =
        request.body;

      // Create attachment record (file already uploaded via presigned URL)
      const bucket = await storageService.verifyDirectUpload(tenantSlug, entityType, entityId, storageKey, mimeType, fileSize);
      const schema = tenantService.getSchemaName(tenantSlug);
      const { pool } = await import('../config/database.js');

      const result = await pool.query(
        `INSERT INTO ${schema}.attachments (
          entity_type, entity_id, filename, original_filename,
          file_size, mime_type, file_extension, storage_key,
          checksum, metadata, uploaded_by, storage_bucket
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        RETURNING *`,
        [
          entityType,
          entityId,
          storageKey.split('/').pop(), // stored filename
          filename,
          fileSize,
          mimeType,
          filename.includes('.') ? filename.substring(filename.lastIndexOf('.')) : '',
          storageKey,
          checksum || null,
          // Provenance fields are for imports and staff, not for someone who may only reply.
          JSON.stringify(isPortalUser(request.user) ? {} : metadata || {}),
          userId,
          bucket,
        ]
      );

      await storageService.invalidateUploadCaches(tenantSlug, entityType, entityId);
      return result.rows[0];
    }
  );

  // Upload file directly (for smaller files)
  app.post<{
    Params: { entityType: EntityType; entityId: string };
  }>(
    '/:entityType/:entityId',
    {
      preHandler: [validate({ params: entityParams }), attachmentAccess('write')],
    },
    async (request, reply) => {
      const { tenantSlug, userId } = request.user;
      const { entityType, entityId } = request.params;

      // Handle multipart upload
      const data = await request.file();

      if (!data) {
        return reply.status(400).send({ error: 'No file uploaded' });
      }

      const buffer = await data.toBuffer();

      const result = await storageService.upload({
        tenantSlug,
        entityType,
        entityId,
        filename: data.filename,
        content: buffer,
        mimeType: data.mimetype,
        uploadedBy: userId,
      });

      return result;
    }
  );

  // List attachments for an entity
  app.get<{
    Params: { entityType: EntityType; entityId: string };
  }>(
    '/:entityType/:entityId',
    {
      preHandler: [attachmentAccess('read')],
    },
    async (request, _reply) => {
      const { tenantSlug } = request.user;
      const { entityType, entityId } = request.params;

      const attachments = await storageService.listByEntity(tenantSlug, entityType, entityId);

      const visible = request.user.roles.includes('admin') ? attachments : attachments.filter(file=>!visibilityFlag(file.metadata,'restricted'));
      if (visible.some(file=>visibilityFlag(file.metadata,'internal')) && (isPortalUser(request.user) || !(await userHasPermission(request,moduleFor[entityType]+':update')))) {
        return { attachments: visible.filter(file=>!visibilityFlag(file.metadata,'internal')) };
      }
      return { attachments: visible };
    }
  );

  // Get single attachment details
  app.get<{
    Params: { id: string };
  }>(
    '/file/:id',
    {
      preHandler: [attachmentAccess('read')],
    },
    async (request, _reply) => {
      const { tenantSlug } = request.user;
      const { id } = request.params;

      const attachment = await storageService.getById(tenantSlug, id);

      if (!attachment) {
        throw { statusCode: 404, message: 'Attachment not found' };
      }

      return attachment;
    }
  );

  // Get download URL
  app.get<{
    Params: { id: string };
    Querystring: { expires?: string };
  }>(
    '/file/:id/download-url',
    {
      preHandler: [attachmentAccess('read')],
    },
    async (request, _reply) => {
      const { tenantSlug } = request.user;
      const { id } = request.params;
      const expiresIn = parseInt(request.query.expires || '3600', 10);

      const url = await storageService.getDownloadUrl(tenantSlug, id, expiresIn);

      return { url, expiresIn };
    }
  );

  // Get view URL (inline display)
  app.get<{
    Params: { id: string };
    Querystring: { expires?: string };
  }>(
    '/file/:id/view-url',
    {
      preHandler: [attachmentAccess('read')],
    },
    async (request, _reply) => {
      const { tenantSlug } = request.user;
      const { id } = request.params;
      const expiresIn = parseInt(request.query.expires || '3600', 10);

      const url = await storageService.getViewUrl(tenantSlug, id, expiresIn);

      return { url, expiresIn };
    }
  );

  // Download file directly
  app.get<{
    Params: { id: string };
  }>(
    '/file/:id/download',
    {
      preHandler: [attachmentAccess('read')],
    },
    async (request, reply) => {
      const { tenantSlug } = request.user;
      const { id } = request.params;

      const { content, filename, mimeType } = await storageService.download(tenantSlug, id);
      return reply
        .header('Content-Type', mimeType)
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(filename))
        .send(content);
    }
  );

  // Delete attachment
  app.delete<{
    Params: { id: string };
  }>(
    '/file/:id',
    {
      preHandler: [attachmentAccess('delete')],
    },
    async (request, _reply) => {
      const { tenantSlug, userId } = request.user;
      const { id } = request.params;

      await storageService.delete(tenantSlug, id, userId);

      return { success: true };
    }
  );

  // Get storage usage
  app.get(
    '/usage',
    {
      preHandler: [requirePermission('admin:read')],
    },
    async (request, _reply) => {
      const { tenantSlug } = request.user;

      const usage = await storageService.getStorageUsage(tenantSlug);

      return usage;
    }
  );
};

export default attachmentsRoutes;
