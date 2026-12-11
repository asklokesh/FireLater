import type { FastifyInstance, FastifyRequest } from 'fastify';
import { authenticate } from '../middleware/auth.js';
import { validate } from '../middleware/validation.js';
import {
  aiActionSchema, aiChatSchema, saveAiSettingsSchema,
  type AiActionInput, type AiChatInput, type SaveAiSettingsInput,
} from '../schemas/ai.js';
import { aiSettingsService } from '../services/ai-settings.js';
import { runChat, toChatAction } from '../services/ai-chat.js';
import { executeCall, resolveCall } from '../services/ai-tools.js';
import { BadRequestError } from '../utils/errors.js';

const perUser = (request: FastifyRequest) => `${request.user.tenantSlug}:${request.user.userId}`;

export default async function aiRoutes(app: FastifyInstance) {
  // My provider settings (the key itself is never returned)
  app.get('/settings', { preHandler: [authenticate] }, async (request) => {
    const { tenantSlug, userId } = request.user;
    return aiSettingsService.get(tenantSlug, userId);
  });

  app.put('/settings', {
    preHandler: [authenticate, validate({ body: saveAiSettingsSchema })],
  }, async (request) => {
    const { tenantSlug, userId } = request.user;
    return aiSettingsService.save(tenantSlug, userId, request.body as SaveAiSettingsInput);
  });

  app.delete('/settings', { preHandler: [authenticate] }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    await aiSettingsService.remove(tenantSlug, userId);
    return reply.status(204).send();
  });

  // Chat: runs the model with tools that call this API as the signed-in user
  app.post('/chat', {
    preHandler: [
      authenticate,
      validate({ body: aiChatSchema, rateLimit: { max: 30, windowMs: 60_000, keyGenerator: perUser } }),
    ],
  }, async (request) => {
    const { tenantSlug, userId } = request.user;
    const { messages } = request.body as AiChatInput;
    const credentials = await aiSettingsService.getCredentials(tenantSlug, userId);
    return runChat(request.server, request, credentials, messages);
  });

  // Run a call the assistant queued, after the user approved it
  app.post('/actions', {
    preHandler: [authenticate, validate({ body: aiActionSchema })],
  }, async (request) => {
    const resolved = resolveCall(request.server.apiRoutes(), request.body as AiActionInput);
    if ('error' in resolved) throw new BadRequestError(resolved.error);

    const result = await executeCall(request.server, request, resolved);
    return {
      ...toChatAction('approved_action', resolved, result),
      error: result.ok ? undefined : (result.data as { message?: string } | null)?.message,
    };
  });
}
