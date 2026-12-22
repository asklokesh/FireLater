import { createServer } from 'node:http';
import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';

vi.unmock('@sendgrid/mail');
const local = vi.hoisted(() => ({ origin: '' }));
// Only this test file maps the synthetic recipients onto the loopback receiver.
vi.mock('../../src/utils/public-webhook.js', () => ({
  requestPublicWebhook: async (target: string, options: RequestInit) => {
    const url = new URL(target);
    if (url.origin !== 'https://receiver.example.test') throw new Error('Unexpected fixture recipient');
    return fetch(local.origin + url.pathname, options);
  },
}));

describe('external delivery to a local recipient simulator', () => {
  const receipts: { path: string; body: string; headers: import('http').IncomingHttpHeaders }[] = [];
  const receiver = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    receipts.push({ path: req.url!, body: Buffer.concat(chunks).toString(), headers: req.headers });
    res.writeHead(req.url === '/reject' ? 503 : req.url === '/v3/mail/send' ? 202 : 200, {
      'x-message-id': randomUUID(),
    });
    res.end(req.url === '/slack' ? 'ok' : '');
  });
  beforeAll(async () => {
    await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
    local.origin = 'http://127.0.0.1:' + (receiver.address() as AddressInfo).port;
    vi.stubEnv('SENDGRID_API_KEY', 'SG.local-simulation');
    vi.stubEnv('EMAIL_FROM', 'sender@example.test');
  });
  afterAll(async () => {
    await new Promise<void>((resolve, reject) => receiver.close((e) => (e ? reject(e) : resolve())));
    vi.unstubAllEnvs();
  });
  it('delivers the SendGrid mail envelope with a synthetic API key and a receiver-generated receipt', async () => {
    const { emailService } = await import('../../src/services/email.js');
    const { default: mail } = await import('@sendgrid/mail');
    mail.client.setDefaultRequest('baseUrl', local.origin);
    try {
      expect(
        await emailService.sendNotificationEmail(
          'operator@example.test',
          'Incident assigned',
          '<p>Assignment</p>',
        ),
      ).toBe(true);
      const mailReceipt = receipts.find((r) => r.path === '/v3/mail/send')!;
      expect(mailReceipt.headers.authorization).toBe('Bearer SG.local-simulation');
      expect(JSON.parse(mailReceipt.body)).toMatchObject({
        from: { email: 'sender@example.test' },
        personalizations: [{ to: [{ email: 'operator@example.test' }] }],
        subject: 'Incident assigned',
      });
    } finally {
      mail.client.setDefaultRequest('baseUrl', 'https://api.sendgrid.com');
    }
  });
  it('delivers a Slack message and Teams adaptive card, and propagates a receiver rejection', async () => {
    const { slackService } = await import('../../src/services/slack/index.js');
    const { teamsService } = await import('../../src/services/teams/index.js');
    const event = {
      type: 'sla_warning' as const,
      data: { issueNumber: 'INC-24', message: 'Delivery probe' },
      tenantSlug: 'delivery-lab',
    };
    const dest = 'https://receiver.example.test';
    expect((await slackService.send({ ...event, webhookUrl: dest + '/slack' })).success).toBe(true);
    expect((await teamsService.send({ ...event, webhookUrl: dest + '/teams' })).success).toBe(true);
    expect(JSON.parse(receipts.find((r) => r.path === '/slack')!.body).blocks.length).toBeGreaterThan(0);
    expect(JSON.parse(receipts.find((r) => r.path === '/teams')!.body).attachments[0].content.type).toBe(
      'AdaptiveCard',
    );
    expect((await slackService.send({ ...event, webhookUrl: dest + '/reject' })).success).toBe(false);
    expect((await teamsService.send({ ...event, webhookUrl: dest + '/reject' })).success).toBe(false);
  });
  it('signs the bytes received by the workspace webhook destination', async () => {
    const { sendWebhook } = await import('../../src/services/webhook-delivery.js');
    const id = randomUUID(),
      secret = randomUUID();
    const result = await sendWebhook(
      { url: 'https://receiver.example.test/hook', secret, timeout: 5 },
      'issue.created',
      id,
      { record: 17 },
    );
    expect(result.status).toBe(200);
    const r = receipts.find((r) => r.path === '/hook')!;
    expect(r.headers['x-webhook-delivery']).toBe(id);
    expect(r.headers['x-webhook-signature']).toBe(
      createHmac('sha256', secret)
        .update(r.headers['x-webhook-timestamp'] + '.' + r.body)
        .digest('hex'),
    );
  });
});
