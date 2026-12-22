import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { BadRequestError, ExternalServiceError } from '../../utils/errors.js';
import { openWorkspace, workspaceLink } from './navigation.js';
import { ActionCatalog, scrub, type Access } from './actions.js';
import { propose } from './proposals.js';
import type { ChatMessage, ModelSession, ToolResult } from './provider.js';

const discovery = z.object({ term: z.string().max(180), operation: z.string().max(250).optional(), offset: z.number().int().min(0).max(50000).optional(), entity: z.string().max(80).optional() });
export const chatInput = z.object({
  messages: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().trim().min(1).max(4000) }).strict()).min(1).max(16)
    .refine(v => v.at(-1)?.role === 'user' && v.reduce((n, m) => n + m.content.length, 0) <= 24000, 'Include up to 24,000 characters and end with a user message.'),
  pathname: z.string().regex(/^\/[a-zA-Z0-9/_-]{0,255}$/).optional(),
}).strict();

export function cleanHistory(messages: ChatMessage[]) {
  return messages.map(m => ({ role: m.role, content: String(scrub(m.content)) }));
}
export async function runConversation(app: FastifyInstance, catalog: ActionCatalog, request: FastifyRequest, next: ModelSession, access: Access) {
  let results: ToolResult[] = [];
  let links: ReturnType<typeof workspaceLink> = [];
  for (let turn = 0; turn < 7; turn++) {
    const response = await next(results);
    if (!response.calls.length) {
      if (!response.text.trim()) throw new ExternalServiceError('AI', 'The model returned an empty response.');
      return { message: String(scrub(response.text)), links };
    }
    if (response.calls.length > 8) throw new BadRequestError('The model requested too many operations. Narrow the request.');
    results = [];
    for (const call of response.calls) {
      let value: unknown;
      try {
        if (call.name === 'find_operations') {
          const input = discovery.parse(call.input);
          value = catalog.discover(input.term, input.operation, access, input.offset, input.entity);
        } else if (call.name === 'open_private_action') {
          const { operation } = z.object({ operation: z.string().max(250) }).strict().parse(call.input);
          const form = catalog.privateOperation(operation, access);
          if (!form) throw new BadRequestError('Choose an available private action.');
          return { message: 'Complete this form privately in your browser.', privateAction: { operation, title: form.title }, links: [] };
        } else if (call.name === 'open_workspace') {
          const { area, params } = z.object({ area: z.string().max(80), params: z.record(z.string(), z.string().max(128)).optional() }).parse(call.input);
          const link = openWorkspace(area, access.roles, params);
          return { message: 'Open this workspace to continue.', links: [link] };
        } else if (call.name === 'workspace_action') {
          const action = catalog.prepare(call.input, access);
          if (action.method !== 'GET') {
            const proposal = await propose(request.user, action);
            return { message: 'Review this change before applying it to the workspace.', proposal, links: workspaceLink(action.path, access.roles) };
          }
          const result = await catalog.execute(app, action, request.headers.authorization!, request.ip);
          value = result;
          links = result.status < 300 ? workspaceLink(action.path, access.roles) : [];
        } else value = { error: 'Unknown tool.' };
      } catch (e) {
        if (e instanceof z.ZodError || e instanceof BadRequestError) value = { error: e.message.slice(0, 1400) };
        else throw e;
      }
      const encoded = JSON.stringify(value);
      results.push({ id: call.id, content: encoded.length <= 16000 ? encoded : encoded.slice(0, 16000) + '\n[partial result; narrow the query or paginate]' });
    }
  }
  return { message: 'I reached the operation limit for this turn. Narrow the request to a single record or workflow.', links };
}
