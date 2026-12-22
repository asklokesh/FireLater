import { createHash, createHmac, createPublicKey, createVerify, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import type { preParsingAsyncHookHandler } from 'fastify';
import { BadRequestError, UnauthorizedError } from '../utils/errors.js';

export function inboundSecret(name: string, slug: string) {
  if (!/^[a-z0-9-]{1,100}$/.test(slug)) return undefined;
  return process.env[name + '_' + slug.toUpperCase().replace(/-/g, '_')]
    ?? (process.env.EMAIL_WEBHOOK_TENANT === slug ? process.env[name] : undefined);
}

export function matchesSecret(provided: unknown, expected?: string) {
  if (!expected || typeof provided !== 'string') return false;
  const digest = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(digest(provided), digest(expected));
}

function fresh(timestamp: unknown): timestamp is string {
  return typeof timestamp === 'string' && /^\d{10}$/.test(timestamp) && Math.abs(Date.now()/1000 - Number(timestamp)) < 300;
}

export function verifyMailgun(slug: string, timestamp?: string, token?: string, signature?: string) {
  const key = inboundSecret('MAILGUN_SIGNING_KEY', slug);
  if (!key || !fresh(timestamp) || !token || !signature) return false;
  return matchesSecret(signature, createHmac('sha256', key).update(timestamp + token).digest('hex'));
}

// Verify SendGrid's timestamp and exact wire bytes before Fastify decodes JSON or multipart fields.
export const authenticateSendGrid: preParsingAsyncHookHandler = async (req, _reply, stream) => {
  const { tenantSlug } = req.params as { tenantSlug: string };
  const trustedProxySecret = inboundSecret('SENDGRID_WEBHOOK_SECRET', tenantSlug);
  if (matchesSecret(req.headers['x-sendgrid-webhook-secret'], trustedProxySecret)) return stream;
  const publicKey = inboundSecret('SENDGRID_WEBHOOK_PUBLIC_KEY', tenantSlug);
  const timestamp = req.headers['x-twilio-email-event-webhook-timestamp'];
  const signature = req.headers['x-twilio-email-event-webhook-signature'];
  if (!publicKey || !fresh(timestamp) || typeof signature !== 'string') throw new UnauthorizedError('Invalid webhook signature');
  const verifier = createVerify('SHA256').update(timestamp);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const buf = Buffer.from(chunk);
    size += buf.length;
    if (size > 10 * 1024 * 1024) throw new BadRequestError('Inbound email is too large.');
    verifier.update(buf);
    chunks.push(buf);
  }
  const key = publicKey.includes('BEGIN PUBLIC KEY') ? publicKey.replace(/\\n/g, '\n') : createPublicKey({
    key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki',
  });
  if (!verifier.verify(key, signature, 'base64')) throw new UnauthorizedError('Invalid webhook signature');
  let verifiedBody = Buffer.concat(chunks);
  const contentType = req.headers['content-type'] ?? '';
  if (contentType.startsWith('multipart/form-data')) {
    const form = await new Response(verifiedBody, { headers: { 'content-type': contentType } }).formData();
    const fields = Object.fromEntries([...form.entries()].filter(([, value]) => typeof value === 'string'));
    verifiedBody = Buffer.from(JSON.stringify(fields));
    req.headers['content-type'] = 'application/json';
    req.headers['content-length'] = String(verifiedBody.length);
  }
  return Object.assign(Readable.from([verifiedBody]), { receivedEncodedLength: verifiedBody.length });
};
