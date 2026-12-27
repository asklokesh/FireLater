import { sayIn, sharedLanguage } from '../../i18n/index.js';
import { userLanguageService } from '../../services/user-language.js';
import { WebClient } from '@slack/web-api';
import { pool } from '../../config/database.js';
import { emailService } from '../../services/email/index.js';
import { reportExportService, type ExportFormat } from '../../services/report-export.js';
import { tenantService } from '../../services/tenant.js';
import { postPublicWebhook } from '../../utils/public-webhook.js';

interface DeliverySettings {
  id: string;
  name: string;
  delivery_method: string;
  recipients: string[];
  output_format: string;
  email_subject?: string | null;
  email_body?: string | null;
  slack_channel?: string | null;
  webhook_url?: string | null;
}
export async function deliverReport(
  tenant: string,
  schedule: DeliverySettings,
  executionId: string,
  rows: Record<string, unknown>[],
) {
  const { name, delivery_method: method } = schedule;
  if (method === 'workspace') return; // The execution snapshot is already committed.
  if (method === 'email') {
    if (!schedule.recipients.length) throw new Error('Add a report recipient.');
    const format = schedule.output_format === 'excel' ? 'xlsx' : (schedule.output_format as ExportFormat);
    // One attachment for everyone, so headings use the language the recipients have in common.
    const language = sharedLanguage(await Promise.all(
      schedule.recipients.map((recipient) => userLanguageService.forEmail(tenant, recipient))));
    const file = await reportExportService.export(
      { title: name, generatedAt: new Date(), data: rows },
      format,
      language,
    );
    const result = await emailService.send({
      to: schedule.recipients,
      type: 'scheduled_report',
      tenantSlug: tenant,
      data: { subject: schedule.email_subject || name, reportName: name, message: schedule.email_body || '' },
      attachments: [
        {
          content: Buffer.from(file.content).toString('base64'),
          type: file.mimeType,
          filename: 'report-' + executionId + file.extension,
          disposition: 'attachment',
        },
      ],
    });
    if (!result.success) throw new Error(result.error || 'Email delivery failed.');
    return;
  }
  if (method === 'webhook' && schedule.webhook_url) {
    const response = await postPublicWebhook(schedule.webhook_url, {
      headers: { 'Idempotency-Key': executionId },
      body: JSON.stringify({ executionId, scheduleId: schedule.id, title: name, rows }),
    });
    if (!response.ok) throw new Error('Report webhook returned HTTP ' + response.status);
    return;
  }
  if (method === 'slack' && schedule.slack_channel) {
    const schema = tenantService.getSchemaName(tenant);
    const config = await pool.query(`SELECT config FROM ${schema}.notification_channels
      WHERE type = 'slack' AND is_active ORDER BY is_default DESC, created_at LIMIT 1`);
    const token = config.rows[0]?.config?.botToken;
    if (!token) throw new Error('Configure a Slack bot for this workspace to deliver scheduled reports.');
    const link = process.env.APP_BASE_URL?.replace(/\/$/, '');
    const language = sharedLanguage(await Promise.all(
      (schedule.recipients ?? []).map((recipient) => userLanguageService.forEmail(tenant, recipient))));
    const text = sayIn(language)`${name} completed with ${rows.length} rows.` + (link ? '\n' + link + '/reports' : '');
    await new WebClient(token, { retryConfig: { retries: 0 }, timeout: 15000 }).chat.postMessage({
      channel: schedule.slack_channel,
      text,
      mrkdwn: false,
    });
    return;
  }
  throw new Error('Complete the report delivery configuration.');
}
