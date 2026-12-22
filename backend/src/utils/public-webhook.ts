import { BlockList, isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BadRequestError } from './errors.js';

const nonPublic = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['192.88.99.0', 24],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  nonPublic.addSubnet(address, bits, 'ipv4');
for (const [address, bits] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as const) {
  nonPublic.addSubnet(address, bits, 'ipv6');
}

function publiclyRoutable(address: string) {
  const family = isIP(address);
  if (family === 4) return !nonPublic.check(address, 'ipv4');
  return family === 6 && /^[23]/i.test(address) && !nonPublic.check(address, 'ipv6');
}

interface RequestOptions {
  method: 'GET' | 'HEAD' | 'POST' | 'OPTIONS';
  body?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
}
type PostOptions = Omit<RequestOptions, 'method'> & { body: string };

export function postPublicWebhook(target: string, options: PostOptions) {
  return requestPublicWebhook(target, { ...options, method: 'POST' });
}

/** Open a fresh connection to the verified address while preserving the hostname for TLS. */
export async function requestPublicWebhook(target: string, options: RequestOptions): Promise<Response> {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    throw new BadRequestError('Provide a valid webhook URL.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new BadRequestError('Provide an HTTP or HTTPS webhook URL without embedded credentials.');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(hostname)
    ? [{ address: hostname, family: isIP(hostname) }]
    : await lookup(hostname, { all: true });
  if (!addresses.length || !addresses.every((entry) => publiclyRoutable(entry.address))) {
    throw new BadRequestError('The webhook must resolve to a public address.');
  }
  const pinned = addresses[0];
  const headers = Object.fromEntries(
    Object.entries(options.headers ?? {}).filter(
      ([key]) => !/^(?:host|connection|content-length|transfer-encoding|upgrade|proxy-.*)$/i.test(key),
    ),
  );
  return new Promise((resolve, reject) => {
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const request = send(
      url,
      {
        method: options.method,
        agent: false,
        signal: AbortSignal.timeout(options.timeoutMs ?? 15000),
        headers: {
          'content-type': 'application/json',
          ...headers,
          ...(options.body !== undefined ? { 'content-length': Buffer.byteLength(options.body) } : {}),
        },
        lookup: (_host, opts, callback) => {
          if (opts.all) callback(null, [pinned]);
          else callback(null, pinned.address, pinned.family);
        },
      },
      (incoming) => {
        const parts: Buffer[] = [];
        let size = 0;
        incoming.on('error', reject);
        incoming.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 64 * 1024) incoming.destroy(new Error('Webhook response exceeded 64 KiB.'));
          else parts.push(chunk);
        });
        incoming.on('end', () => {
          const status = incoming.statusCode || 502;
          const responseHeaders = new Headers();
          for (const [key, val] of Object.entries(incoming.headers)) {
            if (val !== undefined) responseHeaders.set(key, Array.isArray(val) ? val.join(', ') : val);
          }
          resolve(
            new Response(
              options.method === 'HEAD' || [204, 205, 304].includes(status)
                ? null
                : new Uint8Array(Buffer.concat(parts)),
              { status, headers: responseHeaders },
            ),
          );
        });
      },
    );
    request.on('error', reject);
    request.end(options.body);
  });
}
