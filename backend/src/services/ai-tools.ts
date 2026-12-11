/**
 * What the AI assistant can do: call this API as the signed-in user.
 *
 * Every call is replayed through the app (app.inject) with the caller's own
 * token, so authentication, permissions, tenant isolation, validation, rate
 * limits and auditing are exactly those of a manual request. This module only
 * decides which routes are offered and which writes need the user's approval.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeAny } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { ApiRoute } from '../plugins/routeCatalog.js';
import type { ToolDefinition } from './ai-providers.js';

const USER_AGENT = 'FireLater-AI-Assistant';
const MAX_RESULT_CHARS = 20_000;

/** Never reachable: the assistant itself, credentials and sessions, sockets, browser error intake. */
const BLOCKED_MODULES = new Set(['ai', 'auth', 'ws', 'client-errors']);

/**
 * Routes that mint a secret or move files: neither a secret nor a link that
 * grants access to a file may pass through a third-party model.
 */
const BLOCKED_ROUTES = new Set([
  'POST /v1/integrations/api-keys',
  'POST /v1/oncall/schedules/:scheduleId/ical/subscribe',
  'POST /v1/attachments/upload-url',
  'POST /v1/attachments/confirm-upload',
  'POST /v1/attachments/:entityType/:entityId',
  'GET /v1/attachments/file/:id/download-url',
  'GET /v1/attachments/file/:id/view-url',
  'GET /v1/attachments/file/:id/download',
]);

/**
 * Day-to-day ITSM work, the only writes that run without asking. Everything
 * else waits for the user: deletes, approval decisions, anything that needs a
 * manage or settings permission, and any route added later until it is listed.
 */
export const EVERYDAY_WRITES: ReadonlySet<string> = new Set([
  'POST /v1/issues',
  'PUT /v1/issues/:id',
  'POST /v1/issues/:id/assign',
  'POST /v1/issues/:id/escalate',
  'POST /v1/issues/:id/resolve',
  'POST /v1/issues/:id/close',
  'POST /v1/issues/:id/reopen',
  'POST /v1/issues/:id/status',
  'POST /v1/issues/:id/comments',
  'POST /v1/issues/:id/worklogs',
  'POST /v1/issues/:id/problem',

  'POST /v1/requests',
  'PUT /v1/requests/:id',
  'POST /v1/requests/:id/assign',
  'POST /v1/requests/:id/start',
  'POST /v1/requests/:id/complete',
  'POST /v1/requests/:id/cancel',
  'POST /v1/requests/:id/comments',

  'POST /v1/changes',
  'PUT /v1/changes/:id',
  'POST /v1/changes/:id/submit',
  'POST /v1/changes/:id/schedule',
  'POST /v1/changes/:id/start',
  'POST /v1/changes/:id/complete',
  'POST /v1/changes/:id/fail',
  'POST /v1/changes/:id/rollback',
  'POST /v1/changes/:id/tasks',
  'PUT /v1/changes/:id/tasks/:taskId',
  'POST /v1/changes/:id/tasks/:taskId/start',
  'POST /v1/changes/:id/tasks/:taskId/complete',
  'POST /v1/changes/:id/comments',
  'PUT /v1/changes/cab-meetings/:id/attendees/:userId',
  'POST /v1/emergency-changes',

  'POST /v1/problems',
  'PUT /v1/problems/:id',
  'PUT /v1/problems/:id/status',
  'POST /v1/problems/:id/assign',
  'POST /v1/problems/:id/comments',
  'POST /v1/problems/:id/worklogs',
  'POST /v1/problems/:id/issues',
  'POST /v1/problems/:id/convert-to-known-error',

  'POST /v1/oncall/schedules/:id/override',
  'POST /v1/oncall/alerts/:id/acknowledge',
  'POST /v1/oncall/alerts/:id/resolve',
  'POST /v1/oncall/shift-swaps',
  'PUT /v1/oncall/shift-swaps/:id',
  'POST /v1/oncall/shift-swaps/:id/cancel',
  'POST /v1/oncall/shift-swaps/:id/accept',

  'POST /v1/kb',
  'PUT /v1/kb/:articleId',

  'POST /v1/notifications/:id/read',
  'POST /v1/notifications/mark-all-read',
  'PUT /v1/notifications/preferences',

  'POST /v1/search/query',
  'POST /v1/search/templates',
  'PATCH /v1/search/templates/:id',
  'POST /v1/search/templates/:id/use',
]);

const SECRET_FIELD = /pass(word|phrase)|secret|token|credential|api[_-]?key|private[_-]?key|authorization|webhook_?url/i;

export interface ApiCall {
  method: string;
  path: string;
  query?: Record<string, unknown>;
  body?: unknown;
}

export interface ResolvedCall extends ApiCall {
  /** Route pattern the path matched. */
  route: string;
}

export interface ApiCallResult {
  status: number;
  ok: boolean;
  data: unknown;
  recordId?: string;
  recordNumber?: string;
  title?: string;
}

const moduleOf = (url: string) => url.split('/')[2] ?? '';

function isOffered(route: ApiRoute): boolean {
  return !BLOCKED_MODULES.has(moduleOf(route.url)) && !BLOCKED_ROUTES.has(`${route.method} ${route.url}`);
}

/**
 * Match a model-supplied method and path to a real, permitted route. The path is
 * untrusted: only plain segments are accepted (no encoding, traversal or query
 * string), so what is checked here is what the router will match.
 */
export function resolveCall(routes: ApiRoute[], call: ApiCall): ResolvedCall | { error: string } {
  const method = String(call.method ?? '').toUpperCase();
  const path = String(call.path ?? '').replace(/(?<=.)\/$/, '');
  const segments = path.split('/').slice(1);
  if (
    !/^\/v1\/[A-Za-z0-9_.\-/]+$/.test(path) ||
    segments.some((s) => s === '' || s === '.' || s === '..')
  ) {
    return { error: 'Invalid path. Use a plain API path such as /v1/issues; put filters in "query".' };
  }

  // The router prefers a static segment over a parameter, leftmost first.
  const precedence = (url: string) => url.split('/').map((s) => (s.startsWith(':') ? '1' : '0')).join('');
  const match = routes
    .filter((r) => {
      if (r.method !== method) return false;
      const pattern = r.url.split('/').slice(1);
      return pattern.length === segments.length && pattern.every((p, i) => p.startsWith(':') || p === segments[i]);
    })
    .sort((a, b) => precedence(a.url).localeCompare(precedence(b.url)))[0];

  if (!match) return { error: `No API endpoint ${method} ${path}. Use find_api_endpoints to look it up.` };
  if (!isOffered(match)) {
    return { error: `${method} ${match.url} is not available to the assistant; the user must do this in the app.` };
  }
  return { ...call, method, path, route: match.url };
}

export function requiresConfirmation(call: ResolvedCall): boolean {
  return call.method !== 'GET' && !EVERYDAY_WRITES.has(`${call.method} ${call.route}`);
}

function redact(value: unknown, extra: RegExp | undefined, depth = 0): unknown {
  if (depth > 12 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, extra, depth + 1));
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, v]) => {
      const secret =
        (typeof v === 'string' && (SECRET_FIELD.test(key) || !!extra?.test(key))) ||
        (/credential/i.test(key) && v !== null && typeof v === 'object');
      return [key, secret ? '[redacted]' : redact(v, extra, depth + 1)];
    })
  );
}

function describeRecord(data: unknown): Pick<ApiCallResult, 'recordId' | 'recordNumber' | 'title'> {
  const body = data as Record<string, unknown> | null;
  const root = (body?.data && !Array.isArray(body.data) ? body.data : body) as Record<string, unknown> | null;
  if (!root || typeof root !== 'object') return {};
  const text = (...keys: string[]) => {
    const key = keys.find((k) => typeof root[k] === 'string' && root[k]);
    return key ? (root[key] as string) : undefined;
  };
  return {
    recordId: text('id'),
    recordNumber: text(
      'issue_number', 'issueNumber', 'request_number', 'requestNumber', 'change_number', 'changeNumber',
      'problem_number', 'problemNumber', 'article_number', 'articleNumber'
    ),
    title: text('title', 'name'),
  };
}

function toQueryString(query: Record<string, unknown> | undefined): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined || value === null) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      params.append(key, typeof item === 'object' ? JSON.stringify(item) : String(item));
    }
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

/** Run a resolved call with the caller's own credentials. */
export async function executeCall(
  app: FastifyInstance,
  request: FastifyRequest,
  call: ResolvedCall
): Promise<ApiCallResult> {
  const hasBody = call.method === 'POST' || call.method === 'PUT' || call.method === 'PATCH';
  const response = await app.inject({
    method: call.method as 'GET',
    url: `${call.path}${toQueryString(call.query)}`,
    headers: {
      authorization: request.headers.authorization ?? '',
      'user-agent': USER_AGENT,
      accept: 'application/json',
      ...(hasBody ? { 'content-type': 'application/json' } : {}),
    },
    // Rate limits and the audit trail see the user's address, not the server's.
    remoteAddress: request.ip,
    ...(hasBody ? { payload: JSON.stringify(call.body ?? {}) } : {}),
  });

  const status = response.statusCode;
  let data: unknown = null;
  if (response.body) {
    if (String(response.headers['content-type'] ?? '').includes('application/json')) {
      data = redact(response.json(), moduleOf(call.route) === 'integrations' ? /^key$/i : undefined);
    } else {
      data = { note: `Non-JSON response (${response.headers['content-type']}), ${response.rawPayload.length} bytes` };
    }
  }
  const ok = status < 300;
  return { status, ok, data, ...(ok && call.method !== 'GET' ? describeRecord(data) : {}) };
}

/** Compact, size-bounded text of a result for the model. */
export function resultForModel(result: unknown): string {
  const text = JSON.stringify(result);
  return text.length > MAX_RESULT_CHARS
    ? `${text.slice(0, MAX_RESULT_CHARS)}... (truncated: narrow the query or ask for fewer records per page)`
    : text;
}

// ============================================
// TOOL DEFINITIONS
// ============================================

interface Shortcut {
  name: string;
  description: string;
  method: string;
  url: string;
}

/** Typed shortcuts for common work. Their parameters come from the route's own schema. */
export const SHORTCUTS: Shortcut[] = [
  { name: 'search', method: 'GET', url: '/v1/search', description: 'Full-text search across issues, requests, changes, problems, articles and more.' },
  { name: 'get_dashboard', method: 'GET', url: '/v1/dashboard', description: 'Current counts and overview for the organisation.' },
  { name: 'list_issues', method: 'GET', url: '/v1/issues', description: 'List issues (incidents).' },
  { name: 'get_issue', method: 'GET', url: '/v1/issues/:id', description: 'Details of one issue (incident).' },
  { name: 'create_issue', method: 'POST', url: '/v1/issues', description: 'Report a new issue (incident).' },
  { name: 'update_issue', method: 'PUT', url: '/v1/issues/:id', description: 'Edit an issue (priority, title, assignment and so on).' },
  { name: 'change_issue_status', method: 'POST', url: '/v1/issues/:id/status', description: 'Move an issue to another status.' },
  { name: 'assign_issue', method: 'POST', url: '/v1/issues/:id/assign', description: 'Assign an issue to a user or group.' },
  { name: 'resolve_issue', method: 'POST', url: '/v1/issues/:id/resolve', description: 'Resolve an issue.' },
  { name: 'add_issue_comment', method: 'POST', url: '/v1/issues/:id/comments', description: 'Add a comment (status update) to an issue.' },
  { name: 'list_requests', method: 'GET', url: '/v1/requests', description: 'List service requests.' },
  { name: 'list_catalog_items', method: 'GET', url: '/v1/catalog/items', description: 'Service catalog items that can be requested.' },
  { name: 'create_request', method: 'POST', url: '/v1/requests', description: 'Raise a service request for a catalog item.' },
  { name: 'list_changes', method: 'GET', url: '/v1/changes', description: 'List change requests.' },
  { name: 'create_change', method: 'POST', url: '/v1/changes', description: 'Create a change request.' },
  { name: 'update_change', method: 'PUT', url: '/v1/changes/:id', description: 'Edit a change request.' },
  { name: 'list_problems', method: 'GET', url: '/v1/problems', description: 'List problems.' },
  { name: 'create_problem', method: 'POST', url: '/v1/problems', description: 'Create a problem record.' },
  { name: 'who_is_on_call', method: 'GET', url: '/v1/oncall/who-is-on-call', description: 'Who is on call right now.' },
  { name: 'list_oncall_schedules', method: 'GET', url: '/v1/oncall/schedules', description: 'List on-call schedules.' },
  { name: 'create_oncall_override', method: 'POST', url: '/v1/oncall/schedules/:id/override', description: 'Put someone on call for a period, overriding the rotation.' },
  { name: 'list_users', method: 'GET', url: '/v1/users', description: 'Find users (to get their ids).' },
  { name: 'list_applications', method: 'GET', url: '/v1/applications', description: 'Find applications (to get their ids).' },
];

type JsonObject = Record<string, unknown>;
type ObjectSchema = { type?: string; properties?: JsonObject; required?: string[] };

function jsonSchemaOf(schema: ZodTypeAny): JsonObject {
  const { $schema: _dialect, ...json } = zodToJsonSchema(schema as never, { $refStrategy: 'none' }) as JsonObject;
  return json;
}

const pathParams = (url: string) => url.split('/').filter((s) => s.startsWith(':')).map((s) => s.slice(1));

function inputSchemaFor(route: ApiRoute): JsonObject {
  const source = route.method === 'GET' ? route.query : route.body;
  const input = (source ? jsonSchemaOf(source) : {}) as ObjectSchema;
  const params = pathParams(route.url);
  return {
    type: 'object',
    properties: {
      ...Object.fromEntries(params.map((p) => [p, { type: 'string', description: `The record ${p} (from a list or search)` }])),
      ...(input.properties ?? {}),
    },
    required: [...params, ...(input.required ?? [])],
  };
}

const FIND_TOOL: ToolDefinition = {
  name: 'find_api_endpoints',
  description:
    'Search every endpoint of the platform API by keyword. Returns methods, paths and parameter schemas to use with api_request.',
  inputSchema: {
    type: 'object',
    properties: { search: { type: 'string', description: 'Keywords, e.g. "shift swap" or "sla policy"' } },
    required: ['search'],
  },
};

const REQUEST_TOOL: ToolDefinition = {
  name: 'api_request',
  description:
    'Call any platform API endpoint as the user. Look the endpoint up with find_api_endpoints first. Replace :params in the path with real ids.',
  inputSchema: {
    type: 'object',
    properties: {
      method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] },
      path: { type: 'string', description: 'Path such as /v1/issues, without a query string' },
      query: { type: 'object', description: 'Query string parameters' },
      body: { type: 'object', description: 'JSON request body' },
    },
    required: ['method', 'path'],
  },
};

export function buildToolDefinitions(routes: ApiRoute[]): ToolDefinition[] {
  const byKey = new Map(routes.map((r) => [`${r.method} ${r.url}`, r]));
  const shortcuts = SHORTCUTS.flatMap((s) => {
    const route = byKey.get(`${s.method} ${s.url}`);
    return route ? [{ name: s.name, description: s.description, inputSchema: inputSchemaFor(route) }] : [];
  });
  return [...shortcuts, FIND_TOOL, REQUEST_TOOL];
}

export function listModules(routes: ApiRoute[]): string[] {
  return [...new Set(routes.filter(isOffered).map((r) => moduleOf(r.url)))].sort();
}

export function findEndpoints(routes: ApiRoute[], search: string): unknown {
  const terms = search.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
    // "issues" must also match "issue"
    .map((t) => (t.length > 3 ? t.replace(/s$/, '') : t));
  const scored = routes
    .filter(isOffered)
    .map((route) => {
      const text = `${route.method} ${route.url}`.toLowerCase();
      return { route, score: terms.filter((t) => text.includes(t)).length };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.route.url.length - b.route.url.length)
    .slice(0, 20);

  if (!scored.length) return { endpoints: [], modules: listModules(routes) };
  return {
    endpoints: scored.map(({ route }) => ({
      method: route.method,
      path: route.url,
      ...(route.query ? { query: (jsonSchemaOf(route.query) as ObjectSchema).properties } : {}),
      ...(route.body ? { body: jsonSchemaOf(route.body) } : {}),
    })),
  };
}

/**
 * Turn a tool call into the API call it stands for. Path parameter values must be
 * single plain segments, so an argument cannot redirect a shortcut elsewhere.
 */
export function toApiCall(name: string, args: JsonObject): ApiCall | { error: string } {
  if (name === REQUEST_TOOL.name) {
    return {
      method: String(args.method),
      path: String(args.path),
      query: args.query && typeof args.query === 'object' ? (args.query as JsonObject) : undefined,
      body: args.body,
    };
  }

  const shortcut = SHORTCUTS.find((s) => s.name === name);
  if (!shortcut) return { error: `Unknown tool ${name}` };

  const rest = { ...args };
  let path = shortcut.url;
  for (const param of pathParams(shortcut.url)) {
    const value = rest[param];
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) {
      return { error: `"${param}" must be the id of an existing record` };
    }
    path = path.replace(`:${param}`, value);
    delete rest[param];
  }
  return shortcut.method === 'GET'
    ? { method: shortcut.method, path, query: rest }
    : { method: shortcut.method, path, body: rest };
}
