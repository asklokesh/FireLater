import { WebClient } from '@slack/web-api';
import Handlebars from 'handlebars';
import { pool } from '../config/database.js';
import { tenantService } from './tenant.js';
import { emailService } from './email.js';
import { DEFAULT_LANGUAGE, languageOf, sayIn, textDirection, translate, type Language } from '../i18n/index.js';
import { slackService } from './slack/index.js';
import { teamsService } from './teams/index.js';
import { requestPublicWebhook } from '../utils/public-webhook.js';
import { logger } from '../utils/logger.js';

// ============================================
// NOTIFICATION DELIVERY SERVICE
// ============================================
// Handles delivery of notifications to external channels:
// - Email (via SendGrid)
// - Slack (via Slack Web API)
// - Webhooks (via HTTP POST)
// - SMS (via Twilio)

interface DeliveryResult {
  success: boolean;
  channelType: string;
  error?: string;
  metadata?: Record<string, unknown>;
}

interface NotificationPayload {
  id: string;
  eventType: string;
  title: string;
  body: string;
  entityType?: string;
  entityId?: string;
  metadata: Record<string, unknown>;
  user: {
    id: string;
    email: string;
    name: string;
    /** Saved interface language; English wording when absent. */
    language?: string | null;
  };
}

export type PageChannel = 'email' | 'slack' | 'teams';

export interface PageMessage {
  title: string;
  /** Plain text; escaped here for each channel. */
  body: string;
  entityId: string;
  /** Language of the people the page is for; English when unset. */
  language?: Language;
}

/** A page must never block escalation, so every send is time limited. */
export const PAGE_SEND_TIMEOUT_MS = 15000;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Slack treats <...> as links and mentions (e.g. <!channel>). */
function escapeSlack(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

class NotificationDeliveryService {
  // ============================================
  // ON-CALL PAGES
  // ============================================
  // Pages go to the channels named on the escalation step, regardless of the
  // recipient's notification preferences. Email addresses one user; Slack and
  // Teams post once to the tenant's channel webhook.

  async deliverPage(
    tenantSlug: string,
    channel: PageChannel,
    message: PageMessage,
    recipientEmail?: string
  ): Promise<DeliveryResult> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        this.sendPage(tenantSlug, channel, message, recipientEmail),
        new Promise<DeliveryResult>((resolve) => {
          timer = setTimeout(
            () => resolve({ success: false, channelType: channel, error: 'Delivery timed out' }),
            PAGE_SEND_TIMEOUT_MS
          );
        }),
      ]);
    } catch (error) {
      logger.error({ err: error, channel, alertId: message.entityId }, 'On-call page delivery failed');
      return {
        success: false,
        channelType: channel,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private async sendPage(
    tenantSlug: string,
    channel: PageChannel,
    message: PageMessage,
    recipientEmail?: string
  ): Promise<DeliveryResult> {
    if (channel === 'email') {
      if (!recipientEmail) {
        return { success: false, channelType: 'email', error: 'Recipient has no email address' };
      }
      const html = `<h2>${escapeHtml(message.title)}</h2><p>${escapeHtml(message.body).replace(/\n/g, '<br>')}</p>`;
      const sent = await emailService.sendNotificationEmail(
        recipientEmail,
        message.title,
        html,
        `${message.title}\n\n${message.body}`
      );
      return sent
        ? { success: true, channelType: 'email' }
        : { success: false, channelType: 'email', error: 'Failed to send email notification' };
    }

    const schema = tenantService.getSchemaName(tenantSlug);
    const channelResult = await pool.query(
      `SELECT config FROM ${schema}.notification_channels
       WHERE type = $1 AND is_active = true
       ORDER BY is_default DESC, created_at
       LIMIT 1`,
      [channel]
    );
    const config = (channelResult.rows[0]?.config || {}) as Record<string, unknown>;
    const webhookUrl = (config.webhookUrl as string) || undefined;
    const service = channel === 'slack' ? slackService : teamsService;

    if (channel === 'slack' && !webhookUrl && config.botToken) {
      return this.deliverSlack(config, {
        id: message.entityId,
        eventType: 'oncall.alert',
        title: message.title.slice(0, 150),
        body: escapeSlack(message.body),
        metadata: {},
        user: { id: '', email: '', name: '', language: message.language },
      });
    }

    // The services report success when nothing is configured, which would hide a lost page.
    if (!webhookUrl && !service.isReady()) {
      return { success: false, channelType: channel, error: `No ${channel} webhook configured` };
    }

    const text = `${message.title}\n${message.body}`;
    const result = await service.send({
      webhookUrl,
      type: 'oncall_alert',
      data: { message: channel === 'slack' ? escapeSlack(text) : text },
      tenantSlug,
      language: message.language,
    });
    return { success: result.success, channelType: channel, error: result.error };
  }

  // Send notification to all configured channels for a user
  async deliver(
    tenantSlug: string,
    notification: NotificationPayload
  ): Promise<DeliveryResult[]> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const results: DeliveryResult[] = [];

    // Get user's enabled channels for this event type
    const channelsResult = await pool.query(
      `SELECT nc.*, np.enabled
       FROM ${schema}.notification_channels nc
       LEFT JOIN ${schema}.notification_preferences np
         ON np.channel_id = nc.id AND np.user_id = $1 AND np.event_type = $2
       WHERE nc.is_active = true
       AND (np.enabled = true OR (np.enabled IS NULL AND nc.is_default = true))`,
      [notification.user.id, notification.eventType]
    );

    // Collect delivery results and channel info for batch status update
    const deliveryData: Array<{ channelId: string; result: DeliveryResult }> = [];

    for (const channel of channelsResult.rows) {
      try {
        const result = await this.deliverToChannel(tenantSlug, channel, notification);
        results.push(result);
        deliveryData.push({ channelId: channel.id, result });
      } catch (error) {
        logger.error({ error, channelId: channel.id, notificationId: notification.id }, 'Delivery failed');
        const failedResult: DeliveryResult = {
          success: false,
          channelType: channel.type,
          error: error instanceof Error ? error.message : 'Unknown error',
        };
        results.push(failedResult);
        deliveryData.push({ channelId: channel.id, result: failedResult });
      }
    }

    // Batch update all delivery statuses in a single query
    if (deliveryData.length > 0) {
      await this.updateDeliveryStatusBatch(schema, notification.id, deliveryData);
    }

    return results;
  }

  async deliverToChannel(
    tenantSlug: string,
    channel: { id: string; type: string; config: Record<string, unknown> },
    notification: NotificationPayload
  ): Promise<DeliveryResult> {
    switch (channel.type) {
      case 'email':
        return this.deliverEmail(tenantSlug, channel.config, notification);
      case 'slack':
        return this.deliverSlack(channel.config, notification);
      case 'teams':
        return this.deliverTeams(channel.config, notification);
      case 'pagerduty':
        return this.deliverPagerDuty(channel.config, notification);
      case 'webhook':
        return this.deliverWebhook(channel.config, notification);
      case 'sms':
        return this.deliverSms(channel.config, notification);
      case 'in_app':
        // In-app notifications are handled by the main notification service
        return { success: true, channelType: 'in_app' };
      default:
        return { success: false, channelType: channel.type, error: `Unsupported channel type: ${channel.type}` };
    }
  }

  // ============================================
  // EMAIL DELIVERY
  // ============================================

  private async deliverEmail(
    tenantSlug: string,
    config: Record<string, unknown>,
    notification: NotificationPayload
  ): Promise<DeliveryResult> {
    const schema = tenantService.getSchemaName(tenantSlug);

    // Get email template for this event type
    const templateResult = await pool.query(
      `SELECT * FROM ${schema}.notification_templates
       WHERE event_type = $1 AND channel_type = 'email' AND is_active = true`,
      [notification.eventType]
    );

    let subject = notification.title;
    let body = escapeHtml(notification.body);

    if (templateResult.rows.length > 0) {
      const template = templateResult.rows[0];
      const templateData = {
        ...notification.metadata,
        title: notification.title,
        body: notification.body,
        userName: notification.user.name,
        eventType: notification.eventType,
        entityType: notification.entityType,
        entityId: notification.entityId,
      };

      if (template.subject) {
        subject = Handlebars.compile(template.subject)(templateData);
      }
      body = Handlebars.compile(template.body_template)(templateData);
    }

    const meetingUrl = notification.eventType === 'cab.invitation' && notification.entityId
      ? new URL('/my-work/cab/' + encodeURIComponent(notification.entityId), process.env.APP_BASE_URL || 'http://localhost:3000').href
      : undefined;
    // The wrapper's own wording follows the recipient's language; titles and templates are as stored.
    const language = languageOf(notification.user.language) ?? DEFAULT_LANGUAGE;
    const sentBy = translate(language, 'email', 'sentByItsm');
    // Send via email service
    const htmlBody = `
<!DOCTYPE html>
<html lang="${language}" dir="${textDirection(language)}">
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; }
    .container { max-width: 600px; margin: 0 auto; padding: 20px; }
    .header { background: #2563eb; color: white; padding: 20px; border-radius: 8px 8px 0 0; }
    .content { background: #f9fafb; padding: 20px; border: 1px solid #e5e7eb; }
    .footer { padding: 15px; text-align: center; font-size: 12px; color: #6b7280; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h2>${escapeHtml(subject)}</h2>
    </div>
    <div class="content">
      ${body}
      ${meetingUrl ? `<p><a href="${escapeHtml(meetingUrl)}">${escapeHtml(translate(language, 'email', 'viewCabInvitation'))}</a></p>` : ''}
    </div>
    <div class="footer">
      <p>${escapeHtml(sentBy)}</p>
    </div>
  </div>
</body>
</html>`;

    // Create plain text version
    const textBody = `${subject}\n\n${notification.body || ''}\n\n${sentBy}`;

    // Send using the generic email method
    const sent = await emailService.sendNotificationEmail(
      notification.user.email,
      subject,
      htmlBody,
      textBody
    );

    if (sent) {
      logger.info({
        to: notification.user.email,
        subject,
        eventType: notification.eventType,
      }, 'Email notification sent');

      return {
        success: true,
        channelType: 'email',
        metadata: { to: notification.user.email, subject },
      };
    } else {
      return {
        success: false,
        channelType: 'email',
        error: 'Failed to send email notification',
      };
    }
  }

  // ============================================
  // SLACK DELIVERY
  // ============================================

  private async deliverSlack(
    config: Record<string, unknown>,
    notification: NotificationPayload
  ): Promise<DeliveryResult> {
    const say = sayIn(languageOf(notification.user.language) ?? DEFAULT_LANGUAGE);
    const token = config.botToken as string;
    const defaultChannel = config.defaultChannel as string;

    if (!token && notification.eventType === 'cab.invitation' && typeof config.webhookUrl === 'string') {
      const result = await requestPublicWebhook(config.webhookUrl, {method:'POST',body:JSON.stringify({
        text:escapeSlack(notification.title)+'\n'+escapeSlack(notification.body),
      })});
      return {success:result.ok,channelType:'slack'};
    }
    if (!token) {
      return { success: false, channelType: 'slack', error: 'Slack bot token not configured' };
    }

    try {
      const slackClient = new WebClient(token);

      // Build Slack blocks
      const blocks = [
        {
          type: 'header',
          text: {
            type: 'plain_text',
            text: notification.title,
            emoji: true,
          },
        },
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: notification.body || say('_No additional details_'),
          },
        },
      ];

      // Add context block with metadata
      if (notification.entityType && notification.entityId) {
        blocks.push({
          type: 'context',
          elements: [
            {
              type: 'mrkdwn',
              text: `${notification.entityType}: ${notification.entityId}`,
            },
          ],
        } as any);
      }

      // Determine channel
      let channel = defaultChannel;
      if (config.channelMap && typeof config.channelMap === 'object') {
        const channelMap = config.channelMap as Record<string, string>;
        if (channelMap[notification.eventType]) {
          channel = channelMap[notification.eventType];
        }
      }

      await slackClient.chat.postMessage({
        channel,
        text: notification.title,
        blocks: blocks as any,
      });

      logger.info({
        channel,
        eventType: notification.eventType,
      }, 'Slack notification sent');

      return {
        success: true,
        channelType: 'slack',
        metadata: { channel },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Slack API error';
      logger.error({ error }, 'Slack delivery failed');
      return { success: false, channelType: 'slack', error: message };
    }
  }

  // ============================================
  // MICROSOFT TEAMS DELIVERY
  // ============================================

  private async deliverTeams(
    config: Record<string, unknown>,
    notification: NotificationPayload
  ): Promise<DeliveryResult> {
    const say = sayIn(languageOf(notification.user.language) ?? DEFAULT_LANGUAGE);
    const webhookUrl = config.webhookUrl as string;

    if (!webhookUrl) {
      return { success: false, channelType: 'teams', error: 'Teams webhook URL not configured' };
    }

    try {
      // Build Teams Adaptive Card
      const card = {
        type: 'message',
        attachments: [{
          contentType: 'application/vnd.microsoft.card.adaptive',
          contentUrl: null,
          content: {
            $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
            type: 'AdaptiveCard',
            version: '1.4',
            msteams: { width: 'Full' },
            body: [
              {
                type: 'TextBlock',
                text: notification.title,
                size: 'Large',
                weight: 'Bolder',
              },
              {
                type: 'TextBlock',
                text: notification.body || '',
                wrap: true,
              },
              {
                type: 'FactSet',
                facts: [
                  { title: say('Event'), value: notification.eventType },
                  { title: say('Entity'), value: `${notification.entityType} ${notification.entityId || ''}`.trim() },
                ],
              },
            ],
            actions: notification.metadata?.url ? [{
              type: 'Action.OpenUrl',
              title: say('View Details'),
              url: notification.metadata.url,
            }] : undefined,
          },
        }],
      };

      const response = await requestPublicWebhook(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(card),
      });

      if (!response.ok) {
        throw new Error(`Teams webhook returned ${response.status}: ${response.statusText}`);
      }

      logger.info({
        eventType: notification.eventType,
      }, 'Teams notification sent');

      return {
        success: true,
        channelType: 'teams',
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Teams API error';
      logger.error({ error }, 'Teams delivery failed');
      return { success: false, channelType: 'teams', error: message };
    }
  }

  // ============================================
  // PAGERDUTY DELIVERY
  // ============================================

  private async deliverPagerDuty(
    config: Record<string, unknown>,
    notification: NotificationPayload
  ): Promise<DeliveryResult> {
    const say = sayIn(languageOf(notification.user.language) ?? DEFAULT_LANGUAGE);
    const integrationKey = config.integrationKey as string;
    const severity = config.defaultSeverity as string || 'info';

    if (!integrationKey) {
      return { success: false, channelType: 'pagerduty', error: 'PagerDuty integration key not configured' };
    }

    try {
      // Determine severity based on event type
      let eventSeverity = severity;
      if (notification.eventType.includes('critical') || notification.eventType.includes('sla.breached')) {
        eventSeverity = 'critical';
      } else if (notification.eventType.includes('error') || notification.eventType.includes('failed')) {
        eventSeverity = 'error';
      } else if (notification.eventType.includes('warning')) {
        eventSeverity = 'warning';
      }

      // Build PagerDuty Events API v2 payload
      const payload = {
        routing_key: integrationKey,
        event_action: 'trigger',
        dedup_key: notification.entityId ? `${notification.entityType}_${notification.entityId}` : undefined,
        payload: {
          summary: notification.title,
          severity: eventSeverity,
          source: 'FireLater ITSM',
          component: notification.entityType || 'notification',
          group: notification.eventType,
          class: notification.metadata?.category || 'notification',
          custom_details: {
            event_type: notification.eventType,
            entity_type: notification.entityType,
            entity_id: notification.entityId,
            body: notification.body,
            user_name: notification.user.name,
            user_email: notification.user.email,
            ...notification.metadata,
          },
        },
        links: notification.metadata?.url ? [{
          href: notification.metadata.url,
          text: say('View in FireLater'),
        }] : undefined,
      };

      const response = await fetch('https://events.pagerduty.com/v2/enqueue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`PagerDuty API returned ${response.status}: ${errorText}`);
      }

      const result = await response.json() as { status: string; message: string; dedup_key?: string };

      logger.info({
        eventType: notification.eventType,
        severity: eventSeverity,
        dedupKey: result.dedup_key,
      }, 'PagerDuty notification sent');

      return {
        success: true,
        channelType: 'pagerduty',
        metadata: { severity: eventSeverity, dedupKey: result.dedup_key },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'PagerDuty API error';
      logger.error({ error }, 'PagerDuty delivery failed');
      return { success: false, channelType: 'pagerduty', error: message };
    }
  }

  // ============================================
  // WEBHOOK DELIVERY
  // ============================================

  private async deliverWebhook(
    config: Record<string, unknown>,
    notification: NotificationPayload
  ): Promise<DeliveryResult> {
    const url = config.url as string;
    const secret = config.secret as string;
    const headers = config.headers as Record<string, string> || {};

    if (!url) {
      return { success: false, channelType: 'webhook', error: 'Webhook URL not configured' };
    }

    try {
      const payload = {
        id: notification.id,
        eventType: notification.eventType,
        title: notification.title,
        body: notification.body,
        entityType: notification.entityType,
        entityId: notification.entityId,
        metadata: notification.metadata,
        user: {
          id: notification.user.id,
          name: notification.user.name,
        },
        timestamp: new Date().toISOString(),
      };

      const requestHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
        'User-Agent': 'FireLater-Webhook/1.0',
        ...headers,
      };

      // Add HMAC signature if secret is configured
      if (secret) {
        const crypto = await import('crypto');
        const signature = crypto
          .createHmac('sha256', secret)
          .update(JSON.stringify(payload))
          .digest('hex');
        requestHeaders['X-Firelater-Signature'] = `sha256=${signature}`;
      }

      const response = await requestPublicWebhook(url, {
        method: 'POST',
        headers: requestHeaders,
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        throw new Error(`Webhook returned ${response.status}: ${response.statusText}`);
      }

      logger.info({
        url,
        status: response.status,
        eventType: notification.eventType,
      }, 'Webhook notification sent');

      return {
        success: true,
        channelType: 'webhook',
        metadata: { url, status: response.status },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Webhook delivery error';
      logger.error({ error, url }, 'Webhook delivery failed');
      return { success: false, channelType: 'webhook', error: message };
    }
  }

  // ============================================
  // SMS DELIVERY (Twilio)
  // ============================================

  private async deliverSms(
    config: Record<string, unknown>,
    notification: NotificationPayload
  ): Promise<DeliveryResult> {
    const phoneNumber = config.phoneNumber as string;
    const accountSid = config.twilioAccountSid as string || process.env.TWILIO_ACCOUNT_SID;
    const authToken = config.twilioAuthToken as string || process.env.TWILIO_AUTH_TOKEN;
    const fromNumber = config.twilioFromNumber as string || process.env.TWILIO_FROM_NUMBER;

    if (!phoneNumber) {
      return { success: false, channelType: 'sms', error: 'Phone number not configured' };
    }

    if (!accountSid || !authToken || !fromNumber) {
      // Log warning when Twilio is not configured
      logger.warn({
        phoneNumber,
        eventType: notification.eventType,
      }, 'SMS notification not sent - Twilio not configured');
      return {
        success: false,
        channelType: 'sms',
        error: 'Twilio not configured. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM_NUMBER environment variables.',
      };
    }

    try {
      // Dynamic import to avoid requiring twilio when not used
      const twilio = await import('twilio');
      const client = twilio.default(accountSid, authToken);

      // Truncate message to SMS-friendly length (160 chars for single SMS, or up to 1600 for concatenated)
      const messageBody = `${notification.title}${notification.body ? `: ${notification.body}` : ''}`.substring(0, 1600);

      const message = await client.messages.create({
        body: messageBody,
        from: fromNumber,
        to: phoneNumber,
      });

      logger.info({
        phoneNumber,
        eventType: notification.eventType,
        messageSid: message.sid,
      }, 'SMS notification sent');

      return {
        success: true,
        channelType: 'sms',
        metadata: { phoneNumber, messageSid: message.sid },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'SMS delivery error';
      logger.error({ error, phoneNumber }, 'SMS delivery failed');
      return { success: false, channelType: 'sms', error: message };
    }
  }

  // ============================================
  // DELIVERY STATUS TRACKING
  // ============================================

  // Batch update delivery statuses in a single query using UNNEST
  private async updateDeliveryStatusBatch(
    schema: string,
    notificationId: string,
    deliveries: Array<{ channelId: string; result: DeliveryResult }>
  ): Promise<void> {
    if (deliveries.length === 0) return;

    const channelIds = deliveries.map(d => d.channelId);
    const statuses = deliveries.map(d => d.result.success ? 'delivered' : 'failed');
    const errors = deliveries.map(d => d.result.error || null);
    const deliveredAts = deliveries.map(d => d.result.success ? new Date() : null);
    const metadatas = deliveries.map(d => JSON.stringify(d.result.metadata || {}));
    const notificationIds = deliveries.map(() => notificationId);

    await pool.query(
      `INSERT INTO ${schema}.notification_deliveries (
        notification_id, channel_id, status, error, delivered_at, metadata
      )
      SELECT * FROM UNNEST($1::uuid[], $2::uuid[], $3::text[], $4::text[], $5::timestamptz[], $6::jsonb[])
      ON CONFLICT (notification_id, channel_id)
      DO UPDATE SET
        status = EXCLUDED.status,
        error = EXCLUDED.error,
        delivered_at = EXCLUDED.delivered_at,
        metadata = EXCLUDED.metadata`,
      [notificationIds, channelIds, statuses, errors, deliveredAts, metadatas]
    ).catch(() => {
      // Table might not exist, just log
      logger.warn('notification_deliveries table not found, skipping status update');
    });
  }

  // Legacy single update method - kept for backwards compatibility
  private async updateDeliveryStatus(
    schema: string,
    notificationId: string,
    channelId: string,
    result: DeliveryResult
  ): Promise<void> {
    await this.updateDeliveryStatusBatch(schema, notificationId, [{ channelId, result }]);
  }

  // ============================================
  // BULK DELIVERY
  // ============================================

  async deliverBulk(
    tenantSlug: string,
    notifications: NotificationPayload[]
  ): Promise<Map<string, DeliveryResult[]>> {
    const results = new Map<string, DeliveryResult[]>();

    // Process in batches to avoid overwhelming external services
    const batchSize = 10;
    for (let i = 0; i < notifications.length; i += batchSize) {
      const batch = notifications.slice(i, i + batchSize);

      const batchResults = await Promise.allSettled(
        batch.map(n => this.deliver(tenantSlug, n))
      );

      batch.forEach((notification, index) => {
        const result = batchResults[index];
        if (result.status === 'fulfilled') {
          results.set(notification.id, result.value);
        } else {
          results.set(notification.id, [{
            success: false,
            channelType: 'unknown',
            error: result.reason?.message || 'Delivery failed',
          }]);
        }
      });

      // Small delay between batches
      if (i + batchSize < notifications.length) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }

    return results;
  }
}

export const notificationDeliveryService = new NotificationDeliveryService();
