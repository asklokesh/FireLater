import { createHmac } from 'node:crypto';
import { pool } from '../config/database.js';
import { tenantService } from './tenant.js';
import { decrypt, encrypt } from '../utils/encryption.js';
import { requestPublicWebhook } from '../utils/public-webhook.js';
import { logger } from '../utils/logger.js';

export const sealWebhookValue = (value: string) => 'fl1.' + encrypt(value);
function unseal(value: string) {
  if (!value.startsWith('fl1.')) return value;
  const ciphertext = value.slice(4);
  const plain = decrypt(ciphertext);
  if (plain === ciphertext) throw new Error('Unable to decrypt webhook settings.');
  return plain;
}
export function sealWebhookHeaders(headers: Record<string, string>) {
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, sealWebhookValue(value)]));
}
interface Destination {
  url: string;
  secret?: string;
  custom_headers?: Record<string, string>;
  timeout: number;
}
export async function sendWebhook(
  hook: Destination,
  event: string,
  id: string,
  payload: unknown,
  send = requestPublicWebhook,
) {
  if (!hook.secret) throw new Error('The webhook is missing its signing secret.');
  const body = JSON.stringify(payload),
    timestamp = String(Date.now());
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(hook.custom_headers ?? {})) {
    if (!/^(x-webhook-|content-|host$|connection$|transfer-encoding$|proxy-)/i.test(name))
      headers[name] = unseal(value);
  }
  const signature = createHmac('sha256', unseal(hook.secret))
    .update(timestamp + '.' + body)
    .digest('hex');
  return send(hook.url, {
    method: 'POST',
    body,
    timeoutMs: Math.min(hook.timeout || 30, 120) * 1000,
    headers: {
      ...headers,
      'Content-Type': 'application/json',
      'X-Webhook-Event': event,
      'X-Webhook-Delivery': id,
      'X-Webhook-Timestamp': timestamp,
      'X-Webhook-Signature': signature,
    },
  });
}

/** Lease rows before network I/O. Recipients can deduplicate retries using X-Webhook-Delivery. */
export async function deliverDueWebhooks(slug: string, send = requestPublicWebhook) {
  const schema = tenantService.getSchemaName(slug);
  const { rows } = await pool.query(`WITH due AS (
    SELECT id FROM ${schema}.webhook_deliveries
    WHERE status IN ('pending','delivering','failed') AND next_retry_at<=now()
    ORDER BY next_retry_at LIMIT 8 FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE ${schema}.webhook_deliveries d SET status='delivering',attempt_count=attempt_count+1,
      next_retry_at=now()+interval '3 minutes' FROM due WHERE d.id=due.id
    RETURNING d.id,d.webhook_id,d.event,d.payload,d.attempt_count
  ) SELECT c.*,w.url,w.secret,w.custom_headers,w.timeout,w.is_active,w.retry_count,w.retry_delay
    FROM claimed c LEFT JOIN ${schema}.webhooks w ON w.id=c.webhook_id`);
  await Promise.all(
    rows.map(async (row) => {
      let code: number | null = null,
        message: string | null = null,
        ok = false;
      if (row.is_active) {
        try {
          const response = await sendWebhook(row, row.event, row.id, row.payload, send);
          code = response.status;
          ok = response.ok;
          if (!ok) message = 'Receiver returned HTTP ' + code;
        } catch {
          message = 'The receiver could not be reached or its settings are invalid.';
        }
      } else {
        message = 'Webhook disabled or removed.';
      }
      const retry =
        !ok &&
        row.is_active &&
        row.attempt_count <= row.retry_count &&
        (code === null || code >= 500 || [408, 429].includes(code));
      await pool.query(
        `WITH finished AS (
      UPDATE ${schema}.webhook_deliveries SET status=$3::varchar,response_status=$4,error_message=$5,
        delivered_at=CASE WHEN $3::varchar='success' THEN now() ELSE NULL END,
        next_retry_at=CASE WHEN $6::boolean THEN now()+($7::integer*interval '1 second') ELSE NULL END
      WHERE id=$1 AND status='delivering' AND attempt_count=$2 RETURNING webhook_id
    ) UPDATE ${schema}.webhooks w SET last_triggered_at=now(),success_count=success_count+$8::integer,
      failure_count=failure_count+$9::integer FROM finished WHERE w.id=finished.webhook_id`,
        [
          row.id,
          row.attempt_count,
          ok ? 'success' : retry ? 'pending' : 'failed',
          code,
          message,
          !!retry,
          row.retry_delay || 1,
          ok ? 1 : 0,
          ok ? 0 : 1,
        ],
      );
    }),
  );
  return rows.length;
}

export async function deliverWorkspaceWebhooks() {
  const tenants = await pool.query("SELECT slug FROM public.tenants WHERE status='active' ORDER BY slug");
  for (let index = 0; index < tenants.rows.length; index += 4) {
    const results = await Promise.allSettled(
      tenants.rows.slice(index, index + 4).map((t) => deliverDueWebhooks(t.slug)),
    );
    results.forEach((result, offset) => {
      if (result.status === 'rejected')
        logger.error({ tenant: tenants.rows[index + offset].slug }, 'Could not process webhook deliveries');
    });
  }
}
