import { Worker, type Job } from 'bullmq';
import Handlebars from 'handlebars';
import { WebClient } from '@slack/web-api';
import { config } from '../../config/index.js';
import { pool } from '../../config/database.js';
import { captureJobFailure } from '../../lib/jobErrors.js';
import { TICKET_QUEUE_NAME, ticketQueueConnection } from '../ticketNotificationQueue.js';
import { tenantService } from '../../services/tenant.js';
import { emailService } from '../../services/email.js';
import { DEFAULT_LANGUAGE, languageOf, sayIn, sharedLanguage, translate, translateMail, type Language } from '../../i18n/index.js';
import { slackService } from '../../services/slack/index.js';
import type { TicketChange, TicketEventJob, TicketType } from '../../services/ticket-events.js';
import {
  TICKET_TEMPLATES,
  SUMMARY_PHRASES,
  INTERNAL_SUBJECT_MARKER,
  type TicketTemplate,
} from '../../services/ticket-templates.js';
import { logger } from '../../utils/logger.js';

// ============================================
// TICKET NOTIFICATION FAN-OUT
// ============================================
// One queued event becomes, per recipient: an in-app notification and an email
// and/or Slack direct message, following their preferences. A retry skips what
// was already delivered.

const SUMMARY_LIST_LIMIT = 100;
type Channel = 'in_app' | 'email' | 'slack';

interface Ticket {
  type: TicketType;
  id: string;
  number: string;
  title: string;
  status: string;
  priority: string;
  requester_id: string | null;
  requested_for_id: string | null;
  assigned_to: string | null;
}

interface Comment {
  id: string;
  content: string;
  is_internal: boolean;
}

interface Recipient {
  id: string;
  email: string;
  name: string;
  slack_user_id: string | null;
  permissions: string[];
  is_admin: boolean;
  is_portal: boolean;
  /** The recipient's saved language, if they chose one. */
  preferred_language?: string | null;
}

interface ChannelRow {
  id: string;
  type: Channel;
  config: Record<string, unknown> | null;
  is_default: boolean;
  is_active: boolean;
}

interface Preference {
  user_id: string;
  event_type: string;
  channel_id: string;
  enabled: boolean;
}

interface Item {
  ticket: Ticket;
  comment?: Comment;
  viaGroup: boolean;
}

interface Candidate {
  userId: string;
  eventType: string;
  viaGroup?: boolean;
  /** The creation confirmation is the one message the actor receives. */
  confirmation?: boolean;
  /** Internal notes reach staff only. */
  staffOnly?: boolean;
}

interface Message {
  subject: string;
  text: string;
  html: string;
  replyTo?: string;
  entityType: TicketType;
  entityId: string | null;
  metadata: Record<string, unknown>;
}

// ============================================
// LOADING
// ============================================

const unique = <T>(values: Array<T | null | undefined>): T[] =>
  [...new Set(values.filter((v): v is T => v !== null && v !== undefined))];

async function loadTickets(schema: string, changes: TicketChange[]): Promise<Map<string, Ticket>> {
  const tickets = new Map<string, Ticket>();
  const issueIds = unique(changes.filter((c) => c.ticketType === 'issue').map((c) => c.ticketId));
  const requestIds = unique(changes.filter((c) => c.ticketType === 'request').map((c) => c.ticketId));

  if (issueIds.length > 0) {
    const result = await pool.query(
      `SELECT id, issue_number AS number, title, status, priority,
              reporter_id AS requester_id, NULL AS requested_for_id, assigned_to
       FROM ${schema}.issues WHERE id = ANY($1::uuid[])`,
      [issueIds]
    );
    for (const row of result.rows) tickets.set(row.id, { ...row, type: 'issue' });
  }
  if (requestIds.length > 0) {
    const result = await pool.query(
      `SELECT r.id, r.request_number AS number, COALESCE(ci.name, 'Service request') AS title,
              r.status, r.priority, r.requester_id, r.requested_for_id, r.assigned_to
       FROM ${schema}.service_requests r
       LEFT JOIN ${schema}.catalog_items ci ON ci.id = r.catalog_item_id
       WHERE r.id = ANY($1::uuid[])`,
      [requestIds]
    );
    for (const row of result.rows) tickets.set(row.id, { ...row, type: 'request' });
  }
  return tickets;
}

async function loadComments(schema: string, changes: TicketChange[]): Promise<Map<string, Comment>> {
  const comments = new Map<string, Comment>();
  for (const [type, table] of [['issue', 'issue_comments'], ['request', 'request_comments']] as const) {
    const ids = unique(changes.filter((c) => c.ticketType === type).map((c) => c.commentId));
    if (ids.length === 0) continue;
    const result = await pool.query(
      `SELECT id, content, is_internal FROM ${schema}.${table} WHERE id = ANY($1::uuid[])`,
      [ids]
    );
    for (const row of result.rows) comments.set(row.id, row);
  }
  return comments;
}

/** Keyed by ticket id (ticket ids are UUIDs, unique across both types). */
async function loadWatchers(schema: string, tickets: Map<string, Ticket>): Promise<Map<string, string[]>> {
  const result = await pool.query(
    `SELECT ticket_id, user_id FROM ${schema}.ticket_watchers WHERE ticket_id = ANY($1::uuid[])`,
    [[...tickets.keys()]]
  );
  const watchers = new Map<string, string[]>();
  for (const row of result.rows) {
    watchers.set(row.ticket_id, [...(watchers.get(row.ticket_id) ?? []), row.user_id]);
  }
  return watchers;
}

async function loadGroupMembers(schema: string, changes: TicketChange[]): Promise<Map<string, string[]>> {
  const groupIds = unique(changes.flatMap((c) => [c.groupId, c.approverGroupId]));
  const members = new Map<string, string[]>();
  if (groupIds.length === 0) return members;
  const result = await pool.query(
    `SELECT group_id, user_id FROM ${schema}.group_members WHERE group_id = ANY($1::uuid[])`,
    [groupIds]
  );
  for (const row of result.rows) {
    members.set(row.group_id, [...(members.get(row.group_id) ?? []), row.user_id]);
  }
  return members;
}

/** Active users with their current permissions (read access is checked at send time). */
async function loadUsers(schema: string, ids: string[]): Promise<Map<string, Recipient>> {
  if (ids.length === 0) return new Map();
  const result = await pool.query(
    `SELECT u.id, u.email, u.name, u.slack_user_id, u.preferred_language,
            ARRAY(SELECT DISTINCT p.resource || ':' || p.action
                  FROM ${schema}.user_roles ur
                  JOIN ${schema}.role_permissions rp ON rp.role_id = ur.role_id
                  JOIN ${schema}.permissions p ON p.id = rp.permission_id
                  WHERE ur.user_id = u.id)::text[] AS permissions,
            EXISTS(SELECT 1 FROM ${schema}.user_roles ur
                   JOIN ${schema}.roles r ON r.id = ur.role_id
                   WHERE ur.user_id = u.id AND r.name = 'admin') AS is_admin,
            COALESCE((SELECT bool_and(r.name = 'requester') FROM ${schema}.user_roles ur
                      JOIN ${schema}.roles r ON r.id = ur.role_id
                      WHERE ur.user_id = u.id), false) AS is_portal
     FROM ${schema}.users u
     WHERE u.id = ANY($1::uuid[]) AND u.status = 'active'`,
    [ids]
  );
  return new Map(result.rows.map((row) => [row.id, row]));
}

// ============================================
// WHO IS TOLD
// ============================================

function candidatesFor(
  change: TicketChange,
  ticket: Ticket,
  comment: Comment | undefined,
  watchers: string[],
  members: Map<string, string[]>
): Candidate[] {
  const prefix = change.ticketType;
  const group = (groupId: string | null | undefined, eventType: string): Candidate[] =>
    (groupId ? members.get(groupId) ?? [] : []).map((userId) => ({ userId, eventType, viaGroup: true }));
  const users = (ids: Array<string | null | undefined>, eventType: string): Candidate[] =>
    ids.filter((v): v is string => !!v).map((userId) => ({ userId, eventType }));
  const assignees = (): Candidate[] =>
    change.assigneeId
      ? users([change.assigneeId], `${prefix}.assigned`)
      : group(change.groupId, `${prefix}.assigned`);

  switch (change.event) {
    case 'created': {
      const eventType = prefix === 'issue' ? 'issue.created' : 'request.submitted';
      const requester = users([ticket.requester_id], eventType).map((c) => ({ ...c, confirmation: true }));
      return [...requester, ...assignees()];
    }
    case 'assigned':
      return assignees();
    case 'commented': {
      if (!comment) return [];
      if (!comment.is_internal) {
        return users([ticket.requester_id, ticket.assigned_to, ...watchers], `${prefix}.commented`);
      }
      // A requester only gets an internal note as the staff member assigned to the ticket.
      const requesters = [ticket.requester_id, ticket.requested_for_id];
      const staffWatchers = watchers.filter((w) => !requesters.includes(w));
      return users([ticket.assigned_to, ...staffWatchers], `${prefix}.internal_comment`)
        .map((c) => ({ ...c, staffOnly: true }));
    }
    case 'approved':
    case 'rejected':
      return users([ticket.requester_id], `request.${change.event}`);
    case 'approval_pending':
      return [
        ...users([change.approverId], 'approval.pending'),
        ...group(change.approverGroupId, 'approval.pending'),
      ];
    default:
      return users([ticket.requester_id, ...watchers], `${prefix}.${change.event}`);
  }
}

/** One entry per recipient and event, each listing the tickets concerned. */
async function resolveRecipients(
  schema: string,
  job: TicketEventJob
): Promise<Array<{ user: Recipient; eventType: string; items: Item[] }>> {
  const tickets = await loadTickets(schema, job.changes);
  if (tickets.size === 0) return [];
  const comments = await loadComments(schema, job.changes);
  const watchers = await loadWatchers(schema, tickets);
  const members = await loadGroupMembers(schema, job.changes);

  const perChange = job.changes.flatMap((change) => {
    const ticket = tickets.get(change.ticketId);
    if (!ticket) return [];
    const comment = change.commentId ? comments.get(change.commentId) : undefined;
    const candidates = candidatesFor(change, ticket, comment, watchers.get(ticket.id) ?? [], members);
    return [{ ticket, comment, candidates }];
  });

  const users = await loadUsers(schema, unique(perChange.flatMap((c) => c.candidates.map((x) => x.userId))));
  const grouped = new Map<string, { user: Recipient; eventType: string; items: Item[] }>();

  for (const { ticket, comment, candidates } of perChange) {
    const resource = ticket.type === 'issue' ? 'issues' : 'requests';
    const told = new Set<string>();
    for (const candidate of candidates) {
      const user = users.get(candidate.userId);
      if (!user || told.has(user.id)) continue;
      if (user.id === job.actorId && !candidate.confirmation) continue;
      if (!user.is_admin && !user.permissions.includes(`${resource}:read`)) continue;
      // A requester-only account hears about its own tickets; an approver is also told what waits for them.
      if (user.is_portal && candidate.eventType !== 'approval.pending'
        && user.id !== ticket.requester_id && user.id !== ticket.requested_for_id) continue;
      if (candidate.staffOnly && !user.is_admin && !user.permissions.includes(`${resource}:update`)) continue;
      told.add(user.id);

      const key = `${user.id}|${candidate.eventType}`;
      const entry = grouped.get(key) ?? { user, eventType: candidate.eventType, items: [] };
      entry.items.push({ ticket, comment, viaGroup: candidate.viaGroup === true });
      grouped.set(key, entry);
    }
  }

  return [...grouped.values()];
}

// ============================================
// PREFERENCES
// ============================================

function channelEnabled(
  channels: ChannelRow[],
  preferences: Preference[],
  userId: string,
  eventType: string,
  type: Channel
): boolean {
  const ofType = channels.filter((c) => c.type === type);
  // Without any configured channel, in-app and email are on and Slack is not set up.
  if (ofType.length === 0) return type !== 'slack';
  const active = ofType.filter((c) => c.is_active);
  const chosen = preferences.filter(
    (p) => p.user_id === userId && p.event_type === eventType && active.some((c) => c.id === p.channel_id)
  );
  if (chosen.length > 0) return chosen.some((p) => p.enabled);
  return active.some((c) => c.is_default);
}

// ============================================
// WORDING
// ============================================

/** Comments are stored as sanitised markdown or HTML; messages start from plain text. */
function toPlainText(value: string): string {
  return value
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li)>/gi, '\n')
    .replace(/<\/?[a-z][^<>]*>/gi, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(39|x27);/gi, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

const escapeSlack = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const oneLine = (value: string): string => value.replace(/[\r\n]+/g, ' ').trim();

function ticketUrl(type: TicketType, id?: string): string {
  const base = process.env.APP_BASE_URL
    || (process.env.NODE_ENV === 'production' ? 'https://app.firelater.io' : 'http://localhost:3000');
  return `${base}/${type}s${id ? `/${id}` : ''}`;
}

function wrapHtml(body: string, url: string, label: string): string {
  return `<div style="font-family: sans-serif; line-height: 1.6;">
<div style="white-space: pre-wrap;">${body}</div>
<p><a href="${Handlebars.escapeExpression(url)}">${Handlebars.escapeExpression(label)}</a></p>
</div>`;
}

function renderTemplate(
  template: TicketTemplate,
  fallback: TicketTemplate,
  data: Record<string, string>
): { subject: string; text: string; htmlBody: string } {
  const render = (t: TicketTemplate) => ({
    subject: Handlebars.compile(t.subject, { noEscape: true })(data),
    text: toPlainText(Handlebars.compile(t.body, { noEscape: true })({
      ...data,
      // Keep user text from being read as markup by toPlainText.
      comment: data.comment.replace(/&/g, '&amp;').replace(/</g, '&lt;'),
    })),
    htmlBody: Handlebars.compile(t.body)(data),
  });
  try {
    return render(template);
  } catch (err) {
    logger.warn({ err }, 'Tenant notification template could not be rendered; using the default');
    return render(fallback);
  }
}

function buildMessage(
  eventType: string,
  items: Item[],
  channel: Channel,
  context: {
    actorName: string; userName: string; templates: Map<string, TicketTemplate>; replyTo?: string; eventId: string;
    language: Language;
  }
): Message {
  const { language } = context;
  const [{ ticket, comment }] = items;
  const metadata: Record<string, unknown> = { eventId: context.eventId };

  if (items.length > 1) {
    const directly = items.some((i) => !i.viaGroup);
    let phrase = SUMMARY_PHRASES[eventType] ?? `${ticket.type}s updated`;
    if (!directly) phrase = phrase.replace('assigned to you', 'assigned to your group');
    const subject = `${items.length} ${translateMail(language, phrase)}`;
    const lines = items.slice(0, SUMMARY_LIST_LIMIT).map((i) => `${i.ticket.number} ${oneLine(i.ticket.title)}`);
    if (items.length > lines.length) lines.push(translate(language, 'email', 'andMore', { count: items.length - lines.length }));
    const text = `${subject}:\n${lines.join('\n')}`;
    // No ticket number in the subject and no reply address: a reply has no single ticket to go to.
    return {
      subject,
      text,
      html: wrapHtml(Handlebars.escapeExpression(text), ticketUrl(ticket.type), translate(language, 'email', ticket.type === 'issue' ? 'viewIssues' : 'viewRequests')),
      entityType: ticket.type,
      entityId: null,
      metadata: { ...metadata, count: items.length, ticketIds: items.slice(0, SUMMARY_LIST_LIMIT).map((i) => i.ticket.id) },
    };
  }

  const fallback = TICKET_TEMPLATES[eventType] ?? { subject: '{{ticket_number}}', body: '{{title}}' };
  // Tenant wording is sent as written; only the built-in wording is translated.
  const stored = context.templates.get(`${eventType}|${channel}`);
  const builtIn = !stored || (stored.subject === fallback.subject && stored.body === fallback.body);
  const localized = { subject: translateMail(language, fallback.subject), body: translateMail(language, fallback.body) };
  const rendered = renderTemplate(builtIn ? localized : stored, localized, {
    ticket_number: ticket.number,
    issue_number: ticket.type === 'issue' ? ticket.number : '',
    request_number: ticket.type === 'request' ? ticket.number : '',
    title: oneLine(ticket.title),
    status: ticket.status,
    priority: ticket.priority,
    actor_name: context.actorName,
    userName: context.userName,
    // Only comment events carry a comment, and candidatesFor() limits internal ones to staff.
    comment: comment ? toPlainText(comment.content) : '',
    url: ticketUrl(ticket.type, ticket.id),
  });

  // "[ISS-00001]" is what inbound email reads to thread a reply.
  const tag = `[${ticket.number}]`;
  let subject = oneLine(rendered.subject);
  if (subject.startsWith(tag)) subject = subject.slice(tag.length).trim();
  if (eventType.endsWith('.internal_comment')) subject = `${INTERNAL_SUBJECT_MARKER} ${subject}`;
  subject = `${tag} ${subject}`;

  return {
    subject,
    text: rendered.text,
    html: wrapHtml(rendered.htmlBody, ticketUrl(ticket.type, ticket.id), translate(language, 'email', 'viewTicket', { number: ticket.number })),
    replyTo: context.replyTo,
    entityType: ticket.type,
    entityId: ticket.id,
    metadata: { ...metadata, ticketNumber: ticket.number },
  };
}

// ============================================
// DELIVERY
// ============================================

interface SendOutcome {
  ok: boolean;
  recipient: string;
  error?: string;
  /** Worth another attempt (a configuration problem is not). */
  retry?: boolean;
}

async function sendEmail(user: Recipient, message: Message): Promise<SendOutcome> {
  if (!emailService.isReady()) {
    return { ok: false, recipient: user.email, error: 'Email service not configured' };
  }
  const sent = await emailService.sendNotificationEmail(
    user.email,
    message.subject,
    message.html,
    `${message.text}\n\n${ticketUrl(message.entityType, message.entityId ?? undefined)}`,
    // Asks auto-responders not to answer, which would otherwise come back as comments.
    { replyTo: message.replyTo, headers: { 'Auto-Submitted': 'auto-generated' } }
  );
  return sent
    ? { ok: true, recipient: user.email }
    : { ok: false, recipient: user.email, error: 'Failed to send email', retry: true };
}

/** A setting of the first active Slack channel that has it (default channels first). */
function slackSetting(channels: ChannelRow[], key: 'botToken' | 'webhookUrl'): string | undefined {
  return channels
    .filter((c) => c.type === 'slack' && c.is_active)
    .map((c) => c.config?.[key])
    .find((v): v is string => typeof v === 'string' && v !== '');
}

/** With a bot token, a direct message to the recipient. */
async function sendSlack(user: Recipient, message: Message, token: string): Promise<SendOutcome> {
  try {
    const slack = new WebClient(token);
    const userId = user.slack_user_id
      || (await slack.users.lookupByEmail({ email: user.email })).user?.id;
    if (!userId) return { ok: false, recipient: user.email, error: 'No Slack user for this email' };
    await slack.chat.postMessage({
      channel: userId,
      text: `*${escapeSlack(message.subject)}*\n${escapeSlack(message.text)}`,
    });
    return { ok: true, recipient: userId };
  } catch (err) {
    const error = err instanceof Error ? err.message : 'Unknown Slack error';
    return { ok: false, recipient: user.email, error, retry: !error.includes('users_not_found') };
  }
}

const HEADLINES: Record<string, string> = {
  created: 'was created',
  submitted: 'was submitted',
  assigned: 'was assigned',
  commented: 'has a new comment',
  internal_comment: 'has a new internal note',
  resolved: 'was resolved',
  closed: 'was closed',
  completed: 'was completed',
  cancelled: 'was cancelled',
  reopened: 'was reopened',
  approved: 'was approved',
  rejected: 'was rejected',
  pending: 'needs approval',
};

/**
 * What an incoming webhook may post. It goes to a shared channel that a
 * requester can be in, so it never carries a message body or comment.
 */
function sharedHeadline(eventType: string, items: Item[], language: Language): string {
  const say = sayIn(language);
  const [{ ticket }] = items;
  if (items.length > 1) {
    const phrase = (SUMMARY_PHRASES[eventType] ?? `${ticket.type}s updated`).replace(' to you', '');
    return `${items.length} ${say(phrase)}`;
  }
  const action = HEADLINES[eventType.slice(eventType.indexOf('.') + 1)] ?? 'was updated';
  return `[${ticket.number}] ${oneLine(ticket.title)} ${say(action)}`;
}

export async function processTicketEvent(
  job: TicketEventJob,
  attempt = 1
): Promise<{ recipients: number; inApp: number; email: number; slack: number }> {
  const schema = tenantService.getSchemaName(job.tenantSlug);
  const results = { recipients: 0, inApp: 0, email: 0, slack: 0 };
  const recipients = await resolveRecipients(schema, job);
  if (recipients.length === 0) return results;

  const userIds = unique(recipients.map((r) => r.user.id));
  const channels: ChannelRow[] = (await pool.query(
    `SELECT id, type, config, is_default, is_active FROM ${schema}.notification_channels
     WHERE type IN ('in_app', 'email', 'slack') ORDER BY is_default DESC, created_at`
  )).rows;
  const preferences: Preference[] = (await pool.query(
    `SELECT user_id, event_type, channel_id, enabled FROM ${schema}.notification_preferences
     WHERE user_id = ANY($1::uuid[])`,
    [userIds]
  )).rows;
  const templates = new Map<string, TicketTemplate>(
    (await pool.query(
      `SELECT event_type, channel_type, subject, body_template FROM ${schema}.notification_templates
       WHERE is_active = true`
    )).rows.map((t) => [
      `${t.event_type}|${t.channel_type}`,
      { subject: t.subject || TICKET_TEMPLATES[t.event_type]?.subject || '{{ticket_number}}', body: t.body_template },
    ])
  );
  const actorName: string = job.actorId
    ? (await pool.query(`SELECT name FROM ${schema}.users WHERE id = $1`, [job.actorId])).rows[0]?.name ?? 'Someone'
    : 'Someone';
  // Replies go to the tenant's inbound address, where they become comments.
  const replyTo: string | undefined = (await pool.query(
    `SELECT email_address FROM ${schema}.email_configs WHERE is_active = true ORDER BY created_at LIMIT 1`
  )).rows[0]?.email_address;
  const delivered = new Set<string>(
    (await pool.query(
      `SELECT metadata->>'userId' AS user_id, notification_type, channel
       FROM ${schema}.notification_deliveries
       WHERE metadata->>'eventId' = $1 AND status = 'sent'`,
      [job.eventId]
    )).rows.map((d) => `${d.user_id}|${d.notification_type}|${d.channel}`)
  );

  const failures: string[] = [];
  const botToken = slackSetting(channels, 'botToken');
  const webhookUrl = slackSetting(channels, 'webhookUrl') ?? config.slack.defaultWebhookUrl;

  async function record(
    notificationId: string | null,
    channel: 'email' | 'slack',
    userId: string,
    eventType: string,
    subject: string,
    outcome: SendOutcome
  ): Promise<void> {
    await pool.query(
      `INSERT INTO ${schema}.notification_deliveries
         (notification_id, channel, recipient, notification_type, status, attempts,
          last_attempt_at, delivered_at, error_message, metadata)
       VALUES ($1, $2, $3, $4, $5::varchar, $6, NOW(), CASE WHEN $5::varchar = 'sent' THEN NOW() END, $7, $8)`,
      [
        notificationId, channel, outcome.recipient, eventType, outcome.ok ? 'sent' : 'failed', attempt,
        outcome.error ?? null, JSON.stringify({ eventId: job.eventId, userId, subject }),
      ]
    );
    if (outcome.ok) results[channel]++;
    else if (outcome.retry) failures.push(`${channel} to ${outcome.recipient}: ${outcome.error}`);
  }

  // Without a bot token, one webhook post per headline names everyone it is for.
  const shared = new Map<string, Array<{ user: Recipient; eventType: string; notificationId: string | null }>>();

  // One webhook channel reads every headline, so they share one language.
  const channelLanguage = sharedLanguage(recipients.map(({ user }) => user.preferred_language));

  for (const { user, eventType, items } of recipients) {
    const enabled = (type: Channel) => channelEnabled(channels, preferences, user.id, eventType, type);
    const language = languageOf(user.preferred_language) ?? DEFAULT_LANGUAGE;
    const context = { actorName, userName: user.name, templates, replyTo, eventId: job.eventId, language };
    results.recipients++;

    try {
      let notificationId: string | null = (await pool.query(
        `SELECT id FROM ${schema}.notifications
         WHERE user_id = $1 AND event_type = $2 AND metadata->>'eventId' = $3`,
        [user.id, eventType, job.eventId]
      )).rows[0]?.id ?? null;

      if (!notificationId && enabled('in_app')) {
        const message = buildMessage(eventType, items, 'in_app', context);
        notificationId = (await pool.query(
          `INSERT INTO ${schema}.notifications
             (user_id, event_type, title, body, entity_type, entity_id, metadata, status, sent_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'sent', NOW()) RETURNING id`,
          [
            user.id, eventType, message.subject.slice(0, 500), message.text,
            message.entityType, message.entityId, JSON.stringify(message.metadata),
          ]
        )).rows[0].id;
        results.inApp++;
      }

      for (const channel of ['email', 'slack'] as const) {
        if (!enabled(channel) || delivered.has(`${user.id}|${eventType}|${channel}`)) continue;
        if (channel === 'slack' && !botToken) {
          if (webhookUrl) {
            const headline = sharedHeadline(eventType, items, channelLanguage);
            shared.set(headline, [...(shared.get(headline) ?? []), { user, eventType, notificationId }]);
          } else {
            await record(notificationId, channel, user.id, eventType, '', {
              ok: false, recipient: user.email, error: 'Slack is not configured',
            });
          }
          continue;
        }
        const message = buildMessage(eventType, items, channel, context);
        const outcome = channel === 'email'
          ? await sendEmail(user, message)
          : await sendSlack(user, message, botToken as string);
        await record(notificationId, channel, user.id, eventType, message.subject, outcome);
      }
    } catch (err) {
      logger.error({ err, tenantSlug: job.tenantSlug, userId: user.id, eventType }, 'Ticket notification failed');
      failures.push(err instanceof Error ? err.message : 'Unknown error');
    }
  }

  for (const [headline, waiting] of shared) {
    const names = waiting.map((w) => w.user.name).join(', ');
    const post = await slackService.send({
      webhookUrl,
      type: 'ticket_notification',
      data: { message: escapeSlack(sayIn(channelLanguage)`${headline} (for ${oneLine(names)})`) },
      language: channelLanguage,
    });
    for (const { user, eventType, notificationId } of waiting) {
      await record(notificationId, 'slack', user.id, eventType, headline, {
        ok: post.success, recipient: 'webhook', error: post.error, retry: !post.success,
      });
    }
  }

  if (failures.length > 0) {
    throw new Error(`${failures.length} ticket notification deliveries failed: ${failures.slice(0, 3).join('; ')}`);
  }
  return results;
}

// ============================================
// WORKER
// ============================================

let worker: Worker<TicketEventJob> | null = null;

/** Start the ticket notification worker once; safe to call repeatedly. */
export function startTicketNotificationWorker(): Worker<TicketEventJob> {
  if (worker) return worker;
  worker = new Worker<TicketEventJob>(
    TICKET_QUEUE_NAME,
    (job: Job<TicketEventJob>) => processTicketEvent(job.data, job.attemptsMade + 1),
    { connection: ticketQueueConnection, concurrency: 5 }
  );
  worker.on('failed', (job, err) => {
    logger.error({ jobId: job?.id, tenantSlug: job?.data.tenantSlug, err }, 'Ticket notification job failed');
    captureJobFailure('job.ticket-notification', job, err);
  });
  worker.on('error', (err) => {
    logger.error({ err }, 'Ticket notification worker error');
  });
  return worker;
}

export async function stopTicketNotificationWorker(): Promise<void> {
  if (worker) {
    await worker.close();
    worker = null;
  }
}
