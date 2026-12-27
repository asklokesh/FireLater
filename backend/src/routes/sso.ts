import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { redis } from '../config/redis.js';
import { pool } from '../config/database.js';
import { tenantService } from '../services/tenant.js';
import { ssoService } from '../services/sso/index.js';
import { oidcFinish, oidcStart, samlClient, samlFinish, type Identity } from '../services/sso/protocol.js';
import { apiOrigin, webOrigin, checkedConfiguration, createProviderSchema, presentProvider, updateProviderSchema } from '../services/sso/configuration.js';
import { issueSSOSession } from '../services/sso/session.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { clientContext, getRefreshTokenCookieOptions } from './auth.js';
import { authService } from '../services/auth.js';
import { validate } from '../middleware/validation.js';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError, UnauthorizedError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import type { SSOProvider } from '../services/sso/types.js';
import { samlCallbackBodySchema } from '../schemas/sso.js';

interface RouteIds { tenantSlug: string; providerId: string }
interface Flow { tenant: string; provider: string; browser: string; nonce: string; verifier: string; revision: string }
interface Handoff { tenant: string; provider: string; identity: Identity; revision: string }
const slug = z.string().regex(/^[a-z0-9-]{2,56}$/);
const providerParams = z.object({ tenantSlug: slug, providerId: z.guid() });
const newToken = () => randomBytes(32).toString('base64url');
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const flowCookie = (state: string) => 'fl_sso_' + state.slice(0,16);
const handoffCookie = 'fl_sso_session';
const handoffPath = '/v1/sso/session';
const revision = (provider: SSOProvider) => provider.revision || provider.updatedAt.toISOString();

async function activeTenant(tenantSlug: string) {
  const tenant = await tenantService.findBySlug(tenantSlug);
  if (!tenant || tenant.status !== 'active') throw new NotFoundError('Workspace', tenantSlug);
}
async function activeProvider(tenant: string, id?: string) {
  await activeTenant(tenant);
  const provider = id ? await ssoService.getProviderById(tenant,id) : await ssoService.getDefaultProvider(tenant);
  if (!provider?.enabled) throw new NotFoundError('Identity provider', id || 'default');
  return provider;
}
async function receive(req: FastifyRequest<{ Params: RouteIds }>, reply: FastifyReply, saml: boolean) {
  const { tenantSlug, providerId } = req.params;
  try {
    const body = req.body as { RelayState?: string; SAMLResponse?: string } | undefined;
    const query = new URL(req.url, apiOrigin()).searchParams;
    const state = saml ? body?.RelayState : query.get('state');
    if (!state || !/^[A-Za-z0-9_-]{43}$/.test(state)) throw new UnauthorizedError('Login expired.');
    const browser = req.cookies[flowCookie(state)];
    if (!browser) throw new UnauthorizedError('Login must finish in the original browser.');
    const key = 'sso:flow:' + state;
    const saved = await redis.get(key);
    if (!saved) throw new UnauthorizedError('Login expired.');
    const flow: Flow = JSON.parse(saved);
    if (flow.tenant !== tenantSlug || flow.provider !== providerId ||
        !timingSafeEqual(Buffer.from(flow.browser), Buffer.from(digest(browser)))) throw new UnauthorizedError('Login mismatch.');
    // A second callback with the same state cannot start another session.
    if (await redis.getdel(key) !== saved) throw new UnauthorizedError('Login already completed.');
    const provider = await activeProvider(tenantSlug,providerId);
    if (flow.revision !== revision(provider) || (provider.providerType === 'saml') !== saml) throw new UnauthorizedError('Identity provider changed.');
    const identity = saml ? await samlFinish(tenantSlug,provider,state,body?.SAMLResponse || '')
      : await oidcFinish(tenantSlug,provider,query,state,flow.verifier,flow.nonce);
    const ticket = newToken();
    const handoff: Handoff = { tenant: tenantSlug, provider: providerId, identity, revision: flow.revision };
    await redis.set('sso:handoff:' + digest(ticket), JSON.stringify(handoff), 'EX', 90);
    reply.clearCookie(flowCookie(state), { path: '/v1/sso/callback/' + tenantSlug + '/' + providerId });
    reply.setCookie(handoffCookie, ticket, { path: handoffPath, httpOnly: true, secure: apiOrigin().startsWith('https:'), sameSite: 'lax', maxAge: 90 });
    return reply.redirect(webOrigin() + '/login/sso/complete',303);
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'SSO_CALLBACK_ERROR';
    logger.warn({ tenantSlug, providerId, code }, 'SSO callback could not be verified');
    return reply.redirect(webOrigin() + '/login/sso/complete?error=failed',303);
  }
}

export default async function ssoRoutes(app: FastifyInstance) {
  app.addHook('onSend', async (_request, reply) => {
    reply.header('cache-control','no-store').header('referrer-policy','no-referrer');
  });
  if (!app.hasContentTypeParser('application/x-www-form-urlencoded')) {
    app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 2_100_000 }, (_req, body, done) => {
      const fields = new URLSearchParams(body as string);
      if (fields.getAll('SAMLResponse').length !== 1 || fields.getAll('RelayState').length !== 1) return done(new BadRequestError('Invalid SAML response form.'));
      done(null, { SAMLResponse: fields.get('SAMLResponse'), RelayState: fields.get('RelayState') });
    });
  }

  app.get('/providers', { preHandler: requireRole('admin') }, async req => {
    const tenant = req.user.tenantSlug;
    return { data: (await ssoService.listProviders(tenant)).map(provider => presentProvider(tenant,provider)) };
  });
  app.post('/providers', { preHandler: [requireRole('admin'), validate({ body: createProviderSchema })] }, async (req,reply) => {
    const input = createProviderSchema.parse(req.body);
    const configuration = checkedConfiguration(input.providerType,input.configuration);
    const provider = await ssoService.createProvider(req.user.tenantSlug, { ...input, configuration,
      providerName: 'generic', defaultRole: 'requester', autoCreateUsers: input.autoCreateUsers ?? false, attributeMappings: { email: 'email' } }, req.user.userId);
    return reply.code(201).send(presentProvider(req.user.tenantSlug,provider));
  });
  app.patch<{ Params: {id: string} }>('/providers/:id', { preHandler: [requireRole('admin'),validate({ body: updateProviderSchema })] }, async req => {
    const tenant = req.user.tenantSlug, current = await ssoService.getProviderById(tenant,req.params.id);
    if (!current) throw new NotFoundError('Identity provider',req.params.id);
    const { configuration: fields, expectedRevision, ...changes } = updateProviderSchema.parse(req.body);
    if (expectedRevision !== undefined && expectedRevision !== current.revision) {
      throw new ConflictError('This identity provider changed. Review the latest settings before saving.');
    }
    // Use only recognized fields when editing providers created by a previous version.
    let configuration: SSOProvider['configuration'] | undefined;
    if (fields) {
      const source = current.configuration;
      const previous = 'clientID' in source ? { issuer: source.issuer, clientID: source.clientID, clientSecret: source.clientSecret }
        : { idpIssuer: source.idpIssuer, entryPoint: source.entryPoint, cert: source.cert, emailAttribute: source.emailAttribute || 'email' };
      configuration = checkedConfiguration(current.providerType,{ ...previous, ...fields });
    }
    return presentProvider(tenant,await ssoService.updateProvider(tenant,current.id,{ ...changes, configuration },current.revision));
  });
  app.delete<{ Params: {id:string} }>('/providers/:id',{ preHandler: requireRole('admin') },async (req,reply) => {
    await authService.endSsoSessions(req.user.tenantSlug,{providerId:req.params.id},'sso_provider_removed',clientContext(req));
    await ssoService.deleteProvider(req.user.tenantSlug,req.params.id);
    return reply.code(204).send();
  });

  app.get<{ Params: {tenantSlug:string} }>('/options/:tenantSlug', { preHandler: validate({ params: z.object({tenantSlug:slug}) }) }, async req => {
    const { tenantSlug } = req.params;
    const tenant = await tenantService.findBySlug(tenantSlug);
    if (tenant?.status !== 'active') return {data:[]};
    const schema = tenantService.getSchemaName(tenantSlug);
    return { data: (await pool.query(`SELECT id,name,provider_type AS "providerType" FROM ${schema}.sso_providers WHERE enabled ORDER BY is_default DESC,name`)).rows };
  });
  app.get<{ Params: {tenantSlug:string;providerId?:string} }>('/login/:tenantSlug/:providerId?',
    { preHandler: validate({params:z.object({tenantSlug:slug,providerId:z.guid().optional()})}) }, async (req,reply) => {
    const { tenantSlug, providerId } = req.params;
    const provider = await activeProvider(tenantSlug,providerId);
    const state = newToken(), browser = newToken();
    const flow: Flow = { tenant: tenantSlug, provider: provider.id, browser: digest(browser), verifier: newToken(), nonce: newToken(), revision: revision(provider) };
    const saml = provider.providerType === 'saml';
    let target: string;
    try {
      target = saml ? await samlClient(tenantSlug,provider,state).getAuthorizeUrlAsync(state,undefined,{})
        : await oidcStart(tenantSlug,provider,state,flow.verifier,flow.nonce);
    } catch { return reply.redirect(webOrigin() + '/login/sso/complete?error=failed',303); }
    await redis.set('sso:flow:' + state, JSON.stringify(flow), 'EX', 600);
    reply.setCookie(flowCookie(state), browser, { path: '/v1/sso/callback/' + tenantSlug + '/' + provider.id,
      httpOnly: true, secure: saml || apiOrigin().startsWith('https:'), sameSite: saml ? 'none' : 'lax', maxAge: 600 });
    return reply.redirect(target);
  });
  app.get<{ Params:RouteIds }>('/callback/:tenantSlug/:providerId',{ preHandler: validate({params:providerParams}) },(req,reply) => receive(req,reply,false));
  app.post<{ Params:RouteIds }>('/callback/:tenantSlug/:providerId',{ preHandler: validate({params:providerParams,body:samlCallbackBodySchema}) },(req,reply) => receive(req,reply,true));
  app.post('/session', async (req,reply) => {
    if (req.headers.origin !== webOrigin()) throw new ForbiddenError('Complete sign-in from this workspace.');
    const ticket = req.cookies[handoffCookie];
    if (!ticket || !/^[A-Za-z0-9_-]{43}$/.test(ticket)) throw new UnauthorizedError('Login expired. Sign in again.');
    const saved = await redis.getdel('sso:handoff:' + digest(ticket));
    reply.clearCookie(handoffCookie,{path:handoffPath});
    if (!saved) throw new UnauthorizedError('Login expired. Sign in again.');
    const flow: Handoff = JSON.parse(saved);
    const provider = await activeProvider(flow.tenant,flow.provider);
    if (revision(provider) !== flow.revision) throw new UnauthorizedError('Identity provider changed. Sign in again.');
    const { refreshToken,...session } = await issueSSOSession(flow.tenant,flow.provider,flow.identity,payload => app.jwt.sign(payload),clientContext(req));
    reply.setCookie('refreshToken',refreshToken,getRefreshTokenCookieOptions());
    return session;
  });
  app.get<{ Params:RouteIds }>('/metadata/:tenantSlug/:providerId',{ preHandler: validate({params:providerParams}) }, async (req,reply) => {
    const {tenantSlug,providerId} = req.params;
    const provider = await activeProvider(tenantSlug,providerId);
    if (provider.providerType !== 'saml') throw new NotFoundError('SAML provider',providerId);
    return reply.type('application/xml').send(samlClient(tenantSlug,provider,'metadata').generateServiceProviderMetadata(null));
  });
  app.get<{Params:{tenantSlug:string;sessionId:string}}>('/logout/:tenantSlug/:sessionId',
    {preHandler:[authenticate,validate({params:z.object({tenantSlug:slug,sessionId:z.guid()})})]},async req => {
    if (req.user.tenantSlug !== req.params.tenantSlug) throw new ForbiddenError('Workspace mismatch.');
    const schema = tenantService.getSchemaName(req.user.tenantSlug);
    await authService.endSsoSessions(req.user.tenantSlug,{ssoSessionId:req.params.sessionId,userId:req.user.userId},'sso_logout',clientContext(req));
    const result = await pool.query(`DELETE FROM ${schema}.sso_sessions WHERE id=$1 AND user_id=$2 RETURNING id`,[req.params.sessionId,req.user.userId]);
    if (!result.rowCount) throw new NotFoundError('SSO session',req.params.sessionId);
    return {success:true};
  });
}
