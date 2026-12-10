/**
 * The two tools the AI assistant has: look up endpoints, and call one.
 *
 * A call is replayed through the application's own routes with the user's token
 * (app.inject), so authentication, permissions, validation, rate limits and the
 * audit trail apply exactly as when the user does the same thing in the UI.
 */
import type { FastifyInstance, FastifyRequest, InjectOptions } from 'fastify';
import { z, type ZodTypeAny } from 'zod';
import type { RouteCatalogEntry } from '../../middleware/validation.js';
import type { ToolCall } from '../../schemas/ai.js';
import type { ToolDefinition } from './providers.js';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
type Method = (typeof METHODS)[number];

/** Routes the assistant may never call, matched against the route pattern. */
const BLOCKED_ROUTES: RegExp[] = [
  /^\/v1\/ai(\/|$)/, // no recursion
  /^\/v1\/auth(?!\/me$)(\/|$)/, // passwords and session tokens
  /^\/v1\/sso(\/|$)/, // browser sign-in flows
  /^\/v1\/ws(\/|$)/,
  /^\/v1\/client-errors(\/|$)/,
  /^\/v1\/email\/webhook(\/|$)/, // inbound provider webhooks
  /^\/v1\/data-security\/unmask$/, // unmasked data must not leave for a third-party model
];

/** POST endpoints that only read, so they need no approval. */
const READ_ONLY_POSTS = new Set(['/v1/search/query']);

const MAX_RESULT_CHARS = 20_000;
const MAX_ENDPOINTS = 40;

export const TOOLS: ToolDefinition[] = [
  {
    name: 'find_endpoints',
    description:
      'Search the FireLater API for endpoints. Returns method, path and the accepted body/query fields. Use keywords such as "issues comments" or "oncall override".',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Keywords: module, resource or action' } },
      required: ['query'],
    },
  },
  {
    name: 'api_request',
    description:
      'Call a FireLater API endpoint as the signed-in user. GET runs immediately; anything that changes data is first shown to the user for approval.',
    parameters: {
      type: 'object',
      properties: {
        method: { type: 'string', enum: [...METHODS] },
        path: { type: 'string', description: 'Path with real ids filled in, e.g. /v1/issues/<uuid>/comments' },
        query: { type: 'object', description: 'Query string parameters' },
        body: { type: 'object', description: 'JSON request body' },
      },
      required: ['method', 'path'],
    },
  },
];

const trimSlash = (url: string) => (url.length > 1 && url.endsWith('/') ? url.slice(0, -1) : url);
const isBlocked = (url: string) => BLOCKED_ROUTES.some((re) => re.test(url));

function apiRoutes(catalog: RouteCatalogEntry[]): RouteCatalogEntry[] {
  const seen = new Map<string, RouteCatalogEntry>();
  for (const route of catalog) {
    const url = trimSlash(route.url);
    if (!url.startsWith('/v1/') || url.includes('*') || !(METHODS as readonly string[]).includes(route.method)) continue;
    seen.set(`${route.method} ${url}`, { ...route, url });
  }
  return [...seen.values()];
}

/** The modules (first path segment after /v1) the assistant can work with. */
export function apiModules(catalog: RouteCatalogEntry[]): string[] {
  return [...new Set(apiRoutes(catalog).filter((r) => !isBlocked(r.url)).map((r) => r.url.split('/')[2]))].sort();
}

export interface ResolvedRequest {
  method: Method;
  /** Normalised, still percent-encoded path to dispatch. */
  path: string;
  query: Record<string, string | string[]>;
  body?: unknown;
}

/** Normalise the model's input. Returns an error message when it is not a plain API path. */
export function parseRequest(input: Record<string, unknown>): ResolvedRequest | string {
  const method = String(input.method ?? '').toUpperCase() as Method;
  if (!METHODS.includes(method)) return `method must be one of ${METHODS.join(', ')}`;

  const raw = typeof input.path === 'string' ? input.path : '';
  let url: URL;
  let decoded: string;
  try {
    url = new URL(raw, 'http://internal');
    decoded = decodeURIComponent(url.pathname);
  } catch {
    return 'path is not a valid URL path';
  }
  if (!raw.startsWith('/v1/') || url.origin !== 'http://internal' || /%2f/i.test(url.pathname) || /[%\\;?#]/.test(decoded)) {
    return 'path must be a plain API path starting with /v1/';
  }

  const query: Record<string, string | string[]> = {};
  for (const key of new Set(url.searchParams.keys())) {
    const values = url.searchParams.getAll(key);
    query[key] = values.length > 1 ? values : values[0];
  }
  if (input.query && typeof input.query === 'object') {
    for (const [key, value] of Object.entries(input.query)) {
      if (value === undefined || value === null) continue;
      query[key] = Array.isArray(value)
        ? value.map(String)
        : typeof value === 'object' ? JSON.stringify(value) : String(value);
    }
  }

  return { method, path: trimSlash(url.pathname), query, body: input.body };
}

/** The route Fastify would pick: static segments win over parameters. */
export function matchRoute(
  catalog: RouteCatalogEntry[],
  method: string,
  path: string
): RouteCatalogEntry | undefined {
  const segments = decodeURIComponent(path).split('/');
  let best: { route: RouteCatalogEntry; rank: string } | undefined;
  for (const route of apiRoutes(catalog)) {
    if (route.method !== method) continue;
    const pattern = route.url.split('/');
    if (pattern.length !== segments.length) continue;
    if (!pattern.every((p, i) => (p.startsWith(':') ? segments[i] !== '' : p === segments[i]))) continue;
    const rank = pattern.map((p) => (p.startsWith(':') ? '0' : '1')).join('');
    if (!best || rank > best.rank) best = { route, rank };
  }
  return best && !isBlocked(best.route.url) ? best.route : undefined;
}

/** True when running the call changes data, so the user has to approve it first. */
export function isWrite(call: ToolCall): boolean {
  if (call.name !== 'api_request') return false;
  const parsed = parseRequest(call.input);
  if (typeof parsed === 'string') return false; // rejected before dispatch
  return parsed.method !== 'GET' && !(parsed.method === 'POST' && READ_ONLY_POSTS.has(parsed.path));
}

/** Compact, model-readable description of a Zod schema. */
export function describeSchema(schema: ZodTypeAny, depth = 0): string {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) return describeSchema(schema.unwrap(), depth);
  if (schema instanceof z.ZodDefault) return describeSchema(schema.removeDefault(), depth);
  if (schema instanceof z.ZodEffects) return describeSchema(schema.innerType(), depth);
  if (schema instanceof z.ZodPipeline) return describeSchema(schema._def.in, depth);
  if (schema instanceof z.ZodString) {
    if (schema.isUUID) return 'uuid';
    if (schema.isDatetime) return 'ISO datetime';
    if (schema.isEmail) return 'email';
    return 'string';
  }
  if (schema instanceof z.ZodNumber) return 'number';
  if (schema instanceof z.ZodBoolean) return 'boolean';
  if (schema instanceof z.ZodEnum) return schema.options.join('|');
  if (schema instanceof z.ZodLiteral) return JSON.stringify(schema.value);
  if (schema instanceof z.ZodUnion) {
    return [...new Set((schema.options as ZodTypeAny[]).map((o) => describeSchema(o, depth)))].join('|');
  }
  if (schema instanceof z.ZodArray) return `[${describeSchema(schema.element, depth)}]`;
  if (schema instanceof z.ZodObject) {
    const entries = Object.entries(schema.shape as Record<string, ZodTypeAny>);
    if (!entries.length || depth > 2) return 'object';
    const fields = entries.map(([key, value]) => `${key}${value.isOptional() ? '?' : ''}: ${describeSchema(value, depth + 1)}`);
    return `{${fields.join(', ')}}`;
  }
  return 'any';
}

function describeRoute(route: RouteCatalogEntry): string {
  const parts = [`${route.method} ${route.url}`];
  for (const location of ['query', 'body'] as const) {
    const schema = route.schemas[location];
    if (!(schema instanceof z.ZodType)) continue;
    const text = describeSchema(schema);
    if (text.startsWith('{')) parts.push(`${location} ${text}`);
  }
  return parts.join('  ');
}

/** Words users say for things the API names differently. */
const ALIASES: Record<string, string> = {
  incident: 'issue',
  incidents: 'issue',
  ticket: 'issue',
  tickets: 'issue',
  'on-call': 'oncall',
  knowledge: 'kb',
  article: 'kb',
  articles: 'kb',
};

export function findEndpoints(catalog: RouteCatalogEntry[], query: string): string {
  const terms = query
    .toLowerCase()
    .replace('on call', 'oncall')
    .split(/[^a-z0-9-]+/)
    .filter((t) => t.length > 1)
    .map((t) => ALIASES[t] ?? t.replace(/s$/, ''));
  const matches = apiRoutes(catalog)
    .filter((r) => !isBlocked(r.url))
    .map((route) => {
      const haystack = `${route.method} ${route.url}`.toLowerCase();
      return { route, score: terms.filter((t) => haystack.includes(t)).length };
    })
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score || a.route.url.length - b.route.url.length);
  if (!matches.length) return `No endpoint matches. Modules: ${apiModules(catalog).join(', ')}`;

  const lines = matches.slice(0, MAX_ENDPOINTS).map((m) => describeRoute(m.route));
  if (matches.length > MAX_ENDPOINTS) lines.push(`(${matches.length - MAX_ENDPOINTS} more; use more specific keywords)`);
  return lines.join('\n');
}

const SECRET_FIELD = /password|secret|token|api[_-]?key|private[_-]?key|credential/i;

/** Remove secrets before an API response is sent to the model provider. */
export function redact(value: unknown, key = ''): unknown {
  const isSecret = SECRET_FIELD.test(key) || (key === 'key' && typeof value === 'string' && value.length > 20);
  if (isSecret && value && (typeof value === 'string' || typeof value === 'object')) return '[redacted]';
  if (Array.isArray(value)) return value.map((item) => redact(item));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v, k)]));
  }
  return value;
}

function formatResponse(status: number, contentType: string, payload: string): string {
  if (!payload) return `HTTP ${status} (no content)`;
  let text = payload;
  if (contentType.includes('json')) {
    try {
      text = JSON.stringify(redact(JSON.parse(payload)));
    } catch {
      // not JSON after all: pass it on as text
    }
  } else if (!contentType.startsWith('text/')) {
    return `HTTP ${status} (${contentType || 'binary'} file, not shown)`;
  }
  if (text.length > MAX_RESULT_CHARS) {
    text = `${text.slice(0, MAX_RESULT_CHARS)}\n[truncated: narrow the request with filters or paging]`;
  }
  return `HTTP ${status}\n${text}`;
}

export interface ToolResult {
  content: string;
  isError: boolean;
  /** Data was changed (a write that succeeded). */
  changed: boolean;
}

const failure = (content: string): ToolResult => ({ content, isError: true, changed: false });

export async function runTool(
  app: FastifyInstance,
  request: FastifyRequest,
  call: ToolCall
): Promise<ToolResult> {
  const catalog = app.routeCatalog();
  if (call.name === 'find_endpoints') {
    return { content: findEndpoints(catalog, String(call.input.query ?? '')), isError: false, changed: false };
  }
  if (call.name !== 'api_request') return failure(`Unknown tool: ${call.name}`);

  const parsed = parseRequest(call.input);
  if (typeof parsed === 'string') return failure(parsed);
  const { method, path, query, body } = parsed;
  if (!matchRoute(catalog, method, path)) {
    return failure(`${method} ${path} is not an endpoint the assistant can call. Use find_endpoints.`);
  }

  const headers: Record<string, string> = {
    authorization: request.headers.authorization ?? '',
    // shows up in the audit trail, so assistant actions can be told apart
    'user-agent': `FireLater-Assistant ${request.headers['user-agent'] ?? ''}`.trim(),
  };
  const tenant = request.headers['x-tenant-slug'];
  if (typeof tenant === 'string') headers['x-tenant-slug'] = tenant;

  const options: InjectOptions = {
    method,
    url: path,
    query,
    headers,
    // rate limits and audit records belong to the real client, not to 127.0.0.1
    remoteAddress: request.ip,
  };
  if (method !== 'GET' && (method !== 'DELETE' || body !== undefined)) {
    options.payload = (body ?? {}) as object;
  }

  const response = await app.inject(options);
  const ok = response.statusCode < 400;
  return {
    content: formatResponse(response.statusCode, String(response.headers['content-type'] ?? ''), response.payload),
    isError: !ok,
    changed: ok && isWrite(call),
  };
}
