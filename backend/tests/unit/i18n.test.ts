import { describe, it, expect, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';

const mockQuery = vi.fn();
vi.mock('../../src/config/database.js', () => ({ pool: { query: (...args: unknown[]) => mockQuery(...args) } }));

import {
  SUPPORTED_LANGUAGES, fromAcceptLanguage, languageOf, localizeEmailTemplate, textDirection, translateMessage,
} from '../../src/i18n/index.js';
import errorHandlerPlugin from '../../src/plugins/errorHandler.js';
import i18nPlugin from '../../src/plugins/i18n.js';
import { NotFoundError, UnauthorizedError } from '../../src/lib/errors.js';
import { languagePreferenceSchema } from '../../src/schemas/auth.js';

beforeEach(() => mockQuery.mockReset().mockResolvedValue({ rows: [] }));

describe('language negotiation', () => {
  it('supports ten languages, two of them right to left', () => {
    expect(SUPPORTED_LANGUAGES).toHaveLength(10);
    expect(SUPPORTED_LANGUAGES.filter((language) => textDirection(language) === 'rtl')).toEqual(['ar', 'he']);
  });

  it('reads Accept-Language by priority and ignores unsupported tags', () => {
    expect(fromAcceptLanguage('sv,de-CH;q=0.7,fr;q=0.9')).toBe('fr');
    expect(fromAcceptLanguage('pt-BR')).toBe('pt');
    expect(fromAcceptLanguage('*')).toBeUndefined();
    expect(fromAcceptLanguage('de;q=0')).toBeUndefined();
    expect(languageOf('iw-IL')).toBe('he');
  });

  it('accepts only supported languages as a preference', () => {
    expect(languagePreferenceSchema.safeParse({ language: 'de-CH' }).success).toBe(true);
    for (const language of ['xx', 'DE', 'de_CH', '']) {
      expect(languagePreferenceSchema.safeParse({ language }).success).toBe(false);
    }
  });
});

describe('messages', () => {
  it('translates fixed and parameterised messages and leaves unknown ones', () => {
    expect(translateMessage('de', 'Invalid email or password')).toBe('Ungültige E-Mail-Adresse oder ungültiges Passwort');
    expect(translateMessage('es', "Issue with id '42' not found")).toBe("No se encontró la incidencia con el ID '42'");
    // No entry of its own: the generic pattern applies and the resource name is translated.
    expect(translateMessage('es', "Tenant with id 'x' not found")).toBe("No se encontró organización con el id 'x'");
    expect(translateMessage('fr', 'Something nobody catalogued')).toBe('Something nobody catalogued');
    expect(translateMessage('en', 'Invalid email or password')).toBe('Invalid email or password');
  });

  it('translates built-in email wording and keeps the values to be filled in', () => {
    const template = { subject: 'Issue Assigned - {{issueNumber}}', body: '<h2>Issue Assigned to You</h2>', text: 'x' };
    expect(localizeEmailTemplate('de', template)).toEqual({
      subject: 'Vorfall zugewiesen - {{issueNumber}}', body: '<h2>Ihnen wurde ein Vorfall zugewiesen</h2>', text: 'x',
    });
    expect(localizeEmailTemplate('en', template)).toBe(template);
  });
});

describe('API responses', () => {
  async function server(lang?: string) {
    const app = Fastify();
    await app.register(errorHandlerPlugin);
    await app.register(i18nPlugin);
    app.get('/missing', async () => { throw new NotFoundError('Issue', '42'); });
    // What authentication leaves behind: the token's claims.
    const signIn = async (request: { user?: unknown }) => { request.user = { userId: 'u1', tenantSlug: 'acme', lang }; };
    app.get('/private', { preHandler: [signIn] }, async () => { throw new UnauthorizedError('Invalid email or password'); });
    // Written like most routes here: an async handler that sends without returning the reply.
    app.post('/members', { preHandler: [signIn] }, async (_request, reply) => {
      reply.status(201).send({ message: 'Password changed successfully' });
    });
    app.get('/inline', async (_request, reply) => reply.status(400).send({
      statusCode: 400, error: 'Validation Error', message: 'Request validation failed',
      details: [{ field: 'email', message: 'Invalid email address' }],
    }));
    app.get('/done', async () => ({ message: 'Password changed successfully' }));
    app.get('/record', async () => ({ id: 1, message: 'Password changed successfully' }));
    return app;
  }

  it('answers in the requested language and keeps code and error machine readable', async () => {
    const app = await server();
    const res = await app.inject({ url: '/missing', headers: { 'accept-language': 'fr-FR' } });
    expect(res.headers['content-language']).toBe('fr');
    expect(res.json()).toMatchObject({
      statusCode: 404, error: 'Not Found', code: 'NOT_FOUND',
      message: 'Incident avec l’ID \'42\' introuvable',
      userMessage: 'L’élément demandé est introuvable.',
    });
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('translates inline validation bodies and their details', async () => {
    const res = await (await server()).inject({ url: '/inline', headers: { 'accept-language': 'ja' } });
    expect(res.json()).toMatchObject({
      error: 'Validation Error', message: 'リクエストの検証に失敗しました',
      details: [{ field: 'email', message: 'メールアドレスが無効です' }],
    });
  });

  it("uses the signed-in user's saved language when the request names none, without a query", async () => {
    const res = await (await server('ar')).inject({ url: '/private' });
    expect(res.json().message).toBe('البريد الإلكتروني أو كلمة المرور غير صحيحة');
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('lets the request override the saved language, on async handlers that do not return the reply', async () => {
    const app = await server('es');
    const saved = await app.inject({ method: 'POST', url: '/members' });
    expect(saved.statusCode).toBe(201);
    expect(saved.json()).toEqual({ message: 'Contraseña cambiada correctamente' });
    const asked = await app.inject({ method: 'POST', url: '/members', headers: { 'accept-language': 'it' } });
    expect(asked.headers['content-language']).toBe('it');
  });

  it('stays English without a preference, and never rewrites records', async () => {
    const app = await server();
    expect((await app.inject({ url: '/missing' })).json().message).toBe("Issue with id '42' not found");
    const headers = { 'accept-language': 'es' };
    expect((await app.inject({ url: '/done', headers })).json()).toEqual({ message: 'Contraseña cambiada correctamente' });
    expect((await app.inject({ url: '/record', headers })).json()).toEqual({ id: 1, message: 'Password changed successfully' });
  });
});
