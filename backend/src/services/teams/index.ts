import { notificationBaseUrl } from '../notification-url.js';
import { requestPublicWebhook } from '../../utils/public-webhook.js';
import { config } from '../../config/index.js';
import { logger } from '../../utils/logger.js';
import { normalizeEventType } from '../ticket-templates.js';
import { pool } from '../../config/database.js';
import { tenantService } from '../tenant.js';
import { DEFAULT_LANGUAGE, sayIn, type Language, type Say } from '../../i18n/index.js';

// ============================================
// MICROSOFT TEAMS ADAPTIVE CARDS
// ============================================

interface AdaptiveCardElement {
  type: string;
  text?: string;
  size?: string;
  weight?: string;
  color?: string;
  wrap?: boolean;
  spacing?: string;
  columns?: AdaptiveCardElement[];
  width?: string;
  items?: AdaptiveCardElement[];
  facts?: Array<{ title: string; value: string }>;
  actions?: AdaptiveCardAction[];
  separator?: boolean;
  isSubtle?: boolean;
}

interface AdaptiveCardAction {
  type: string;
  title: string;
  url?: string;
  data?: Record<string, unknown>;
  style?: string;
}

interface AdaptiveCard {
  type: 'message';
  attachments: Array<{
    contentType: 'application/vnd.microsoft.card.adaptive';
    contentUrl: null;
    content: {
      $schema: 'http://adaptivecards.io/schemas/adaptive-card.json';
      type: 'AdaptiveCard';
      version: '1.4';
      body: AdaptiveCardElement[];
      actions?: AdaptiveCardAction[];
      msteams?: {
        width: 'Full';
      };
    };
  }>;
}

// Priority/Severity color mapping for Teams
const _priorityColors: Record<string, string> = {
  critical: 'attention',
  high: 'warning',
  medium: 'accent',
  low: 'good',
};

// Teams message templates using Adaptive Cards
const teamsTemplates: Record<string, (data: Record<string, unknown>, say: Say) => AdaptiveCard> = {
  sla_breach: (data, say) => ({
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
            text: say('SLA Breach Alert'),
            size: 'Large',
            weight: 'Bolder',
            color: 'Attention',
          },
          {
            type: 'TextBlock',
            text: say`Issue **${data.issueNumber}** has breached its **${data.breachType}** SLA.`,
            wrap: true,
          },
          {
            type: 'FactSet',
            facts: [
              { title: say('Priority'), value: (data.priority as string).toUpperCase() },
              { title: say('Breach Type'), value: say`${data.breachType} Time` },
              { title: say('Breached At'), value: data.breachedAt as string },
            ],
          },
        ],
        actions: [
          {
            type: 'Action.OpenUrl',
            title: say('View Issue'),
            url: `${data.baseUrl}/issues/${data.issueId}`,
          },
        ],
      },
    }],
  }),

  'issue.assigned': (data, say) => ({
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
            text: say('Issue Assigned'),
            size: 'Large',
            weight: 'Bolder',
          },
          {
            type: 'TextBlock',
            text: say`Issue **${data.issueNumber}** has been assigned to **${data.assigneeName}**.`,
            wrap: true,
          },
          {
            type: 'FactSet',
            facts: [
              { title: say('Title'), value: data.title as string },
              { title: say('Priority'), value: (data.priority as string).toUpperCase() },
            ],
          },
        ],
        actions: [
          {
            type: 'Action.OpenUrl',
            title: say('View Issue'),
            url: `${data.baseUrl}/issues/${data.issueId}`,
          },
        ],
      },
    }],
  }),

  change_approval_required: (data, say) => ({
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
            text: say('Change Approval Required'),
            size: 'Large',
            weight: 'Bolder',
            color: 'Warning',
          },
          {
            type: 'TextBlock',
            text: say`Change request **${data.changeId}** requires your approval.`,
            wrap: true,
          },
          {
            type: 'FactSet',
            facts: [
              { title: say('Title'), value: data.title as string },
              { title: say('Risk Level'), value: (data.riskLevel as string).toUpperCase() },
              { title: say('Scheduled'), value: data.scheduledStart as string },
              { title: say('Requested By'), value: data.requestedBy as string },
            ],
          },
        ],
        actions: [
          {
            type: 'Action.OpenUrl',
            title: say('Review Change'),
            url: `${data.baseUrl}/changes/${data.changeUuid}`,
            style: 'positive',
          },
        ],
      },
    }],
  }),

  change_approved: (data, say) => ({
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
            text: say('Change Approved'),
            size: 'Large',
            weight: 'Bolder',
            color: 'Good',
          },
          {
            type: 'TextBlock',
            text: say`Change **${data.changeId}** has been approved by **${data.approvedBy}**.`,
            wrap: true,
          },
          {
            type: 'FactSet',
            facts: [
              { title: say('Scheduled Start'), value: data.scheduledStart as string },
            ],
          },
        ],
        actions: [
          {
            type: 'Action.OpenUrl',
            title: say('View Change'),
            url: `${data.baseUrl}/changes/${data.changeUuid}`,
          },
        ],
      },
    }],
  }),

  change_rejected: (data, say) => ({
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
            text: say('Change Rejected'),
            size: 'Large',
            weight: 'Bolder',
            color: 'Attention',
          },
          {
            type: 'TextBlock',
            text: say`Change **${data.changeId}** has been rejected by **${data.rejectedBy}**.`,
            wrap: true,
          },
          {
            type: 'FactSet',
            facts: [
              { title: say('Reason'), value: (data.reason as string) || say('No reason provided') },
            ],
          },
        ],
        actions: [
          {
            type: 'Action.OpenUrl',
            title: say('View Change'),
            url: `${data.baseUrl}/changes/${data.changeUuid}`,
          },
        ],
      },
    }],
  }),

  health_score_critical: (data, say) => ({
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
            text: say('Critical Health Score Alert'),
            size: 'Large',
            weight: 'Bolder',
            color: 'Attention',
          },
          {
            type: 'TextBlock',
            text: say`Application **${data.appName}** has a critical health score of **${data.score}/100**.`,
            wrap: true,
          },
          {
            type: 'FactSet',
            facts: [
              { title: say('Trend'), value: data.trend as string },
              { title: say('Tier'), value: data.tier as string },
            ],
          },
        ],
        actions: [
          {
            type: 'Action.OpenUrl',
            title: say('View Application'),
            url: `${data.baseUrl}/applications/${data.appId}`,
          },
        ],
      },
    }],
  }),

  oncall_shift_reminder: (data, say) => ({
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
            text: say('On-Call Shift Reminder'),
            size: 'Large',
            weight: 'Bolder',
            color: 'Accent',
          },
          {
            type: 'TextBlock',
            text: say`Your on-call shift for **${data.scheduleName}** starts in **${data.timeUntil}**.`,
            wrap: true,
          },
          {
            type: 'FactSet',
            facts: [
              { title: say('Shift Starts'), value: data.shiftStart as string },
              { title: say('Shift Ends'), value: data.shiftEnd as string },
            ],
          },
        ],
        actions: [
          {
            type: 'Action.OpenUrl',
            title: say('View Schedule'),
            url: `${data.baseUrl}/oncall`,
          },
          {
            type: 'Action.OpenUrl',
            title: say('Request Swap'),
            url: `${data.baseUrl}/oncall?tab=swaps`,
          },
        ],
      },
    }],
  }),

  shift_swap_request: (data, say) => ({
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
            text: say('Shift Swap Request'),
            size: 'Large',
            weight: 'Bolder',
            color: 'Warning',
          },
          {
            type: 'TextBlock',
            text: say`**${data.requesterName}** is requesting a shift swap for **${data.scheduleName}**.`,
            wrap: true,
          },
          {
            type: 'FactSet',
            facts: [
              { title: say('Original Shift'), value: `${data.originalStart} - ${data.originalEnd}` },
              { title: say('Reason'), value: (data.reason as string) || say('Not specified') },
            ],
          },
        ],
        actions: [
          {
            type: 'Action.OpenUrl',
            title: say('Accept Swap'),
            url: `${data.baseUrl}/oncall?tab=swaps&action=accept&id=${data.swapId}`,
            style: 'positive',
          },
          {
            type: 'Action.OpenUrl',
            title: say('View Details'),
            url: `${data.baseUrl}/oncall?tab=swaps`,
          },
        ],
      },
    }],
  }),

  cab_meeting_reminder: (data, say) => ({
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
            text: say('CAB Meeting Reminder'),
            size: 'Large',
            weight: 'Bolder',
            color: 'Accent',
          },
          {
            type: 'TextBlock',
            text: say`A CAB meeting is scheduled for **${data.meetingDate}**.`,
            wrap: true,
          },
          {
            type: 'FactSet',
            facts: [
              { title: say('Changes to Review'), value: String(data.changeCount) },
              { title: say('Location'), value: (data.location as string) || say('Virtual') },
            ],
          },
        ],
        actions: [
          {
            type: 'Action.OpenUrl',
            title: say('View Meeting'),
            url: `${data.baseUrl}/my-work/cab/${data.meetingId}`,
          },
          {
            type: 'Action.OpenUrl',
            title: say('Join Meeting'),
            url: (data.meetingLink as string) || `${data.baseUrl}/my-work/cab/${data.meetingId}`,
          },
        ],
      },
    }],
  }),

  issue_escalated: (data, say) => ({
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
            text: say('Issue Escalated'),
            size: 'Large',
            weight: 'Bolder',
            color: 'Attention',
          },
          {
            type: 'TextBlock',
            text: say`Issue **${data.issueNumber}** has been escalated to **${data.escalationLevel}**.`,
            wrap: true,
          },
          {
            type: 'FactSet',
            facts: [
              { title: say('Title'), value: data.title as string },
              { title: say('Priority'), value: (data.priority as string).toUpperCase() },
              { title: say('Reason'), value: (data.reason as string) || say('SLA approaching breach') },
            ],
          },
        ],
        actions: [
          {
            type: 'Action.OpenUrl',
            title: say('Take Action'),
            url: `${data.baseUrl}/issues/${data.issueId}`,
            style: 'destructive',
          },
          {
            type: 'Action.OpenUrl',
            title: say('Acknowledge'),
            url: `${data.baseUrl}/issues/${data.issueId}?action=acknowledge`,
          },
        ],
      },
    }],
  }),

  daily_summary: (data, say) => ({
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
            text: say('Daily ITSM Summary'),
            size: 'Large',
            weight: 'Bolder',
          },
          {
            type: 'TextBlock',
            text: `**${data.date}** summary`,
            wrap: true,
            isSubtle: true,
          },
          {
            type: 'ColumnSet',
            columns: [
              {
                type: 'Column',
                width: 'stretch',
                items: [
                  { type: 'TextBlock', text: say('Open Issues'), weight: 'Bolder' },
                  { type: 'TextBlock', text: String(data.openIssues), size: 'ExtraLarge', color: 'Attention' },
                ],
              },
              {
                type: 'Column',
                width: 'stretch',
                items: [
                  { type: 'TextBlock', text: say('Resolved Today'), weight: 'Bolder' },
                  { type: 'TextBlock', text: String(data.resolvedToday), size: 'ExtraLarge', color: 'Good' },
                ],
              },
              {
                type: 'Column',
                width: 'stretch',
                items: [
                  { type: 'TextBlock', text: say('Pending Changes'), weight: 'Bolder' },
                  { type: 'TextBlock', text: String(data.pendingChanges), size: 'ExtraLarge', color: 'Warning' },
                ],
              },
              {
                type: 'Column',
                width: 'stretch',
                items: [
                  { type: 'TextBlock', text: say('SLA Breaches'), weight: 'Bolder' },
                  { type: 'TextBlock', text: String(data.slaBreaches), size: 'ExtraLarge', color: 'Attention' },
                ],
              },
            ],
          },
        ],
        actions: [
          {
            type: 'Action.OpenUrl',
            title: say('View Dashboard'),
            url: `${data.baseUrl}/dashboard`,
          },
        ],
      },
    }],
  }),

  default: (data, say) => ({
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
            text: say('FireLater Notification'),
            size: 'Large',
            weight: 'Bolder',
          },
          {
            type: 'TextBlock',
            text: (data.message as string) || say('You have a new notification.'),
            wrap: true,
          },
        ],
      },
    }],
  }),
};

function buildTeamsMessage(type: string, data: Record<string, unknown>, language: Language = DEFAULT_LANGUAGE): AdaptiveCard {
  const baseUrl = notificationBaseUrl(config.isDev ? 'http://localhost:3000' : 'https://app.firelater.io');
  const templateData = { ...data, baseUrl };

  const templateFn = teamsTemplates[normalizeEventType(type)] || teamsTemplates.default;
  return templateFn(templateData, sayIn(language));
}

// ============================================
// TEAMS SERVICE
// ============================================

export interface SendTeamsOptions {
  /** Language of the people who read this message; English when unset. */
  language?: Language;
  webhookUrl?: string;
  type: string;
  data: Record<string, unknown>;
  tenantSlug?: string;
}

export interface SendTeamsResult {
  success: boolean;
  error?: string;
}

class TeamsService {
  private defaultWebhookUrl: string | undefined;

  constructor() {
    this.defaultWebhookUrl = config.teams?.defaultWebhookUrl;
  }

  async send(options: SendTeamsOptions): Promise<SendTeamsResult> {
    const { webhookUrl, type, data, tenantSlug } = options;

    const targetWebhookUrl = webhookUrl || this.defaultWebhookUrl;

    if (!targetWebhookUrl) {
      const error = 'Teams webhook URL not configured';
      logger.warn({ type }, error);
      if (tenantSlug) await this.trackDelivery(tenantSlug, type, 'failed', error);
      return { success: false, error };
    }

    try {
      const message = buildTeamsMessage(type, data, options.language);
      const response = await requestPublicWebhook(targetWebhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(message),
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Teams API error: ${response.status} ${errorText}`);
      }

      logger.info({ type }, 'Teams message sent successfully');

      // Track delivery
      if (tenantSlug) {
        await this.trackDelivery(tenantSlug, type, 'sent');
      }

      return { success: true };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      logger.error({ err: error, type }, 'Failed to send Teams message');

      if (tenantSlug) {
        await this.trackDelivery(tenantSlug, type, 'failed', errorMessage);
      }

      return { success: false, error: errorMessage };
    }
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
        ) VALUES ('teams', 'webhook', $1, $2, $3)
      `, [type, status, errorMessage || null]);
    } catch (error) {
      logger.debug({ err: error }, 'Failed to track Teams delivery');
    }
  }

  isReady(): boolean {
    return !!this.defaultWebhookUrl;
  }
}

export const teamsService = new TeamsService();
