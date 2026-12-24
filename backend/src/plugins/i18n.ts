import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { DEFAULT_LANGUAGE, fromAcceptLanguage, languageOf, translate, translateMessage, type Language } from '../i18n/index.js';
import { userLanguageService } from '../services/user-language.js';
import { ErrorCode } from '../lib/errors.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** The signed-in user's saved language; loaded only when the request asks for none. */
    savedLanguage?: Language | null;
  }
}

/** Runs once the user is known, and only for requests that name no language themselves. */
async function loadSavedLanguage(request: FastifyRequest): Promise<void> {
  if (request.savedLanguage !== undefined || fromAcceptLanguage(request.headers['accept-language'])) return;
  const user = request.user as { userId?: string; tenantSlug?: string } | undefined;
  if (!user?.userId || !user.tenantSlug) return;
  request.savedLanguage = languageOf(await userLanguageService.get(user.tenantSlug, user.userId)) ?? null;
}

/**
 * The language to answer a request in: what the request asks for (the web app sends the user's
 * choice as Accept-Language), else the signed-in user's saved preference, else English.
 */
export function requestLanguage(request: FastifyRequest): Language {
  return fromAcceptLanguage(request.headers['accept-language']) ?? request.savedLanguage ?? DEFAULT_LANGUAGE;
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
  // Before and after each of a route's own hooks, so the user is known as early as possible.
  app.addHook('onRoute', (route) => {
    const own = route.preHandler ? [route.preHandler].flat() : [];
    route.preHandler = [loadSavedLanguage, ...own.flatMap((hook) => [hook, loadSavedLanguage])];
  });
  // Synchronous on purpose: many handlers call reply.send() without returning the reply, and a
  // hook that waits here would let Fastify answer first with an empty body.
  app.addHook('onSend', (request, reply, payload, done) => {
    done(null, localizePayload(request, reply, payload));
  });
}
// Equivalent of fastify-plugin: share the hooks with the parent scope
(i18nPlugin as unknown as Record<symbol, unknown>)[Symbol.for('skip-override')] = true;

export default i18nPlugin;
