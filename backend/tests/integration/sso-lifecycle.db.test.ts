import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import jwt from '@fastify/jwt';
import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, randomBytes, randomUUID, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { SignedXml } from 'xml-crypto';

vi.unmock('../../src/config/redis.js');
const dbUrl = process.env.SSO_IT_DATABASE_URL, redisUrl = process.env.SSO_IT_REDIS_URL;
if (dbUrl) process.env.DATABASE_URL = dbUrl;
if (redisUrl) process.env.REDIS_URL = redisUrl;

// Real protocol redirects, signed assertions/JWTs, Redis replay protection, tenant provisioning and cookie handoff.
describe.skipIf(!dbUrl || !redisUrl)('SSO sign-in lifecycle with a local identity provider', () => {
  const tenant = 'ssoit' + randomBytes(6).toString('hex');
  const schema = 'tenant_' + tenant;
  let api: FastifyInstance, idp: FastifyInstance, origin: string, issuer: string, owner: string, member: string;
  let priv: string, cert: string, folder: string;
  let db: typeof import('../../src/config/database.js').pool;
  let oidcId: string, samlId: string;
  let active: { nonce:string; challenge:string; email:string; sub:string; verified:boolean; unsigned?:boolean };
  const clientSecret = randomBytes(24).toString('hex');
  const jws = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const auth = (token:string) => ({ authorization: 'Bearer ' + token });
  const frontend = 'http://localhost:3000';
  const web = { origin: frontend };
  const loginHeaders = (response: Response) => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  async function getJson(path: string, method: string, body?: object, token = owner) {
    const response = await fetch(origin + path, {method,headers:{...auth(token),...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
    return { status:response.status, data:await response.json().catch(()=>null) };
  }

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'firelater-idp-'));
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=FireLater integration fixture','-keyout',join(folder,'key'),'-out',join(folder,'cert')],{stdio:'ignore'});
    priv = readFileSync(join(folder,'key'),'utf8');
    cert = readFileSync(join(folder,'cert'),'utf8');
    const jwk = { ...createPublicKey(priv).export({format:'jwk'}), kid:'fixture',alg:'RS256',use:'sig' };
    idp = Fastify();
    idp.get('/.well-known/openid-configuration', () => ({ issuer, authorization_endpoint:issuer+'/authorize', token_endpoint:issuer+'/token',
      jwks_uri:issuer+'/jwks', userinfo_endpoint:issuer+'/userinfo', response_types_supported:['code'], id_token_signing_alg_values_supported:['RS256'], subject_types_supported:['public'], token_endpoint_auth_methods_supported:['client_secret_basic'] }));
    idp.get('/jwks', () => ({keys:[jwk]}));
    idp.get('/userinfo', () => ({sub:active.sub,email:active.email,email_verified:active.verified}));
    idp.addContentTypeParser('application/x-www-form-urlencoded',{parseAs:'string'},(_req,body,done) => done(null,new URLSearchParams(body as string)));
    idp.post('/token',(req,reply) => {
      const fields = req.body as URLSearchParams;
      const credentials=decodeURIComponent(Buffer.from((req.headers.authorization || '').replace(/^Basic /,''),'base64').toString());
      if (credentials !== 'workspace-client:'+clientSecret ||
          createHash('sha256').update(fields.get('code_verifier') || '').digest('base64url') !== active.challenge) return reply.code(400).send({error:'invalid_grant'});
      const now=Math.floor(Date.now()/1000);
      const value=jws({alg:'RS256',kid:'fixture'})+'.'+jws({iss:issuer,sub:active.sub,aud:'workspace-client',iat:now,exp:now+300,nonce:active.nonce,
        email:active.email,email_verified:active.verified,name:'Signed-in operator'});
      return {access_token:randomUUID(),token_type:'Bearer',id_token:value+'.'+(active.unsigned?'':sign('sha256',Buffer.from(value),priv).toString('base64url'))};
    });
    issuer = await idp.listen({host:'127.0.0.1',port:0});
    vi.stubEnv('SSO_TRUSTED_IDP_ORIGINS',issuer);
    vi.stubEnv('APP_BASE_URL',frontend);
    vi.stubEnv('ENCRYPTION_KEY',randomBytes(32).toString('hex'));
    db = (await import('../../src/config/database.js')).pool;
    const { tenantService } = await import('../../src/services/tenant.js');
    const workspace = await tenantService.create({name:'SSO validation',slug:tenant,adminName:'Workspace admin',adminEmail:'admin@'+tenant+'.test',adminPassword:randomBytes(32).toString('hex')});
    const admin = (await db.query(`SELECT id,email FROM ${schema}.users LIMIT 1`)).rows[0];
    api = Fastify();
    await api.register(cookie);
    await api.register(jwt,{secret:randomBytes(48).toString('hex')});
    await api.register((await import('../../src/routes/sso.js')).default,{prefix:'/v1/sso'});
    await api.register((await import('../../src/routes/auth.js')).default,{prefix:'/v1/auth'});
    origin = await api.listen({host:'127.0.0.1',port:0});
    vi.stubEnv('API_URL',origin);
    owner = api.jwt.sign({userId:admin.id,tenantSlug:tenant,tenantId:workspace.id,email:admin.email,roles:['admin']});
    member = api.jwt.sign({userId:randomUUID(),tenantSlug:tenant,tenantId:workspace.id,email:'reader@example.test',roles:['requester']});
  });

  afterAll(async () => {
    await api?.close(); await idp?.close();
    if (db) {
      await (await import('../../src/services/tenant.js')).tenantService.delete(tenant).catch(()=>{});
      await db.end(); await (await import('../../src/config/redis.js')).closeRedis();
    }
    if (folder) rmSync(folder,{recursive:true,force:true});
    vi.unstubAllEnvs();
  });

  it('restricts settings to admins, seals provider credentials, and publishes only enabled names', async () => {
    expect((await getJson('/v1/sso/providers','GET',undefined,member)).status).toBe(403);
    const oidc = await getJson('/v1/sso/providers','POST',{name:'Work ID',providerType:'oidc',autoCreateUsers:true,
      configuration:{issuer,clientID:'workspace-client',clientSecret}});
    expect(oidc.status).toBe(201);
    oidcId=oidc.data.id;
    const saml = await getJson('/v1/sso/providers','POST',{name:'Signed assertion',providerType:'saml',autoCreateUsers:true,
      configuration:{idpIssuer:'urn:test:idp',entryPoint:issuer+'/saml',cert}});
    expect(saml.status).toBe(201);
    samlId=saml.data.id;
    const listed=await getJson('/v1/sso/providers','GET');
    expect(JSON.stringify(listed.data)).not.toContain(clientSecret);
    expect(JSON.stringify(listed.data)).not.toContain('BEGIN CERTIFICATE');
    const stored=await db.query(`SELECT configuration FROM ${schema}.sso_providers WHERE id=$1`,[oidcId]);
    expect(stored.rows[0].configuration.clientSecret.sealed).toMatch(/^[a-f0-9]+:/);
    expect((await getJson('/v1/sso/providers/'+oidcId,'PATCH',{name:'Corporate login'})).status).toBe(200);
    const options=await (await fetch(origin+'/v1/sso/options/'+tenant)).json();
    expect(options.data.map((p:object)=>Object.keys(p).sort())).toEqual([['id','name','providerType'],['id','name','providerType']]);
  });

  async function start(id:string) {
    const res=await fetch(origin+'/v1/sso/login/'+tenant+'/'+id,{redirect:'manual'});
    expect(res.status).toBe(302);
    return {url:new URL(res.headers.get('location')!),cookie:loginHeaders(res)};
  }
  async function exchange(callback:Response) {
    expect(callback.status).toBe(303);
    expect(callback.headers.get('location')).toBe(frontend+'/login/sso/complete');
    const cookieValue=loginHeaders(callback);
    const headers={...web,cookie:cookieValue,'content-type':'application/json'};
    const take=()=>fetch(origin+'/v1/sso/session',{method:'POST',headers,body:'{}'});
    const session=await take(), result=await session.json();
    expect(session.status).toBe(200);
    expect(result.user.roles).toEqual(['requester']);
    expect(result.tenantSlug).toBe(tenant);
    expect(result.refreshToken).toBeUndefined();
    expect(session.headers.getSetCookie().some(c=>c.startsWith('refreshToken=')&&c.includes('HttpOnly'))).toBe(true);
    expect((await take()).status).toBe(401);
    const rotated = await fetch(origin+'/v1/auth/refresh',{method:'POST',headers:{cookie:loginHeaders(session),'content-type':'application/json'},body:JSON.stringify({tenant})});
    expect(rotated.status).toBe(200);
    const stored = await db.query(`SELECT COUNT(*) FROM ${schema}.refresh_tokens WHERE user_id=$1 AND sso_session_id IS NOT NULL`, [result.user.id]);
    expect(Number(stored.rows[0].count)).toBeGreaterThanOrEqual(2);
    const me=await getJson('/v1/auth/me','GET',undefined,result.accessToken);
    expect(me.status).toBe(200);
    return result;
  }

  it('rejects stale provider revisions and preserves newer configuration and hidden credentials', async () => {
    const listed = await getJson('/v1/sso/providers','GET');
    const previous = listed.data.data.find((row: {id:string}) => row.id === oidcId);
    expect(previous.revision).toEqual(expect.any(String));
    const path = '/v1/sso/providers/' + oidcId;
    const updated = await getJson(path,'PATCH',{name:'Work identity',expectedRevision:previous.revision});
    expect(updated.status).toBe(200);
    expect(updated.data.revision).not.toBe(previous.revision);
    const rejected = await getJson(path,'PATCH',{enabled:false,configuration:{clientSecret:'stale-secret'},expectedRevision:previous.revision});
    expect(rejected.status).toBe(409);
    const restored = await getJson(path,'PATCH',{name:previous.name,expectedRevision:updated.data.revision});
    expect(restored.status).toBe(200);
    expect(restored.data.enabled).toBe(true);
    expect(JSON.stringify(restored.data)).not.toContain(clientSecret);
  });

  it('completes OIDC with PKCE, state, nonce, verified claims, signed ID token and a single-use web handoff',async()=>{
    const {url,cookie}=await start(oidcId);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    active={nonce:url.searchParams.get('nonce')!,challenge:url.searchParams.get('code_challenge')!,sub:'oidc-person',email:'oidc@'+tenant+'.test',verified:true};
    const callbackUrl=new URL(url.searchParams.get('redirect_uri')!);
    callbackUrl.searchParams.set('state',url.searchParams.get('state')!); callbackUrl.searchParams.set('code','fixture-authorization');
    const finish=(withCookie:boolean)=>fetch(callbackUrl,{redirect:'manual',headers:withCookie?{cookie}:{}});
    expect((await finish(false)).headers.get('location')).toContain('?error=failed');
    const result=await exchange(await finish(true));
    expect(result.user.email).toBe(active.email);
    expect((await finish(true)).headers.get('location')).toContain('?error=failed');
    const staleNonce=await start(oidcId);
    active={...active,nonce:'mismatched-fixture-nonce',challenge:staleNonce.url.searchParams.get('code_challenge')!};
    callbackUrl.searchParams.set('state',staleNonce.url.searchParams.get('state')!);
    expect((await fetch(callbackUrl,{redirect:'manual',headers:{cookie:staleNonce.cookie}})).headers.get('location')).toContain('?error=failed');
    const unsigned=await start(oidcId);
    active={...active,unsigned:true,nonce:unsigned.url.searchParams.get('nonce')!,challenge:unsigned.url.searchParams.get('code_challenge')!};
    callbackUrl.searchParams.set('state',unsigned.url.searchParams.get('state')!);
    expect((await fetch(callbackUrl,{redirect:'manual',headers:{cookie:unsigned.cookie}})).headers.get('location')).toContain('?error=failed');
    const denied=await start(oidcId);
    active={...active,unsigned:false,verified:false,nonce:denied.url.searchParams.get('nonce')!,challenge:denied.url.searchParams.get('code_challenge')!};
    callbackUrl.searchParams.set('state',denied.url.searchParams.get('state')!);
    expect((await fetch(callbackUrl,{redirect:'manual',headers:{cookie:denied.cookie}})).headers.get('location')).toContain('?error=failed');
  });

  it('generates SAML metadata and a real AuthnRequest, verifies a signed assertion and creates a workspace session',async()=>{
    const {url,cookie}=await start(samlId);
    const request=inflateRawSync(Buffer.from(url.searchParams.get('SAMLRequest')!,'base64')).toString();
    const requestId=request.match(/\bID="([^"]+)"/)![1];
    const metadata=origin+'/v1/sso/metadata/'+tenant+'/'+samlId;
    const callback=origin+'/v1/sso/callback/'+tenant+'/'+samlId;
    expect(await (await fetch(metadata)).text()).toContain(callback);
    const now=new Date().toISOString(), until=new Date(Date.now()+120000).toISOString();
    const ns='urn:oasis:names:tc:SAML:2.0:assertion', responseNs='urn:oasis:names:tc:SAML:2.0:protocol';
    const assertion=`<saml:Assertion xmlns:saml="${ns}" ID="_${randomUUID()}" Version="2.0" IssueInstant="${now}">
      <saml:Issuer>urn:test:idp</saml:Issuer><saml:Subject><saml:NameID>staff-18</saml:NameID>
      <saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData InResponseTo="${requestId}" NotOnOrAfter="${until}" Recipient="${callback}"/></saml:SubjectConfirmation></saml:Subject>
      <saml:Conditions NotBefore="${now}" NotOnOrAfter="${until}"><saml:AudienceRestriction><saml:Audience>${metadata}</saml:Audience></saml:AudienceRestriction></saml:Conditions>
      <saml:AuthnStatement AuthnInstant="${now}" SessionIndex="abc"/>
      <saml:AttributeStatement><saml:Attribute Name="email"><saml:AttributeValue>saml@${tenant}.test</saml:AttributeValue></saml:Attribute></saml:AttributeStatement></saml:Assertion>`;
    const xml=new SignedXml({privateKey:priv,publicCert:cert,signatureAlgorithm:'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',canonicalizationAlgorithm:'http://www.w3.org/2001/10/xml-exc-c14n#'});
    xml.addReference({xpath:"//*[local-name()='Assertion']",transforms:['http://www.w3.org/2000/09/xmldsig#enveloped-signature','http://www.w3.org/2001/10/xml-exc-c14n#'],digestAlgorithm:'http://www.w3.org/2001/04/xmlenc#sha256'});
    xml.computeSignature(assertion,{location:{reference:"//*[local-name()='Issuer']",action:'after'}});
    const response=`<samlp:Response xmlns:samlp="${responseNs}" ID="_${randomUUID()}" Version="2.0" IssueInstant="${now}" Destination="${callback}" InResponseTo="${requestId}">
      <saml:Issuer xmlns:saml="${ns}">urn:test:idp</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>${xml.getSignedXml()}</samlp:Response>`;
    const fields=new URLSearchParams({RelayState:url.searchParams.get('RelayState')!,SAMLResponse:Buffer.from(response).toString('base64')});
    const result=await exchange(await fetch(callback,{method:'POST',headers:{cookie},body:fields,redirect:'manual'}));
    expect(result.user.email).toBe('saml@'+tenant+'.test');
    const disabled=await getJson('/v1/sso/providers/'+samlId,'PATCH',{enabled:false});
    expect(disabled.status).toBe(200);
    expect((await fetch(origin+'/v1/sso/login/'+tenant+'/'+samlId, {redirect:'manual'})).status).toBe(404);
    expect((await getJson('/v1/sso/providers/'+samlId,'DELETE',undefined,member)).status).toBe(403);
    expect((await getJson('/v1/sso/providers/'+samlId,'DELETE')).status).toBe(204);
    const remaining=await db.query(`SELECT id FROM ${schema}.refresh_tokens WHERE user_id=$1`,[result.user.id]);
    expect(remaining.rowCount).toBe(0);
  });

  async function signIn() {
    const { url, cookie } = await start(oidcId);
    active = { nonce: url.searchParams.get('nonce')!, challenge: url.searchParams.get('code_challenge')!,
      sub: 'tracked-person', email: 'tracked@' + tenant + '.test', verified: true };
    const callbackUrl = new URL(url.searchParams.get('redirect_uri')!);
    callbackUrl.searchParams.set('state', url.searchParams.get('state')!);
    callbackUrl.searchParams.set('code', 'fixture-authorization');
    const callback = await fetch(callbackUrl, { redirect: 'manual', headers: { cookie } });
    const response = await fetch(origin + '/v1/sso/session', { method: 'POST', body: '{}',
      headers: { ...web, cookie: loginHeaders(callback), 'content-type': 'application/json', 'user-agent': 'SsoBrowser/1.0' } });
    expect(response.status).toBe(200);
    const body = await response.json();
    const claims = JSON.parse(Buffer.from(body.accessToken.split('.')[1], 'base64url').toString());
    return { userId: body.user.id as string, access: body.accessToken as string, sid: claims.sid as string,
      rtv: claims.rtv as number, cookies: loginHeaders(response) };
  }
  const refreshWith = (cookies: string) => fetch(origin + '/v1/auth/refresh', { method: 'POST',
    headers: { cookie: cookies, 'content-type': 'application/json' }, body: JSON.stringify({ tenant }) });
  const sessionRow = async (id: string) =>
    (await db.query(`SELECT * FROM ${schema}.auth_sessions WHERE id=$1`, [id])).rows[0];
  async function auditRows(action: string, sessionId: string) {
    for (let i = 0; i < 50; i++) {
      const { rows } = await db.query(`SELECT metadata FROM ${schema}.audit_logs WHERE action=$1 AND session_id=$2`, [action, sessionId]);
      if (rows.length) return rows;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return [];
  }

  it('tracks and audits an SSO sign-in as a session that sign-out, revoke-all and provider removal end', async () => {
    const first = await signIn();
    expect(first.rtv).toBe(0);
    expect(await sessionRow(first.sid)).toMatchObject({ user_id: first.userId, user_agent: 'SsoBrowser/1.0', revoked_at: null });
    expect((await auditRows('token_issued', first.sid))[0].metadata).toMatchObject({ method: 'sso' });

    // revoke-all reaches the SSO access token at once
    expect((await getJson('/v1/auth/users/' + first.userId + '/revoke-sessions', 'POST', {})).status).toBe(200);
    expect((await getJson('/v1/auth/me', 'GET', undefined, first.access)).status).toBe(401);
    expect((await refreshWith(first.cookies)).status).toBe(401);

    // SSO sign-out
    const second = await signIn();
    const ssoSession = (await db.query(`SELECT sso_session_id AS id FROM ${schema}.refresh_tokens WHERE session_id=$1`, [second.sid])).rows[0].id;
    expect((await getJson('/v1/sso/logout/' + tenant + '/' + ssoSession, 'GET', undefined, second.access)).status).toBe(200);
    expect(await sessionRow(second.sid)).toMatchObject({ revoked_reason: 'sso_logout' });
    expect((await getJson('/v1/auth/me', 'GET', undefined, second.access)).status).toBe(401);
    expect(await auditRows('token_revoked', second.sid)).toHaveLength(1);

    // removing the identity provider
    const third = await signIn();
    expect((await getJson('/v1/sso/providers/' + oidcId, 'DELETE')).status).toBe(204);
    expect(await sessionRow(third.sid)).toMatchObject({ revoked_reason: 'sso_provider_removed' });
    expect((await getJson('/v1/auth/me', 'GET', undefined, third.access)).status).toBe(401);
    expect(await auditRows('token_revoked', third.sid)).toHaveLength(1);
  });
});
