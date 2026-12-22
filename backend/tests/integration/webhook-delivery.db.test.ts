import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { pool } from '../../src/config/database.js';
import { tenantService } from '../../src/services/tenant.js';
import { webhooksService } from '../../src/services/integrations.js';
import { deliverDueWebhooks } from '../../src/services/webhook-delivery.js';

const url = vi.hoisted(() => {
  const value = process.env.RELEASE_TEST_DATABASE_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
describe.skipIf(!url)('durable webhook deliveries', () => {
  const slug = 'hooks-' + randomUUID().slice(0, 8),
    schema = tenantService.getSchemaName(slug);
  let owner: string;
  beforeAll(async () => {
    await tenantService.create({
      slug,
      name: 'Webhook acceptance',
      adminEmail: 'owner@example.test',
      adminName: 'Owner',
      adminPassword: 'A-test-only-password-123!',
    });
    owner = (await pool.query(`SELECT id FROM ${schema}.users LIMIT 1`)).rows[0].id;
  });
  afterAll(async () => {
    try {
      await tenantService.delete(slug);
    } finally {
      await pool.end();
    }
  });
  it('commits filtered events atomically, signs deliveries and reuses the delivery ID on a retry', async () => {
    const key = randomUUID(),
      header = randomUUID();
    const hook = await webhooksService.create(slug, owner, {
      name: 'Test hook',
      url: 'https://test-outbox.invalid',
      secret: key,
      customHeaders: { 'X-Application': header },
      events: ['issue.created'],
      filters: { priority: ['critical', 'high'] },
      retryCount: 2,
      retryDelay: 1,
    });
    expect(hook.secret).toBe(key);
    const saved = (
      await pool.query(`SELECT secret,custom_headers FROM ${schema}.webhooks WHERE id=$1`, [hook.id])
    ).rows[0];
    expect(JSON.stringify(saved)).not.toContain(key);
    expect(JSON.stringify(saved)).not.toContain(header);
    const insert = `INSERT INTO ${schema}.issues(issue_number,title,priority) VALUES ($1,'Incident',$2)`;
    const tx = await pool.connect();
    try {
      await tx.query('BEGIN');
      await tx.query(insert, ['ROLLBACK', 'critical']);
      await tx.query('ROLLBACK');
    } finally {
      tx.release();
    }
    await pool.query(insert, ['SKIPPED', 'low']);
    await pool.query(insert, ['DISPATCH', 'critical']);
    const first = vi.fn(async () => new Response('', { status: 503 }));
    await Promise.all([deliverDueWebhooks(slug, first), deliverDueWebhooks(slug, first)]);
    expect(first).toHaveBeenCalledTimes(1);
    const result = await pool.query(`SELECT * FROM ${schema}.webhook_deliveries WHERE webhook_id=$1`, [
      hook.id,
    ]);
    expect(result.rows).toHaveLength(1);
    const delivery = result.rows[0];
    expect(delivery).toMatchObject({
      status: 'pending',
      attempt_count: 1,
      payload: { event: 'issue.created', data: { number: 'DISPATCH' } },
    });
    await pool.query(`UPDATE ${schema}.webhook_deliveries SET next_retry_at=now() WHERE id=$1`, [
      delivery.id,
    ]);
    let signed = false;
    await deliverDueWebhooks(slug, async (_url, options) => {
      const headers = options.headers!;
      expect(headers['X-Webhook-Delivery']).toBe(delivery.id);
      expect(headers['X-Application']).toBe(header);
      expect(headers['X-Webhook-Signature']).toBe(
        createHmac('sha256', key)
          .update(headers['X-Webhook-Timestamp'] + '.' + options.body)
          .digest('hex'),
      );
      signed = true;
      return new Response('', { status: 200 });
    });
    expect(signed).toBe(true);
    expect(
      (
        await pool.query(
          `SELECT status,attempt_count,next_retry_at FROM ${schema}.webhook_deliveries WHERE id=$1`,
          [delivery.id],
        )
      ).rows[0],
    ).toEqual({ status: 'success', attempt_count: 2, next_retry_at: null });
    expect(await deliverDueWebhooks(slug, first)).toBe(0);
  });
});
