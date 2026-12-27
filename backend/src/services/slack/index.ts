import { notificationBaseUrl } from '../notification-url.js';
import { requestPublicWebhook } from '../../utils/public-webhook.js';
import { config } from '../../config/index.js';
import { logger } from '../../utils/logger.js';
import { normalizeEventType } from '../ticket-templates.js';
import { pool } from '../../config/database.js';
import { tenantService } from '../tenant.js';
import { DEFAULT_LANGUAGE, sayIn, type Language, type Say } from '../../i18n/index.js';

// ============================================
// SLACK MESSAGE BLOCKS
// ============================================

interface SlackBlock {
  type: string;
  text?: { type: string; text: string; emoji?: boolean };
  elements?: Array<{ type: string; text?: { type: string; text: string; emoji?: boolean }; url?: string; action_id?: string }>;
  fields?: Array<{ type: string; text: string }>;
  accessory?: unknown;
}

interface SlackMessage {
  text: string;
  blocks?: SlackBlock[];
  attachments?: Array<{ color: string; blocks?: SlackBlock[] }>;
}

// Slack message templates
const slackTemplates: Record<string, (data: Record<string, unknown>, say: Say) => SlackMessage> = {
  sla_breach: (data, say) => ({
    text: say`SLA Breach: Issue ${data.issueNumber} has breached its ${data.breachType} SLA`,
    blocks: [
      {
        type: 'header',
        text: { type: 'plain_text', text: say('SLA Breach Alert'), emoji: true },
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: say`Issue *${data.issueNumber}* has breached its *${data.breachType}* SLA.`,
        },
      },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: say`*Priority:*\n${(data.priority as string).toUpperCase()}` },
          { type: 'mrkdwn', text: say`*Breach Type:*\n${data.breachType} Time` },
          { type: 'mrkdwn', text: say`*Breached At:*\n${data.breachedAt}` },
        ],
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: { type: 'plain_text', text: say('View Issue'), emoji: true },
            url: `${data.baseUrl}/issues/${data.issueId}`,
            action_id: 'view_issue',
          },
        ],
      },
    ],
    attachments: [{ color: '#dc2626', blocks: [] }],
  }),

  'issue.assigned': (data, say) => ({
    text: say`Issue ${data.issueNumber} has been assigned`,
    blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: say`Issue *${data.issueNumber}* has been assigned to <@${data.slackUserId || 'user'}>.`,
        },
      },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: say`*Title:*\n${data.title}` },
          { type: 'mrkdwn', text: say`*Priority:*\n${(data.priority as string).toUpperCase()}` },
        ],
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: { type: 'plain_text', text: say('View Issue'), emoji: true },
            url: `${data.baseUrl}/issues/${data.issueId}`,
            action_id: 'view_issue',
          },
        ],
      },
    ],
  }),

  change_approval_required: (data, say) => ({
    text: say`Change ${data.changeId} requires approval`,
    blocks: [
      {
        type: 'header',
        text: { type: 'plain_text', text: say('Change Approval Required'), emoji: true },
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: say`Change request *${data.changeId}* requires approval.`,
        },
      },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: say`*Title:*\n${data.title}` },
          { type: 'mrkdwn', text: say`*Risk Level:*\n${(data.riskLevel as string).toUpperCase()}` },
          { type: 'mrkdwn', text: say`*Scheduled:*\n${data.scheduledStart}` },
          { type: 'mrkdwn', text: say`*Requested By:*\n${data.requestedBy}` },
        ],
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: { type: 'plain_text', text: say('Review Change'), emoji: true },
            url: `${data.baseUrl}/changes/${data.changeUuid}`,
            action_id: 'review_change',
          },
        ],
      },
    ],
    attachments: [{ color: '#d97706', blocks: [] }],
  }),

  change_approved: (data, say) => ({
    text: say`Change ${data.changeId} has been approved`,
    blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: say`Change *${data.changeId}* has been approved by ${data.approvedBy}.`,
        },
      },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: say`*Scheduled Start:*\n${data.scheduledStart}` },
        ],
      },
    ],
    attachments: [{ color: '#16a34a', blocks: [] }],
  }),

  change_rejected: (data, say) => ({
    text: say`Change ${data.changeId} has been rejected`,
    blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: say`Change *${data.changeId}* has been rejected by ${data.rejectedBy}.`,
        },
      },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: say`*Reason:*\n${data.reason || say('No reason provided')}` },
        ],
      },
    ],
    attachments: [{ color: '#dc2626', blocks: [] }],
  }),

  health_score_critical: (data, say) => ({
    text: say`Critical health score alert for ${data.appName}`,
    blocks: [
      {
        type: 'header',
        text: { type: 'plain_text', text: say('Critical Health Score Alert'), emoji: true },
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: say`Application *${data.appName}* has a critical health score of *${data.score}/100*.`,
        },
      },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: say`*Trend:*\n${data.trend}` },
          { type: 'mrkdwn', text: say`*Tier:*\n${data.tier}` },
        ],
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: { type: 'plain_text', text: say('View Application'), emoji: true },
            url: `${data.baseUrl}/applications/${data.appId}`,
            action_id: 'view_application',
          },
        ],
      },
    ],
    attachments: [{ color: '#dc2626', blocks: [] }],
  }),

  report_ready: (data, say) => ({
    text: say`Report "${data.reportName}" is ready`,
    blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: say`Report *${data.reportName}* has been generated and is ready for download.`,
        },
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: { type: 'plain_text', text: say('View Report'), emoji: true },
            url: `${data.baseUrl}/reports/${data.reportId}`,
            action_id: 'download_report',
          },
        ],
      },
    ],
    attachments: [{ color: '#2563eb', blocks: [] }],
  }),

  oncall_shift_reminder: (data, say) => ({
    text: say`On-call shift reminder: Your shift starts soon`,
    blocks: [
      {
        type: 'header',
        text: { type: 'plain_text', text: say('On-Call Shift Reminder'), emoji: true },
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: say`Your on-call shift for *${data.scheduleName}* starts in *${data.timeUntil}*.`,
        },
      },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: say`*Shift Starts:*\n${data.shiftStart}` },
          { type: 'mrkdwn', text: say`*Shift Ends:*\n${data.shiftEnd}` },
        ],
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: { type: 'plain_text', text: say('View Schedule'), emoji: true },
            url: `${data.baseUrl}/oncall`,
            action_id: 'view_schedule',
          },
          {
            type: 'button',
            text: { type: 'plain_text', text: say('Request Swap'), emoji: true },
            url: `${data.baseUrl}/oncall?tab=swaps`,
            action_id: 'request_swap',
          },
        ],
      },
    ],
    attachments: [{ color: '#2563eb', blocks: [] }],
  }),

  shift_swap_request: (data, say) => ({
    text: say`Shift swap request from ${data.requesterName}`,
    blocks: [
      {
        type: 'header',
        text: { type: 'plain_text', text: say('Shift Swap Request'), emoji: true },
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: say`*${data.requesterName}* is requesting a shift swap for *${data.scheduleName}*.`,
        },
      },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: say`*Original Shift:*\n${data.originalStart} - ${data.originalEnd}` },
          { type: 'mrkdwn', text: say`*Reason:*\n${data.reason || say('Not specified')}` },
        ],
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: { type: 'plain_text', text: say('Accept Swap'), emoji: true },
            url: `${data.baseUrl}/oncall?tab=swaps&action=accept&id=${data.swapId}`,
            action_id: 'accept_swap',
          },
          {
            type: 'button',
            text: { type: 'plain_text', text: say('View Details'), emoji: true },
            url: `${data.baseUrl}/oncall?tab=swaps`,
            action_id: 'view_swap',
          },
        ],
      },
    ],
    attachments: [{ color: '#d97706', blocks: [] }],
  }),

  shift_swap_accepted: (data, say) => ({
    text: say`Your shift swap has been accepted by ${data.accepterName}`,
    blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: say`Your shift swap request for *${data.scheduleName}* has been accepted by *${data.accepterName}*.`,
        },
      },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: say`*Original Shift:*\n${data.originalStart} - ${data.originalEnd}` },
        ],
      },
    ],
    attachments: [{ color: '#16a34a', blocks: [] }],
  }),

  cab_meeting_reminder: (data, say) => ({
    text: say`CAB Meeting scheduled: ${data.meetingTitle}`,
    blocks: [
      {
        type: 'header',
        text: { type: 'plain_text', text: say('CAB Meeting Reminder'), emoji: true },
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: say`A CAB meeting is scheduled for *${data.meetingDate}*.`,
        },
      },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: say`*Changes to Review:*\n${data.changeCount}` },
          { type: 'mrkdwn', text: say`*Location:*\n${data.location || say('Virtual')}` },
        ],
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: { type: 'plain_text', text: say('View Meeting'), emoji: true },
            url: `${data.baseUrl}/my-work/cab/${data.meetingId}`,
            action_id: 'view_agenda',
          },
          {
            type: 'button',
            text: { type: 'plain_text', text: say('Join Meeting'), emoji: true },
            url: (data.meetingLink as string) || `${data.baseUrl}/my-work/cab/${data.meetingId}`,
            action_id: 'join_meeting',
          },
        ],
      },
    ],
    attachments: [{ color: '#7c3aed', blocks: [] }],
  }),

  problem_rca_completed: (data, say) => ({
    text: say`RCA completed for problem ${data.problemNumber}`,
    blocks: [
      {
        type: 'header',
        text: { type: 'plain_text', text: say('Root Cause Analysis Completed'), emoji: true },
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: say`Root cause analysis has been completed for *${data.problemNumber}*.`,
        },
      },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: say`*Title:*\n${data.title}` },
          { type: 'mrkdwn', text: say`*Root Cause:*\n${data.rootCause}` },
          { type: 'mrkdwn', text: say`*Analyzed By:*\n${data.analyzedBy}` },
        ],
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: { type: 'plain_text', text: say('View RCA'), emoji: true },
            url: `${data.baseUrl}/problems/${data.problemId}`,
            action_id: 'view_rca',
          },
        ],
      },
    ],
    attachments: [{ color: '#0ea5e9', blocks: [] }],
  }),

  issue_escalated: (data, say) => ({
    text: say`Issue ${data.issueNumber} has been escalated`,
    blocks: [
      {
        type: 'header',
        text: { type: 'plain_text', text: say('Issue Escalated'), emoji: true },
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: say`Issue *${data.issueNumber}* has been escalated to *${data.escalationLevel}*.`,
        },
      },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: say`*Title:*\n${data.title}` },
          { type: 'mrkdwn', text: say`*Priority:*\n${(data.priority as string).toUpperCase()}` },
          { type: 'mrkdwn', text: say`*Reason:*\n${data.reason || say('SLA approaching breach')}` },
        ],
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: { type: 'plain_text', text: say('Take Action'), emoji: true },
            url: `${data.baseUrl}/issues/${data.issueId}`,
            action_id: 'take_action',
          },
          {
            type: 'button',
            text: { type: 'plain_text', text: say('Acknowledge'), emoji: true },
            url: `${data.baseUrl}/issues/${data.issueId}?action=acknowledge`,
            action_id: 'acknowledge_issue',
          },
        ],
      },
    ],
    attachments: [{ color: '#dc2626', blocks: [] }],
  }),

  daily_summary: (data, say) => ({
    text: say('Daily ITSM Summary'),
    blocks: [
      {
        type: 'header',
        text: { type: 'plain_text', text: say('Daily ITSM Summary'), emoji: true },
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*${data.date}* summary:`,
        },
      },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: say`*Open Issues:*\n${data.openIssues}` },
          { type: 'mrkdwn', text: say`*Resolved Today:*\n${data.resolvedToday}` },
          { type: 'mrkdwn', text: say`*Pending Changes:*\n${data.pendingChanges}` },
          { type: 'mrkdwn', text: say`*SLA Breaches:*\n${data.slaBreaches}` },
        ],
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: { type: 'plain_text', text: say('View Dashboard'), emoji: true },
            url: `${data.baseUrl}/dashboard`,
            action_id: 'view_dashboard',
          },
        ],
      },
    ],
    attachments: [{ color: '#2563eb', blocks: [] }],
  }),

  default: (data, say) => ({
    text: (data.message as string) || say('New notification from FireLater'),
    blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: (data.message as string) || say('You have a new notification.'),
        },
      },
    ],
  }),
};

function buildSlackMessage(type: string, data: Record<string, unknown>, language: Language = DEFAULT_LANGUAGE): SlackMessage {
  const baseUrl = notificationBaseUrl(config.isDev ? 'http://localhost:3000' : 'https://app.firelater.io');
  const templateData = { ...data, baseUrl };

  const templateFn = slackTemplates[normalizeEventType(type)] || slackTemplates.default;
  return templateFn(templateData, sayIn(language));
}

// ============================================
// SLACK SERVICE
// ============================================

export interface SendSlackOptions {
  /** Language of the people who read this message; English when unset. */
  language?: Language;
  webhookUrl?: string;
  channel?: string;
  type: string;
  data: Record<string, unknown>;
  tenantSlug?: string;
}

export interface SendSlackResult {
  success: boolean;
  error?: string;
}

class SlackService {
  private defaultWebhookUrl: string | undefined;

  constructor() {
    this.defaultWebhookUrl = config.slack.defaultWebhookUrl;
  }

  async send(options: SendSlackOptions): Promise<SendSlackResult> {
    const { webhookUrl, type, data, tenantSlug } = options;

    const targetWebhookUrl = webhookUrl || this.defaultWebhookUrl;

    if (!targetWebhookUrl) {
      const error = 'Slack webhook URL not configured';
      logger.warn({ type }, error);
      if (tenantSlug) await this.trackDelivery(tenantSlug, type, 'failed', error);
      return { success: false, error };
    }

    try {
      const message = buildSlackMessage(type, data, options.language);
      const response = await requestPublicWebhook(targetWebhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(message),
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Slack API error: ${response.status} ${errorText}`);
      }

      logger.info({ type }, 'Slack message sent successfully');

      // Track delivery
      if (tenantSlug) {
        await this.trackDelivery(tenantSlug, type, 'sent');
      }

      return { success: true };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      logger.error({ err: error, type }, 'Failed to send Slack message');

      if (tenantSlug) {
        await this.trackDelivery(tenantSlug, type, 'failed', errorMessage);
      }

      return { success: false, error: errorMessage };
    }
  }

  async sendToChannel(
    channel: string,
    type: string,
    data: Record<string, unknown>,
    tenantSlug?: string
  ): Promise<SendSlackResult> {
    // This would use Slack Bot API instead of webhooks
    // For now, fall back to webhook
    return this.send({ type, data, tenantSlug });
  }

  private async trackDelivery(
    tenantSlug: string,
    type: string,
    status: 'sent' | 'failed',
    errorMessage?: string
  ): Promise<void> {
    try {
      const schema = tenantService.getSchemaName(tenantSlug);

      const tableExists = await pool.query(`
        SELECT EXISTS (
          SELECT FROM information_schema.tables
          WHERE table_schema = $1
          AND table_name = 'notification_deliveries'
        )
      `, [schema.replace(/"/g, '')]);

      if (!tableExists.rows[0].exists) {
        return;
      }

      await pool.query(`
        INSERT INTO ${schema}.notification_deliveries (
          channel, recipient, notification_type, status, error_message
        ) VALUES ('slack', 'webhook', $1, $2, $3)
      `, [type, status, errorMessage || null]);
    } catch (error) {
      logger.debug({ err: error }, 'Failed to track Slack delivery');
    }
  }

  isReady(): boolean {
    return !!this.defaultWebhookUrl;
  }
}

export const slackService = new SlackService();
