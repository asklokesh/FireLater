import Fastify from 'fastify';
import { createHmac, generateKeyPairSync, sign } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import emailRoutes from '../../../src/routes/email.js';
const handle = vi.hoisted(() => vi.fn().mockResolvedValue({ accepted: true }));
vi.mock('../../../src/services/email-inbound.js', () => ({ emailInboundService: { processInboundEmail: handle } }));
const app = Fastify();
beforeAll(async () => { await app.register(emailRoutes, { prefix: '/v1/email' }); await app.ready(); });
afterAll(() => app.close());
afterEach(() => { vi.unstubAllEnvs(); handle.mockClear(); });

describe('inbound email authentication', () => {
  it('requires a tenant-specific shared secret for generic inbound JSON', async () => {
    vi.stubEnv('INBOUND_WEBHOOK_SECRET_ALPHA', 'alpha-key');
    const payload = { from: 'a@example.test', to: 'desk@example.test', subject: 'Help' };
    for (const slug of ['alpha','beta']) {
      const r = await app.inject({ method: 'POST', url: '/v1/email/webhook/inbound/'+slug, payload,
        headers: { 'x-inbound-webhook-secret': slug === 'alpha' ? 'wrong' : 'alpha-key' } });
      expect(r.statusCode).toBe(401);
    }
    const r = await app.inject({ method:'POST', url:'/v1/email/webhook/inbound/alpha', payload, headers:{'x-inbound-webhook-secret':'alpha-key'} });
    expect(r.statusCode).toBe(200); expect(handle).toHaveBeenCalledTimes(1);
  });
  it('requires Mailgun signatures on form-encoded delivery', async () => {
    vi.stubEnv('MAILGUN_SIGNING_KEY_ALPHA','signing-key');
    const timestamp = String(Math.floor(Date.now()/1000));
    const token = 'mailgun-nonce';
    const form = new URLSearchParams({ sender:'sender@example.test', recipient:'desk@example.test', timestamp, token });
    const send = () => app.inject({ method:'POST', url:'/v1/email/webhook/mailgun/alpha', headers:{'content-type':'application/x-www-form-urlencoded'}, payload:form.toString() });
    expect((await send()).statusCode).toBe(401);
    form.set('signature',createHmac('sha256','signing-key').update(timestamp+token).digest('hex'));
    expect((await send()).statusCode).toBe(200);
    expect(handle).toHaveBeenCalledTimes(1);
  });
  it('verifies SendGrid ECDSA signatures against the exact multipart body', async () => {
    const {publicKey, privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
    vi.stubEnv('SENDGRID_WEBHOOK_PUBLIC_KEY_ALPHA',publicKey.export({type:'spki',format:'der'}).toString('base64'));
    const timestamp=String(Math.floor(Date.now()/1000));
    const boundary = 'boundary-test';
    const fields = { from:'sender@example.test', to:'desk@example.test', subject:'hello' };
    const payload = Object.entries(fields).map(([k,v]) => '--'+boundary+'\r\nContent-Disposition: form-data; name="'+k+'"\r\n\r\n'+v+'\r\n').join('')+'--'+boundary+'--\r\n';
    const signature=sign('sha256',Buffer.from(timestamp+payload),privateKey).toString('base64');
    const send = (body: string) => app.inject({method:'POST',url:'/v1/email/webhook/sendgrid/alpha', payload:body, headers:{
      'content-type':'multipart/form-data; boundary='+boundary, 'x-twilio-email-event-webhook-timestamp':timestamp, 'x-twilio-email-event-webhook-signature':signature,
    }});
    expect((await send(payload.replace('hello','changed'))).statusCode).toBe(401);
    const valid=await send(payload);expect(valid.statusCode, valid.body).toBe(200);
    expect(handle).toHaveBeenCalledTimes(1);
  });
});
