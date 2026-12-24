import { activeTranslator } from '@/i18n/active';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/auth';

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export interface Schema {
  type?: string | string[];
  title?: string;
  description?: string;
  format?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  enum?: unknown[];
  const?: unknown;
  oneOf?: Schema[];
  anyOf?: Schema[];
  additionalProperties?: boolean | Schema;
  items?: Schema;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  pattern?: string;
}
export interface PrivateAction {
  operation: string;
  title: string;
  method: Method;
  template: string;
  area: string;
  encoding: 'none' | 'json' | 'multipart';
  responseType: 'json' | 'download' | 'empty';
  destination?: string;
  schemas?: { params?: Schema; query?: Schema; body?: Schema };
  file?: { field: string; required: boolean; maxBytes?: number };
}

const validSegment = /^(?::[A-Za-z][A-Za-z0-9_]*|[A-Za-z0-9_-]+)$/;
const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const infrastructure = new Set(['auth', 'jobs', 'ws', 'client-errors', 'assistant']);
const localExceptions = new Set(['PUT /v1/auth/password', 'POST /v1/jobs/queues/:queueName/jobs/:jobId/retry']);
const specialKey = /^(?:__proto__|constructor|prototype)$/;
export const tenantField = /^(?:tenant|tenantId|tenantSlug|tenant_id|tenant_slug)$/i;
export const sensitive =
  /^key$|password|passwd|passphrase|secret|token|credential|api.?key|private.?key|access.?key|authorization|samlresponse|certificate|^cert$|session|signature|webhook|headers|connection.?string/i;

export function isPrivateAction(a: PrivateAction) {
  if (!a || !methods.includes(a.method) || a.operation !== a.method + ' ' + a.template) return false;
  const bits = a.template.split('/');
  if (
    bits[0] !== '' ||
    bits[1] !== 'v1' ||
    !bits[2] ||
    bits[2] !== a.area ||
    (infrastructure.has(a.area) && !localExceptions.has(a.operation)) ||
    !bits.slice(1).every((s) => validSegment.test(s))
  )
    return false;
  if (a.area === 'sso' && !/^\/v1\/sso\/providers(?:\/:id)?$/.test(a.template)) return false;
  if (/^\/v1\/(?:email\/webhook(?:\/|$)|compliance-reports\/compliance-reports(?:\/|$))/.test(a.template)) return false;
  if (/^\/v1\/attachments\/(?:upload-url|confirm-upload|file\/:id\/(?:view-url|download-url))$/.test(a.template))
    return false;
  return (
    ['none', 'json', 'multipart'].includes(a.encoding) &&
    ['json', 'download', 'empty'].includes(a.responseType) &&
    (a.encoding !== 'multipart' || a.method === 'POST')
  );
}

export function caption(key: string) {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\bid\b/gi, 'ID')
    .replace(/\bapi\b/gi, 'API')
    .replace(/^./, (x) => x.toUpperCase());
}

export function branchSchemas(schema: Schema) {
  return (schema.oneOf ?? schema.anyOf ?? []).filter((s) => s.type !== 'null');
}
export function nullable(schema: Schema) {
  return (
    (Array.isArray(schema.type) && schema.type.includes('null')) ||
    (schema.oneOf ?? schema.anyOf ?? []).some((branch) => branch.type === 'null')
  );
}
export function selectedSchema(schema: Schema, fields: Record<string, string>, key: string): Schema {
  const branches = branchSchemas(schema);
  return branches.length
    ? { ...schema, ...branches[Number(fields['branch:' + key] || 0)], anyOf: undefined, oneOf: undefined }
    : schema;
}
export function schemaKind(s: Schema): string {
  return (
    (Array.isArray(s.type) ? s.type.find((t) => t !== 'null') : s.type) ||
    (s.properties || s.additionalProperties ? 'object' : 'any')
  );
}

function safeObject(value: unknown, tenantSlug: string, topLevelWorkspace: boolean, depth = 0): void {
  if (depth > 24) throw new Error(activeTranslator('assistant.privateActions')('reduceTheNestingInTheJsonValue'));
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    if (specialKey.test(key)) throw new Error(activeTranslator('assistant.privateActions')('unsupportedFieldName'));
    if (topLevelWorkspace && depth === 0 && tenantField.test(key) && item !== tenantSlug)
      throw new Error(activeTranslator('assistant.privateActions')('thisActionIsLimitedToYourCurrent'));
    safeObject(item, tenantSlug, topLevelWorkspace, depth + 1);
  }
}

export function fieldValue(
  schema: Schema,
  fields: Record<string, string>,
  key: string,
  needed: boolean,
  tenantSlug: string,
): unknown {
  const s = selectedSchema(schema, fields, key);
  const name = key.split('.').pop() || key;
  const label = s.title || caption(name);
  if (fields['null:' + key] === 'true' && nullable(schema)) return null;
  if ('const' in s) return s.const;
  if (key.split('.').length === 2 && tenantField.test(name)) {
    if (!needed) return undefined;
    if (/id$/i.test(name)) throw new Error(activeTranslator('assistant.privateActions')('useTheWorkspacePageForActionsRequiring'));
    return tenantSlug;
  }
  const kind = schemaKind(s);
  if (kind === 'object' && s.properties && Object.keys(s.properties).length) {
    const hasInput = Object.entries(fields).some(
      ([k, v]) => (k.startsWith(key + '.') || (k.startsWith('null:' + key + '.') && v === 'true')) && v !== '',
    );
    if (!needed && !hasInput) return undefined;
    const obj: Record<string, unknown> = {};
    for (const [property, child] of Object.entries(s.properties)) {
      if (specialKey.test(property)) continue;
      const value = fieldValue(child, fields, key + '.' + property, !!s.required?.includes(property), tenantSlug);
      if (value !== undefined) obj[property] = value;
    }
    return obj;
  }
  const raw = fields[key] || '';
  if (!raw) {
    if (!needed) return undefined;
    throw new Error(activeTranslator('assistant.privateActions')('enter', { name: label }));
  }
  let value: unknown = raw;
  if (kind === 'object' || kind === 'array') {
    try {
      value = JSON.parse(raw);
    } catch {
      throw new Error(activeTranslator('assistant.privateActions')('enterValidJsonFor', { name: label }));
    }
    if (!value || typeof value !== 'object' || (kind === 'array') !== Array.isArray(value))
      throw new Error(activeTranslator('assistant.privateActions')('enterAJsonFor', { kind, name: label }));
    safeObject(value, tenantSlug, !key.includes('.'));
  } else if (kind === 'any') {
    // Zod permits an arbitrary JSON value here. Plain text remains a string.
    try {
      value = JSON.parse(raw);
    } catch {
      value = raw;
    }
    safeObject(value, tenantSlug, !key.includes('.'));
  } else if (kind === 'integer' || kind === 'number') {
    value = Number(raw);
    if (
      !raw.trim() ||
      !Number.isFinite(value) ||
      (kind === 'integer' && !Number.isInteger(value)) ||
      (s.minimum !== undefined && Number(value) < s.minimum) ||
      (s.maximum !== undefined && Number(value) > s.maximum)
    )
      throw new Error(activeTranslator('assistant.privateActions')('checkTheNumberFor', { name: label }));
  } else if (kind === 'boolean') {
    if (!['true', 'false'].includes(raw)) throw new Error(activeTranslator('assistant.privateActions')('chooseAValueFor', { name: label }));
    value = raw === 'true';
  } else if (
    (s.maxLength !== undefined && raw.length > s.maxLength) ||
    (s.minLength !== undefined && raw.length < s.minLength) ||
    (s.format === 'uuid' && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(raw)) ||
    (s.pattern && !new RegExp(s.pattern).test(raw))
  ) {
    throw new Error(activeTranslator('assistant.privateActions')('checkTheValueFor', { name: label }));
  }
  if (s.enum && !s.enum.some((option) => String(option) === String(value)))
    throw new Error(activeTranslator('assistant.privateActions')('chooseAListedValueFor', { name: label }));
  return value;
}

export function sections(action: PrivateAction) {
  const pathKeys = [...action.template.matchAll(/:(\w+)/g)].map((match) => match[1]);
  const params: Schema = {
    type: 'object',
    properties: Object.fromEntries(
      pathKeys.map((name) => [name, action.schemas?.params?.properties?.[name] ?? { type: 'string' }]),
    ),
    required: pathKeys,
  };
  const body =
    action.encoding === 'json'
      ? (action.schemas?.body ?? { type: 'object', additionalProperties: true })
      : action.schemas?.body;
  const query = action.schemas?.query;
  const hasDeclaredQuery = query?.properties && Object.keys(query.properties).length > 0;
  return { params, query: hasDeclaredQuery ? query : undefined, body: action.encoding === 'none' ? undefined : body };
}

export interface LocalInput {
  url: string;
  query: Record<string, unknown>;
  body?: Record<string, unknown>;
  file?: File;
}

export function preparePrivate(
  action: PrivateAction,
  catalog: PrivateAction[],
  fields: Record<string, string>,
  tenantSlug: string,
  file?: File,
): LocalInput {
  if (!isPrivateAction(action) || !catalog.some((row) => row.operation === action.operation && isPrivateAction(row)))
    throw new Error(activeTranslator('assistant.privateActions')('thisActionIsUnavailable'));
  const schema = sections(action);
  const params = fieldValue(schema.params, fields, 'params', !!schema.params.required?.length, tenantSlug) as
    Record<string, string> | undefined;
  const url = action.template.replace(/:(\w+)/g, (_, key: string) => {
    const value = params?.[key];
    if (!value || !/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,254}$/.test(value) || value.includes('..'))
      throw new Error(activeTranslator('assistant.privateActions')('enterAValid', { name: caption(key) }));
    return encodeURIComponent(value);
  });
  if (catalog.some((row) => row.method === action.method && row.operation !== action.operation && row.template === url))
    throw new Error(activeTranslator('assistant.privateActions')('chooseTheMatchingRegisteredAction'));
  const query = schema.query
    ? (fieldValue(schema.query, fields, 'query', !!schema.query.required?.length, tenantSlug) as Record<
        string,
        unknown
      >) || {}
    : {};
  for (const [key, value] of Object.entries(query)) {
    if (
      !/^[a-z][a-z0-9_-]*$/i.test(key) ||
      !['boolean', 'number', 'string'].includes(typeof value) ||
      sensitive.test(key)
    )
      throw new Error(activeTranslator('assistant.privateActions')('thisQueryFieldIsUnavailableInA'));
  }
  const hasBody = action.encoding !== 'none' && schema.body;
  const body = hasBody
    ? (fieldValue(
        schema.body!,
        fields,
        'body',
        !!schema.body?.required?.length || !!schema.body?.oneOf || !!schema.body?.anyOf || !!fields['body'],
        tenantSlug,
      ) as Record<string, unknown>)
    : undefined;
  if (action.encoding === 'multipart') {
    if (action.file?.field !== 'file' || !file) throw new Error(activeTranslator('assistant.privateActions')('chooseAFile'));
    if (file.size > (action.file.maxBytes ?? (action.area === 'migration' ? 2 : 50) * 1024 * 1024))
      throw new Error(activeTranslator('assistant.privateActions')('thisFileExceedsTheUploadLimit'));
  }
  return { url, query, body, file };
}

export async function runPrivate(
  action: PrivateAction,
  catalog: PrivateAction[],
  fields: Record<string, string>,
  file: File | undefined,
  identity: string,
) {
  const user = useAuthStore.getState().user;
  if (!user || user.tenantSlug + '/' + user.id !== identity) throw new Error(activeTranslator('assistant.privateActions')('yourWorkspaceSessionChanged'));
  const input = preparePrivate(action, catalog, fields, user.tenantSlug, file);
  let data: FormData | Record<string, unknown> | undefined = input.body;
  if (action.encoding === 'multipart') {
    const form = new FormData();
    for (const [key, value] of Object.entries(input.body || {})) form.append(key, String(value));
    form.append('file', input.file!);
    data = form;
  }
  const aborter = new AbortController();
  const unsubscribe = useAuthStore.subscribe((state) => {
    if (!state.user || state.user.tenantSlug + '/' + state.user.id !== identity) aborter.abort();
  });
  try {
    const response = await api.request({
      method: action.method,
      url: input.url,
      params: input.query,
      data,
      signal: aborter.signal,
      allowAbsoluteUrls: false,
      adapter: 'fetch',
      fetchOptions: { redirect: 'error', cache: 'no-store' },
      headers: {
        'X-FireLater-Private-Action': action.operation,
        ...(action.encoding === 'multipart' ? { 'Content-Type': undefined } : {}),
      },
      responseType: action.responseType === 'download' ? 'blob' : 'json',
    });
    const current = useAuthStore.getState().user;
    if (!current || current.tenantSlug + '/' + current.id !== identity)
      throw new Error(activeTranslator('assistant.privateActions')('yourWorkspaceSessionChanged'));
    return response;
  } finally {
    unsubscribe();
  }
}

export function privateCommand(text: string): string | undefined {
  const explicit = text.match(
    /^(?:(?:open|show|list|browse|find|search|use)\s+(?:the\s+)?)?(?:private|secure|native)\s+(?:workspace\s+)?(?:actions?|forms?|operations?)(?:\s+(?:for\s+)?)?(.*)$/i,
  );
  if (explicit) return /[:=]|\b(?:sk-|Bearer\s)/i.test(explicit[1]) ? '' : explicit[1].trim().slice(0, 100);
  if (
    /\b(?:sk-(?:ant-|or-|proj-)?[A-Za-z0-9_-]{12,}|AKIA[A-Z0-9]{16}|Bearer\s+[A-Za-z0-9._~-]{12,})\b/i.test(text) ||
    /-----BEGIN [A-Z ]*(?:PRIVATE KEY|CERTIFICATE)-----/.test(text)
  )
    return '';
  const intents: Array<[RegExp, string]> = [
    [/^(?:please\s+)?(?:generate|create|revoke|rotate|manage)\b.*\bapi key\b/i, 'API key'],
    [/^(?:please\s+)?(?:upload|attach)\b.*\b(file|attachment|document)\b/i, 'attachment'],
    [/^(?:please\s+)?(?:configure|save|add|set|update|rotate)\b.*\b(?:secret|password|credential|api key)s?\b/i, ''],
  ];
  return intents.find(([pattern]) => pattern.test(text))?.[1];
}
