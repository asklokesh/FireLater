import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { DEFAULT_LANGUAGE, fromAcceptLanguage, languageOf, translate, translateMessage, type Language } from '../i18n/index.js';
import { ErrorCode } from '../lib/errors.js';

/**
 * The language to answer a request in: what the request asks for (the web app sends the user's
 * choice as Accept-Language), else the signed-in user's saved preference (carried in the access
 * token, so a change applies when the token is next refreshed), else English.
 */
export function requestLanguage(request: FastifyRequest): Language {
  const user = request.user as { lang?: string } | undefined;
  return fromAcceptLanguage(request.headers['accept-language']) ?? languageOf(user?.lang) ?? DEFAULT_LANGUAGE;
}

/** Success bodies that are only an acknowledgement, never records that merely have a `message`. */
const ACKNOWLEDGEMENT_KEYS = new Set(['message', 'success', 'statusCode']);

function localizeBody(body: Record<string, unknown>, language: Language, isError: boolean): boolean {
  if (!isError) {
    if (typeof body.message !== 'string' || !Object.keys(body).every((key) => ACKNOWLEDGEMENT_KEYS.has(key))) return false;
    body.message = translateMessage(language, body.message);
    return true;
  }
  // `error` and `code` stay as they are: clients compare them.
  if (typeof body.message === 'string') body.message = translateMessage(language, body.message);
  if (typeof body.userMessage === 'string' && typeof body.code === 'string' && body.code in ErrorCode) {
    body.userMessage = translate(language, 'userMessages', body.code);
  }
  if (Array.isArray(body.details)) {
    body.details = body.details.map((detail) =>
      detail && typeof detail === 'object' && typeof (detail as { message?: unknown }).message === 'string'
        ? { ...detail, message: translateMessage(language, (detail as { message: string }).message) }
        : detail
    );
  }
  return true;
}

function localizePayload(request: FastifyRequest, reply: FastifyReply, payload: unknown): unknown {
  if (typeof payload !== 'string') return payload;
  const isError = reply.statusCode >= 400;
  // Cheap reject before parsing successful responses, which can be large.
  if (!isError && (payload.length > 1000 || !payload.includes('"message"'))) return payload;
  if (!String(reply.getHeader('content-type') ?? '').includes('application/json')) return payload;
  try {
    const body = JSON.parse(payload);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return payload;
    const language = requestLanguage(request);
    reply.header('content-language', language);
    reply.header('vary', [reply.getHeader('vary'), 'Accept-Language'].filter(Boolean).join(', '));
    if (language === DEFAULT_LANGUAGE || !localizeBody(body, language, isError)) return payload;
    return JSON.stringify(body);
  } catch {
    return payload;
  }
}

/** Register after the error handler, so inline error bodies already carry `code` and `userMessage`. */
export async function i18nPlugin(app: FastifyInstance): Promise<void> {
  // Synchronous on purpose: many handlers call reply.send() without returning the reply, and a
  // hook that waits here would let Fastify answer first with an empty body.
  app.addHook('onSend', (request, reply, payload, done) => {
    done(null, localizePayload(request, reply, payload));
  });
}
// Equivalent of fastify-plugin: share the hook with the parent scope
(i18nPlugin as unknown as Record<symbol, unknown>)[Symbol.for('skip-override')] = true;

export default i18nPlugin;
