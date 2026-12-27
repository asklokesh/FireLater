import { sayIn } from '../i18n/index.js';
import { requestLanguage } from '../plugins/i18n.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { authenticate, isDeploymentOperator, loadPermissions } from '../middleware/auth.js';
import { validate } from '../middleware/validation.js';
import { workspaceLink } from '../services/assistant/navigation.js';
import { ActionCatalog } from '../services/assistant/actions.js';
import { getCredential, getSettings, providers, removeSettings, saveSettings } from '../services/assistant/settings.js';
import { BadRequestError, NotFoundError } from '../utils/errors.js';
import { auditService } from '../services/audit.js';
import { consume } from '../services/assistant/proposals.js';
import { startModel } from '../services/assistant/provider.js';
import { chatInput, cleanHistory, runConversation } from '../services/assistant/conversation.js';

const settingsInput = z.object({
  provider: z.enum(providers), model: z.string().trim().min(1).max(150).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/),
  apiKey: z.string().trim().min(1).max(2048).regex(/^\S+$/).optional(),
}).strict();
const providerInput = z.object({ provider: z.enum(providers) });
const proposalInput = z.object({ id: z.guid() });

async function sessionAccess(req: FastifyRequest) {
  const { roles, userId, tenantSlug } = req.user;
  return { roles, deploymentOperator: isDeploymentOperator(req.user), permissions: roles.includes('admin') ? [] : await loadPermissions(userId, tenantSlug) };
}

declare module 'fastify' {
  interface FastifyRequest { privateWorkspaceAction?: string }
}

/**
 * The assistant's own fixed wording (acknowledgements and link names) in the reader's language.
 * Anything the model wrote is not in the catalog and passes through unchanged.
 */
function localizeReply<T extends { message?: string; links?: Array<{ label: string; href: string }> }>(
  request: FastifyRequest,
  reply: T,
): T {
  const say = sayIn(requestLanguage(request));
  return {
    ...reply,
    ...(reply.message === undefined ? {} : { message: say(reply.message) }),
    ...(reply.links ? { links: reply.links.map((link) => ({ ...link, label: say(link.label) })) } : {}),
  };
}

export function registerAssistant(app: FastifyInstance, catalog: ActionCatalog) {
  app.addHook('onRequest', async (req, reply) => {
    const operation = req.headers['x-firelater-private-action'];
    if (operation === undefined) return;
    const template = req.routeOptions.url?.replace(/\/$/, '');
    if (typeof operation !== 'string' || operation !== req.method + ' ' + template) {
      throw new BadRequestError('The private action does not match the selected route.');
    }
    await authenticate(req, reply);
    if (!catalog.privateOperation(operation, await sessionAccess(req))) throw new NotFoundError('Private action');
    req.privateWorkspaceAction = operation;
    reply.header('Cache-Control', 'no-store');
  });
  app.addHook('onResponse', async (req, reply) => {
    if (!req.privateWorkspaceAction) return;
    await auditService.logSafe(req.user.tenantSlug, {
      userId: req.user.userId, action: req.method === 'GET' ? 'view' : 'config_change', entityType: 'assistant_private_action',
      requestId: req.id, requestPath: req.routeOptions.url, httpMethod: req.method,
      outcome: reply.statusCode >= 400 ? 'failure' : 'success',
    });
  });
  return app.register(async routes => {
    const confirmedTargets = new WeakMap<FastifyRequest, { method: string; template: string }>();
    // Use registered templates only: prompts, tool arguments and URL values are private.
    routes.addHook('onSend', async (req, reply, payload) => {
      if (!req.user?.userId) return payload;
      const route = req.routeOptions.url;
      const connect = req.method === 'PUT' && route === '/v1/assistant/settings';
      const disconnect = req.method === 'DELETE' && route === '/v1/assistant/settings/:provider';
      const confirm = req.method === 'POST' && route === '/v1/assistant/proposals/:id/confirm';
      if (!connect && !disconnect && !confirm) return payload;

      const target = confirmedTargets.get(req);
      const provider = providerInput.safeParse(connect ? req.body : disconnect ? req.params : undefined);
      await auditService.logSafe(req.user.tenantSlug, {
        userId: req.user.userId,
        action: confirm ? 'approve' : disconnect ? 'delete' : 'config_change',
        entityType: confirm ? 'assistant_action' : 'assistant_provider',
        requestId: req.id,
        httpMethod: target?.method ?? req.method,
        requestPath: target?.template ?? route,
        outcome: reply.statusCode >= 400 ? 'failure' : 'success',
        ...(provider.success ? { metadata: { provider: provider.data.provider } } : {}),
      });
      return payload;
    });
    routes.addHook('onRequest', authenticate);
    routes.addHook('onRequest', async (_req, reply) => { reply.header('Cache-Control', 'no-store'); });
    const operationsQuery = z.object({ term: z.string().max(180).default(''), operation: z.string().max(250).optional(), offset: z.coerce.number().int().min(0).max(50000).default(0), entity: z.string().max(80).optional() });
    routes.get('/operations', { preHandler: validate({ query: operationsQuery }) }, async req => {
      const { term, operation, offset, entity } = req.query as z.infer<typeof operationsQuery>;
      return catalog.discover(term, operation, await sessionAccess(req), offset, entity);
    });
    routes.get('/private-operations', { preHandler: validate({ query: operationsQuery }) }, async req => {
      const { term, operation } = req.query as z.infer<typeof operationsQuery>;
      const access = await sessionAccess(req);
      if (!operation) return catalog.privateOperations(term, access);
      const action = catalog.privateOperation(operation, access);
      if (!action) throw new NotFoundError('Private action');
      return { action };
    });
    routes.get('/coverage', async req => catalog.coverage(await sessionAccess(req)));
    routes.get('/settings', async req => getSettings(req.user));
    routes.put('/settings', { preHandler: validate({ body: settingsInput }) }, async req => {
      const { provider, model, apiKey } = req.body as z.infer<typeof settingsInput>;
      return saveSettings(req.user, provider, model, apiKey);
    });
    routes.delete('/settings/:provider', { preHandler: validate({ params: providerInput }) }, async req =>
      removeSettings(req.user, (req.params as z.infer<typeof providerInput>).provider));
    routes.post('/chat', {
      bodyLimit: 130000,
      preHandler: validate({ body: chatInput, rateLimit: { max: 18, windowMs: 60000, keyGenerator: r => r.user.tenantId + ':' + r.user.userId } }),
    }, async req => {
      const { messages, pathname } = req.body as z.infer<typeof chatInput>;
      const model = startModel(await getCredential(req.user), cleanHistory(messages), pathname);
      return localizeReply(req, await runConversation(app, catalog, req, model, await sessionAccess(req)));
    });
    routes.post('/proposals/:id/confirm', { preHandler: validate({ params: proposalInput }) }, async (req, reply) => {
      const action = await consume(req.user, (req.params as z.infer<typeof proposalInput>).id);
      const target = catalog.describe(action.operation);
      if (target) confirmedTargets.set(req, target);
      const { status, data } = await catalog.execute(app, action, req.headers.authorization!, req.ip);
      if (status >= 300) {
        const detail = data && typeof data === 'object' && 'message' in data && typeof data.message === 'string' ? data.message : 'The workspace rejected the change.';
        return reply.code(status >= 400 ? status : 400).send({ message: detail });
      }
      return localizeReply(req, { message: status === 202 ? 'The workspace accepted this action for processing.' : 'The workspace applied the change.', links: workspaceLink(action.path, req.user.roles, data) });
    });
    routes.post('/proposals/:id/cancel', { preHandler: validate({ params: proposalInput }) }, async req => {
      await consume(req.user, (req.params as z.infer<typeof proposalInput>).id);
      return localizeReply(req, { message: 'Action canceled.' });
    });
  }, { prefix: '/v1/assistant' });
}
