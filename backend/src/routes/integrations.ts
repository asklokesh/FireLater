import { sayIn } from '../i18n/index.js';
import { requestLanguage } from '../plugins/i18n.js';
import { FastifyInstance } from 'fastify';
import {
  apiKeysService,
  webhooksService,
  integrationsService,
  WEBHOOK_EVENTS,
  INTEGRATION_TYPES,
} from '../services/integrations.js';
import { requirePermission } from '../middleware/auth.js';
import { validate } from '../middleware/validation.js';
import {
  createApiKeySchema,
  createWebhookSchema,
  validateApiKeySchema,
  createIntegrationSchema,
  updateApiKeySchema,
  updateIntegrationSchema,
  updateWebhookSchema,
  type CreateApiKeyInput,
  type CreateWebhookInput,
  type CreateIntegrationInput,
  type UpdateApiKeyInput,
  type UpdateIntegrationInput,
  type UpdateWebhookInput,
} from '../schemas/integrations.js';

// re-exported for existing importers/tests
export { createApiKeySchema, createWebhookSchema };

// ============================================
// INTEGRATIONS, WEBHOOKS & API KEYS ROUTES
// ============================================

// Integration Schemas


// Export schemas for testing
export { updateWebhookSchema, createIntegrationSchema, updateIntegrationSchema };

function publicWebhook<T extends { secret?: string; custom_headers?: Record<string, string> }>(hook: T) {
  const { secret: _secret, custom_headers: _headers, ...metadata } = hook;
  return metadata;
}
function publicApiKey<T extends { id: string; key_hash?: string }>(key: T) {
  const { key_hash: _hash, ...metadata } = key;
  return metadata;
}

export default async function integrationsRoutes(fastify: FastifyInstance) {
  // ============================================
  // METADATA ENDPOINTS
  // ============================================

  // Get available webhook events (no auth required)
  fastify.get('/webhooks/events', async () => {
    return { data: WEBHOOK_EVENTS };
  });

  // Get available integration types (no auth required)
  fastify.get('/types', async (request) => {
    const say = sayIn(requestLanguage(request));
    return { data: INTEGRATION_TYPES.map((type) => ({ ...type, name: say(type.name), description: say(type.description) })) };
  });

  // ============================================
  // API KEYS ENDPOINTS
  // ============================================

  // List API keys
  fastify.get('/api-keys', { preHandler: [requirePermission('api_keys:read')] }, async (request) => {
    const { tenantSlug } = request.user;
    const keys = await apiKeysService.list(tenantSlug);
    return { data: keys.map(publicApiKey) };
  });

  // Get single API key
  fastify.get('/api-keys/:id', { preHandler: [requirePermission('api_keys:read')] }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as { id: string };

    const key = await apiKeysService.findById(tenantSlug, id);

    if (!key) {
      return reply.code(404).send({ error: 'API key not found' });
    }

    return { data: publicApiKey(key) };
  });

  // Create API key
  fastify.post('/api-keys', { preHandler: [requirePermission('api_keys:create'), validate({ body: createApiKeySchema })] }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const body = request.body as CreateApiKeyInput;

    try {
      const result = await apiKeysService.create(tenantSlug, userId, {
        name: body.name,
        description: body.description,
        permissions: body.permissions,
        rateLimit: body.rateLimit,
        expiresAt: body.expiresAt ? new Date(body.expiresAt) : undefined,
        ipWhitelist: body.ipWhitelist,
      });

      // Return the full key only on creation
      return reply.code(201).send({
        data: publicApiKey(result.apiKey),
        key: result.key,
        message: 'Store this key securely - it will not be shown again',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to create API key';
      return reply.code(400).send({ error: message });
    }
  });

  // Update API key
  fastify.patch('/api-keys/:id', { preHandler: [requirePermission('api_keys:update'), validate({ body: updateApiKeySchema })] }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as { id: string };
    const body = request.body as UpdateApiKeyInput;

    try {
      const key = await apiKeysService.update(tenantSlug, id, {
        name: body.name,
        description: body.description ?? undefined,
        permissions: body.permissions,
        rateLimit: body.rateLimit,
        isActive: body.isActive,
        expiresAt: body.expiresAt === null ? null : body.expiresAt ? new Date(body.expiresAt) : undefined,
        ipWhitelist: body.ipWhitelist,
      });

      if (!key) {
        return reply.code(404).send({ error: 'API key not found' });
      }

      return { data: publicApiKey(key) };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to update API key';
      return reply.code(400).send({ error: message });
    }
  });

  // Delete API key
  fastify.delete('/api-keys/:id', { preHandler: [requirePermission('api_keys:delete')] }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as { id: string };

    try {
      const deleted = await apiKeysService.delete(tenantSlug, id);

      if (!deleted) {
        return reply.code(404).send({ error: 'API key not found' });
      }

      return reply.code(204).send();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to delete API key';
      return reply.code(400).send({ error: message });
    }
  });

  // Validate API key (for testing)
  fastify.post('/api-keys/validate', { preHandler: [requirePermission('api_keys:read'), validate({ body: validateApiKeySchema })] }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const body = request.body as { key: string };

    if (!body.key) {
      return reply.code(400).send({ error: 'API key is required' });
    }

    const apiKey = await apiKeysService.validateKey(tenantSlug, body.key);

    return { data: { valid: !!apiKey, apiKey } };
  });

  // ============================================
  // WEBHOOKS ENDPOINTS
  // ============================================

  // List webhooks
  fastify.get('/webhooks', { preHandler: [requirePermission('webhooks:read')] }, async (request) => {
    const { tenantSlug } = request.user;
    const webhooks = await webhooksService.list(tenantSlug);
    return { data: webhooks.map(publicWebhook) };
  });

  // Get single webhook
  fastify.get('/webhooks/:id', { preHandler: [requirePermission('webhooks:read')] }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as { id: string };

    const webhook = await webhooksService.findById(tenantSlug, id);

    if (!webhook) {
      return reply.code(404).send({ error: 'Webhook not found' });
    }

    return { data: publicWebhook(webhook) };
  });

  // Create webhook
  fastify.post('/webhooks', { preHandler: [requirePermission('webhooks:create'), validate({ body: createWebhookSchema })] }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const body = request.body as CreateWebhookInput;

    try {
      const webhook = await webhooksService.create(tenantSlug, userId, {
        name: body.name,
        description: body.description,
        url: body.url,
        secret: body.secret,
        events: body.events,
        filters: body.filters,
        retryCount: body.retryCount,
        retryDelay: body.retryDelay,
        timeout: body.timeout,
        customHeaders: body.customHeaders,
      });

      return reply.code(201).send({ data: { ...publicWebhook(webhook), secret: webhook.secret } });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to create webhook';
      return reply.code(400).send({ error: message });
    }
  });

  // Update webhook
  fastify.patch('/webhooks/:id', { preHandler: [requirePermission('webhooks:update'), validate({ body: updateWebhookSchema })] }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as { id: string };
    const body = request.body as UpdateWebhookInput;

    try {
      const webhook = await webhooksService.update(tenantSlug, id, {
        name: body.name,
        description: body.description ?? undefined,
        url: body.url,
        secret: body.secret ?? undefined,
        events: body.events,
        filters: body.filters,
        isActive: body.isActive,
        retryCount: body.retryCount,
        retryDelay: body.retryDelay,
        timeout: body.timeout,
        customHeaders: body.customHeaders,
      });

      if (!webhook) {
        return reply.code(404).send({ error: 'Webhook not found' });
      }

      return { data: publicWebhook(webhook) };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to update webhook';
      return reply.code(400).send({ error: message });
    }
  });

  // Delete webhook
  fastify.delete('/webhooks/:id', { preHandler: [requirePermission('webhooks:delete')] }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as { id: string };

    try {
      const deleted = await webhooksService.delete(tenantSlug, id);

      if (!deleted) {
        return reply.code(404).send({ error: 'Webhook not found' });
      }

      return reply.code(204).send();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to delete webhook';
      return reply.code(400).send({ error: message });
    }
  });

  // Test webhook
  fastify.post('/webhooks/:id/test', { preHandler: [requirePermission('webhooks:update')] }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as { id: string };

    try {
      const result = await webhooksService.testWebhook(tenantSlug, id);
      return { data: result };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to test webhook';
      return reply.code(400).send({ error: message });
    }
  });

  // Get webhook deliveries
  fastify.get('/webhooks/:id/deliveries', { preHandler: [requirePermission('webhooks:read')] }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as { id: string };
    const query = request.query as {
      status?: string;
      page?: string;
      limit?: string;
    };

    const webhook = await webhooksService.findById(tenantSlug, id);

    if (!webhook) {
      return reply.code(404).send({ error: 'Webhook not found' });
    }

    const limit = query.limit ? parseInt(query.limit) : 50;

    const page = Number(query.page ?? 1);
    if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 200 ||
        (query.status && !['pending','success','failed','retrying'].includes(query.status))) {
      return reply.code(400).send({error:'Invalid delivery status or pagination'});
    }
    const deliveries = await webhooksService.getDeliveries(tenantSlug, id, limit, query.status, (page-1)*limit);

    return {
      data: deliveries,
      meta: {
        total: deliveries.length,
        limit,
      },
    };
  });

  // ============================================
  // INTEGRATIONS ENDPOINTS
  // ============================================

  // List integrations
  fastify.get('/', { preHandler: [requirePermission('integrations:read')] }, async (request) => {
    const { tenantSlug } = request.user;

    const integrations = await integrationsService.list(tenantSlug);

    return { data: integrations };
  });

  // Get single integration
  fastify.get('/:id', { preHandler: [requirePermission('integrations:read')] }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as { id: string };

    const integration = await integrationsService.findById(tenantSlug, id);

    if (!integration) {
      return reply.code(404).send({ error: 'Integration not found' });
    }

    return { data: integration };
  });

  // Create integration
  fastify.post('/', { preHandler: [requirePermission('integrations:create'), validate({ body: createIntegrationSchema })] }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const body = request.body as CreateIntegrationInput;

    try {
      const integration = await integrationsService.create(tenantSlug, userId, {
        name: body.name,
        type: body.type,
        description: body.description,
        config: body.config,
        credentials: body.credentials,
        syncEnabled: body.syncEnabled,
        syncInterval: body.syncInterval,
        syncDirection: body.syncDirection,
        fieldMappings: body.fieldMappings,
      });

      return reply.code(201).send({ data: integration });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to create integration';
      return reply.code(400).send({ error: message });
    }
  });

  // Update integration
  fastify.patch('/:id', { preHandler: [requirePermission('integrations:update'), validate({ body: updateIntegrationSchema })] }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as { id: string };
    const body = request.body as UpdateIntegrationInput;

    try {
      const integration = await integrationsService.update(tenantSlug, id, {
        name: body.name,
        description: body.description ?? undefined,
        config: body.config,
        credentials: body.credentials,
        isActive: body.isActive,
        syncEnabled: body.syncEnabled,
        syncInterval: body.syncInterval,
        syncDirection: body.syncDirection,
        fieldMappings: body.fieldMappings,
      });

      if (!integration) {
        return reply.code(404).send({ error: 'Integration not found' });
      }

      return { data: integration };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to update integration';
      return reply.code(400).send({ error: message });
    }
  });

  // Delete integration
  fastify.delete('/:id', { preHandler: [requirePermission('integrations:delete')] }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as { id: string };

    try {
      const deleted = await integrationsService.delete(tenantSlug, id);

      if (!deleted) {
        return reply.code(404).send({ error: 'Integration not found' });
      }

      return reply.code(204).send();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to delete integration';
      return reply.code(400).send({ error: message });
    }
  });

  // Test integration connection
  fastify.post('/:id/test', { preHandler: [requirePermission('integrations:update')] }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as { id: string };

    try {
      const result = await integrationsService.testConnection(tenantSlug, id);
      return { data: result };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to test integration';
      return reply.code(400).send({ error: message });
    }
  });

  // Get integration sync logs
  fastify.get('/:id/logs', { preHandler: [requirePermission('integrations:read')] }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as { id: string };
    const query = request.query as {
      direction?: string;
      status?: string;
      page?: string;
      limit?: string;
    };

    const integration = await integrationsService.findById(tenantSlug, id);

    if (!integration) {
      return reply.code(404).send({ error: 'Integration not found' });
    }

    const limit = query.limit ? parseInt(query.limit) : 50;

    const logs = await integrationsService.getSyncLogs(tenantSlug, id, limit);

    return {
      data: logs,
      meta: {
        total: logs.length,
        limit,
      },
    };
  });
}
