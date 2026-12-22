import type { FastifyInstance, HTTPMethods } from 'fastify';
import { z } from 'zod';
import { BULK_ENTITIES, ENTITY_DEFS, getBulkSchema, isBulkOperation, type BulkEntity } from '../bulk.js';
import { statusChangeSchema } from '../../schemas/issues.js';
import { registeredSchemas } from '../../middleware/validation.js';
import { lookupSchemas, type RouteSchemas } from '../../schemas/index.js';
import { registeredAccessRule, type RouteAccessRule } from '../../middleware/auth.js';
import { privateDescriptor, privateDetail } from './private-actions.js';
import { visibleDestinations, workspaceAreas } from './navigation.js';
import { BadRequestError } from '../../utils/errors.js';

const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
type Method = typeof methods[number];
const privatePath = /\/(?:api-keys|ical|unmask|webhook[^/]*|download[^/]*|view-url|upload[^/]*|confirm-upload|export|token|password|credentials|secrets)(?:\/|$)/i;
const secretField = /password|passwd|passphrase|secret|token|credential|authorization|api[_-]?key|private[_-]?key|certificate|signature|session[_-]?id|cookie|hash|webhook|signed[_-]?url|access[_-]?key|auth[_-]?header/i;
const privateInput = /^(?:__proto__|prototype|constructor|headers|script|sql|command|endpoint|payloadUrl|callbackUrl)$/i;
const destinationField = /(?:url|uri|endpoint|webhook|callback|recipients?|destination|hostname|baseUrl|proxy|deliveryMethod|slackChannel|command|script|headers)$/i;
const knownKey = /\b(?:sk-(?:ant-|or-|proj-)?[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._~+/=-]{12,}|AKIA[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/g;
const maps = z.record(z.string(), z.unknown());
const argSchema = z.object({ operation: z.string().max(250), params: maps.optional(), query: maps.optional(), body: maps.optional() }).strict();

export interface Access { roles: string[]; permissions: string[]; deploymentOperator?: boolean }
const admin: Access = { roles: ['admin'], permissions: [] };
interface Entry { method: Method; template: string; rules: RouteAccessRule[]; schemas: RouteSchemas; direct: boolean }

function bulkEntities(template: string, access: Access) {
  if (!template.startsWith('/v1/bulk/:entity/')) return undefined;
  const action = template.split('/').at(-1)!;
  if (!isBulkOperation(action)) return undefined;
  return BULK_ENTITIES.filter(entity => {
    const def = ENTITY_DEFS[entity];
    const permission = action === 'assign' ? def.assignAction : action === 'status' ? 'update' : action;
    return access.roles.includes('admin') || access.permissions.includes(def.permission + ':' + permission);
  });
}

function schemasFor(entry: Entry, access: Access, entity?: BulkEntity): RouteSchemas {
  const operation = entry.template.split('/').at(-1)!;
  const permits = (permission: string) => access.roles.includes('admin') || access.permissions.includes(permission);
  if (entity && isBulkOperation(operation)) {
    return { ...entry.schemas, body: getBulkSchema(entity, operation, permits) };
  }
  if (entry.template === '/v1/issues/:id/status' && !permits('issues:resolve')) {
    return { ...entry.schemas, body: statusChangeSchema.extend({ status: statusChangeSchema.shape.status.exclude(['resolved']) }) };
  }
  return entry.schemas;
}

function canAccess(entry: Entry, access: Access) {
  if (bulkEntities(entry.template, access)?.length === 0) return false;
  return entry.rules.every(rule => rule.kind === 'operator' ? access.deploymentOperator === true : rule.kind === 'role'
    ? rule.any.some(role => access.roles.includes(role))
    : access.roles.includes('admin') || rule.any.some(permission => access.permissions.includes(permission)));
}

function isAllowed(method: string, template: string) {
  const area = template.split('/')[2];
  if (template.startsWith('/v1/compliance-reports/compliance-reports/')) return false;
  if (area === 'auth') return method === 'GET' && ['/v1/auth/me', '/v1/auth/profile'].includes(template);
  if (area === 'jobs') return method === 'GET' && template === '/v1/jobs/queues/:queueName/jobs/:jobId';
  if (area === 'sso' || area === 'directory' || template.endsWith('/import-history')) return false;
  if (!Object.hasOwn(workspaceAreas, area) || !methods.includes(method as Method) || privatePath.test(template)) return false;
  if (method === 'DELETE' && [
    '/v1/workflows/rules/:id', '/v1/reports/schedules/:id', '/v1/audit/alert-rules/:id',
    '/v1/email/configs/:id', '/v1/cloud/accounts/:id', '/v1/integrations/:id',
  ].includes(template)) return true;
  if (area === 'integrations') return method === 'GET' && ['/v1/integrations', '/v1/integrations/types', '/v1/integrations/:id'].includes(template);
  if (area === 'email') return method === 'GET' && /^\/v1\/email\/configs(?:\/:id)?$/.test(template);
  if (area === 'workflows' && method !== 'GET') return false;
  if (area === 'notifications' && /\/(channels|templates)(\/|$)/.test(template)) return method === 'GET';
  if (['reports', 'compliance-reports', 'audit'].includes(area) && /\/(schedules|scheduled-reports|alert-rules)(\/|$)/.test(template)) return method === 'GET' || method === 'DELETE';
  if (area === 'migration' && method !== 'GET') return method === 'POST' && ['/v1/migration/:jobId/execute', '/v1/migration/templates'].includes(template);
  if (area === 'cloud' && template.startsWith('/v1/cloud/accounts')) {
    return method === 'GET' && ['/v1/cloud/accounts', '/v1/cloud/accounts/:id'].includes(template);
  }
  if (area === 'users' && method === 'POST') return false; // account creation requires a password
  if (area === 'attachments' && method === 'POST') return false; // multipart and presigned transfers
  if (area === 'migration' && template.includes('/upload')) return false;
  return true;
}

function handoff(template: string, roles: string[]) {
  const area = template.split('/')[2];
  // Protocol callbacks and infrastructure operations have no equivalent signed-in form.
  if (area === 'auth' || area === 'assistant' || area === 'ws' || area === 'client-errors' || area === 'jobs'
    || area === 'email' && template.includes('/webhook/') || area === 'sso' && !template.includes('/providers')) return undefined;
  const target = template === '/v1/users' ? '/admin/users/new' : template === '/v1/cloud/accounts' ? '/cloud/accounts/new' : workspaceAreas[area];
  return target && (!target.startsWith('/admin/') || roles.includes('admin')) ? target : undefined;
}

// These responses can contain delivery addresses, credentials, workflow arguments or headers.
const metadataRoutes = /^\/v1\/(?:migration(?:\/:jobId)?$|integrations(?:\/:id)?$|email\/configs|notifications\/(?:channels|templates)|reports\/schedules|compliance-reports\/schedules|audit\/alert-rules|workflows\/(?:rules|logs))/;
const metadataKeys = new Set(['id', 'name', 'title', 'description', 'type', 'entity_type', 'event_type', 'channel_type', 'status',
  'is_active', 'enabled', 'is_enabled', 'severity', 'provider', 'last_sync_at', 'sync_enabled', 'template_id',
  'source_system', 'entity_type', 'processed_records', 'successful_records', 'skipped_records', 'failed_records', 'total_records',
  'sourceSystem', 'entityType', 'processedRecords', 'successfulRecords', 'skippedRecords', 'failedRecords', 'totalRecords',
  'report_type', 'timezone', 'cadence', 'next_run_at', 'last_run_at', 'created_at', 'updated_at', 'total', 'page', 'perPage']);
function operationalMetadata(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(operationalMetadata);
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => {
    if (['data', 'schedule', 'schedules', 'rules', 'logs', 'pagination'].includes(key)) return [[key, operationalMetadata(item)]];
    return metadataKeys.has(key) && (item === null || ['string','number','boolean'].includes(typeof item)) ? [[key, item]] : [];
  }));
}

export function scrub(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(knownKey, '[redacted]');
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .filter(([k]) => !['legacyImport','sourceData'].includes(k) && !secretField.test(k) && !privateInput.test(k))
    .map(([k, v]) => [k, scrub(v)]));
  return value;
}

function assertToolInput(value: unknown, depth = 0) {
  if (depth > 12) throw new BadRequestError('The operation input is too deeply nested.');
  if (!value || typeof value !== 'object') {
    if (typeof value === 'string' && scrub(value) !== value) throw new BadRequestError('Enter credentials directly in workspace settings.');
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    if (secretField.test(key) || privateInput.test(key) || destinationField.test(key)) throw new BadRequestError('Use the workspace form for this sensitive field.');
    assertToolInput(item, depth + 1);
  }
}

export interface PreparedAction { operation: string; method: Method; path: string; body?: Record<string, unknown> }

export class ActionCatalog {
  private readonly entries = new Map<string, Entry>();

  observe(app: FastifyInstance) {
    app.addHook('onRoute', route => {
      const guards = [route.onRequest, route.preValidation, route.preHandler].flat().filter(value => typeof value === 'function');
      const rules = guards.flatMap(fn => registeredAccessRule(fn) ?? []);
      const inlineSchemas = Object.assign({}, ...guards.map(registeredSchemas)) as RouteSchemas;
      const template = route.url.replace(/\/$/, '');
      for (const method of [route.method].flat()) {
        if (!template.startsWith('/v1/') || !methods.includes(method as Method)) continue;
        this.entries.set(`${method} ${template}`, { method: method as Method, template, rules, schemas: { ...lookupSchemas(method, template), ...inlineSchemas }, direct: isAllowed(method, template) });
      }
    });
  }

  describe(operation: string) {
    const entry = this.entries.get(operation);
    return entry?.direct ? entry : undefined;
  }

  privateOperation(operation: string, access: Access) {
    const entry = this.entries.get(operation);
    if (!entry || !canAccess(entry, access)) return undefined;
    const action = privateDescriptor(entry.method, entry.template);
    return action ? { ...privateDetail(action, entry.schemas), destination: handoff(entry.template, access.roles) } : undefined;
  }

  privateOperations(term: string, access: Access) {
    const words = term.toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean);
    const operations = [...this.entries.values()].flatMap(entry => {
      if (!canAccess(entry, access)) return [];
      const action = privateDescriptor(entry.method, entry.template);
      if (!action) return [];
      const terms = (action.title + ' ' + action.operation).toLowerCase();
      return words.every(word => terms.includes(word)) ? [action] : [];
    });
    return { operations, totalMatches: operations.length };
  }

  coverage(access: Access) {
    const routes = [...this.entries.entries()].filter(([, entry]) => canAccess(entry, access)).map(([operation, entry]) => {
      const area = entry.template.split('/')[2];
      let mode: 'read' | 'confirm' | 'workspace' | 'private' | 'native-api' | 'protocol' | 'alias' = entry.method === 'GET' ? 'read' : 'confirm';
      let destination: string | undefined;
      if (!entry.direct) {
        destination = handoff(entry.template, access.roles);
        if (entry.template.startsWith('/v1/compliance-reports/compliance-reports/')) mode = 'alias';
        else if (privateDescriptor(entry.method, entry.template)) mode = 'private';
        else if (destination) mode = 'workspace';
        else mode = ['auth','sso','assistant','ws','client-errors'].includes(area) || entry.template.startsWith('/v1/email/webhook/') ? 'protocol' : 'native-api';
      }
      return { operation, area, mode, ...(entry.direct && privateDescriptor(entry.method, entry.template) ? { privateForm: true } : {}), ...(destination ? { destination } : {}) };
    });
    return { routes, destinations: Object.fromEntries(visibleDestinations(access.roles)) };
  }

  discover(term: string, operation?: string, access: Access = admin, offset = 0, entity?: string) {
    if (operation) {
      const entry = this.entries.get(operation);
      if (!entry || !canAccess(entry, access)) return { error: 'Unknown or unavailable operation. Search first.' };
      if (!entry.direct) {
        const action = privateDescriptor(entry.method, entry.template);
        if (action) return { operation, privateAction: { operation, title: action.title }, instruction: 'Use open_private_action to open the blank private form.' };
        return { error: 'This operation needs its native workflow.', destination: handoff(entry.template, access.roles) };
      }
      const entities = bulkEntities(entry.template, access);
      if (entities && (!entity || !entities.includes(entity as BulkEntity))) {
        return { operation, entities, instruction: 'Inspect this operation with one of the allowed entity names to see its exact body schema.' };
      }
      const schemas = schemasFor(entry, access, entities ? entity as BulkEntity : undefined);
      return { operation, schema: Object.fromEntries(Object.entries(schemas ?? {})
        .filter(([key, schema]) => key !== 'alsoQuery' && schema)
        .map(([key, schema]) => [key, z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' })])) };
    }
    const words = term.toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean);
    const ranked = [...this.entries.entries()].filter(([, entry]) => entry.direct && canAccess(entry, access)).map(([name]) => {
      const tokens = name.toLowerCase().split(/[^a-z0-9-]+/);
      const score = words.reduce((n, w) => n + (tokens.includes(w) ? 5 : tokens.some(t => t.startsWith(w)) ? 2 : 0), 0);
      return { name, score };
    }).filter(r => r.score || !words.length).sort((a, b) => b.score - a.score || a.name.length - b.name.length);
    const areas = visibleDestinations(access.roles).map(([key]) => key);
    const nextOffset = offset + 32 < ranked.length ? offset + 32 : null;
    const privateActions = this.privateOperations(term, access).operations.slice(0, 20).map(({ operation, title }) => ({ operation, title }));
    return { areas, privateActions, operations: ranked.slice(offset, offset + 32).map(r => r.name), totalMatches: ranked.length, nextOffset };
  }

  prepare(input: unknown, access: Access = admin): PreparedAction {
    const { operation, params = {}, query = {}, body } = argSchema.parse(input);
    const entry = this.entries.get(operation);
    if (!entry?.direct || !canAccess(entry, access)) throw new BadRequestError('Select an available operation from the action catalog.');
    if (JSON.stringify(input).length > 16000) throw new BadRequestError('Action input is too large.');
    assertToolInput({ params, query, body });
    const used = new Set<string>();
    const pathname = entry.template.replace(/:([\w]+)/g, (_, name: string) => {
      const value = params[name];
      if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,255}$/.test(value)) throw new BadRequestError(`Provide a valid ${name}.`);
      used.add(name);
      return value;
    });
    if (Object.keys(params).length !== used.size) throw new BadRequestError('Unexpected path parameter.');
    const search = new URLSearchParams();
    for (const [key, val] of Object.entries(query)) {
      if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(key) || !['string', 'number', 'boolean'].includes(typeof val)) throw new BadRequestError('Invalid query parameter.');
      search.set(key, String(val));
    }
    if (entry.method === 'GET' && body) throw new BadRequestError('Read actions do not accept a body.');
    // Use the same validation contracts the actual route will enforce after authorization.
    let bulkEntity: BulkEntity | undefined;
    const entities = bulkEntities(entry.template, access);
    if (entities) {
      const name = params.entity as BulkEntity;
      const operationName = entry.template.split('/').at(-1)!;
      if (!entities.includes(name) || !isBulkOperation(operationName)) throw new BadRequestError('Choose an available bulk entity.');
      bulkEntity = name;
    }
    const schemas = schemasFor(entry, access, bulkEntity);
    for (const [key, value] of Object.entries({ body, params, query: Object.fromEntries(search) }) as [ 'body' | 'params' | 'query', unknown ][]) {
      const result = schemas?.[key]?.safeParse(value);
      if (result && !result.success) throw new BadRequestError(result.error.issues.map(i => `${key}.${i.path.join('.')}: ${i.message}`).join(', '));
    }
    const path = search.size ? pathname + '?' + search.toString() : pathname;
    return { operation, method: entry.method, path, ...(body ? { body } : {}) };
  }

  async execute(app: FastifyInstance, action: PreparedAction, authorization: string, remoteAddress: string) {
    const entry = this.entries.get(action.operation);
    if (!entry?.direct || entry.method !== action.method) throw new BadRequestError('This operation is no longer available.');
    const route = app.findRoute({ method: action.method as HTTPMethods, url: action.path.split('?')[0] });
    const matched = route && entry.template.replace(/:([\w]+)/g, (_, name: string) => String((route.params as Record<string, string>)[name] ?? ''));
    // Prevent dynamic arguments from selecting a higher-priority static route.
    if (matched !== action.path.split('?')[0]) throw new BadRequestError('The target does not match this operation.');
    const response = await app.inject({ method: action.method, url: action.path, headers: { authorization }, remoteAddress, payload: action.body });
    const json = String(response.headers['content-type']).includes('application/json');
    let data: unknown = json ? scrub(response.json()) : response.statusCode === 204 ? null : 'Open the workspace to view this file.';
    if (response.statusCode < 300 && ((entry.method === 'GET' && metadataRoutes.test(entry.template)) || entry.template==='/v1/migration/:jobId/execute')) {
      data = operationalMetadata(data);
    }
    if (response.statusCode >= 500) data = { message: 'The workspace operation failed. Check the request in the workspace.' };
    return { status: response.statusCode, data };
  }
}
