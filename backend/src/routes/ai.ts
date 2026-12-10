import { FastifyInstance, FastifyRequest } from 'fastify';
import { authenticate } from '../middleware/auth.js';
import { validate } from '../middleware/validation.js';
import { aiApiKeySchema, chatSchema, modelsQuerySchema, type AiProvider, type ChatInput } from '../schemas/ai.js';
import { runAssistantStep } from '../services/ai/assistant.js';
import { listModels } from '../services/ai/providers.js';
import { BadRequestError } from '../utils/errors.js';

/** The provider key comes with each request and is never stored on the server. */
function apiKeyOf(request: FastifyRequest): string {
  const parsed = aiApiKeySchema.safeParse(request.headers['x-ai-api-key']);
  if (!parsed.success) throw new BadRequestError('Add your AI provider API key in the assistant settings');
  return parsed.data;
}

export default async function aiRoutes(app: FastifyInstance) {
  app.get('/models', {
    preHandler: [authenticate, validate({ query: modelsQuerySchema })],
  }, async (request, reply) => {
    const { provider } = request.query as { provider: AiProvider };
    return reply.send({ data: await listModels(provider, apiKeyOf(request)) });
  });

  app.post('/chat', {
    preHandler: [
      authenticate,
      validate({
        body: chatSchema,
        rateLimit: { max: 60, windowMs: 60_000, keyGenerator: (request) => request.user.userId },
      }),
    ],
  }, async (request, reply) => {
    const result = await runAssistantStep(app, request, apiKeyOf(request), request.body as ChatInput);
    return reply.send(result);
  });
}
