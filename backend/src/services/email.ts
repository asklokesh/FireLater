import { notificationBaseUrl } from './notification-url.js';
import sgMail from '@sendgrid/mail';
import Handlebars from 'handlebars';
import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';
import { DEFAULT_LANGUAGE, emailStrings, languageOf, textDirection, type Language } from '../i18n/index.js';
import { userLanguageService } from './user-language.js';

// ============================================
// EMAIL SENDING SERVICE
// ============================================
// Handles outbound emails using SendGrid

// Initialize SendGrid if API key is available
if (config.email.sendgridApiKey) {
  sgMail.setApiKey(config.email.sendgridApiKey);
}

// Email templates
const templates = {
  passwordReset: Handlebars.compile(`
<!DOCTYPE html>
<html lang="{{lang}}" dir="{{dir}}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>{{t.resetTitle}}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333; }
    .container { max-width: 600px; margin: 0 auto; padding: 20px; }
    .header { background: #2563eb; color: white; padding: 20px; text-align: center; border-radius: 8px 8px 0 0; }
    .content { background: #f9fafb; padding: 30px; border: 1px solid #e5e7eb; }
    .button { display: inline-block; background: #2563eb; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; margin: 20px 0; }
    .footer { padding: 20px; text-align: center; font-size: 12px; color: #6b7280; }
    .code { background: #e5e7eb; padding: 10px 20px; font-family: monospace; font-size: 18px; border-radius: 4px; display: inline-block; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>{{appName}}</h1>
    </div>
    <div class="content">
      <h2>{{t.resetTitle}}</h2>
      <p>{{t.greeting}}</p>
      <p>{{t.resetIntro}}</p>
      <p style="text-align: center;">
        <a href="{{resetUrl}}" class="button">{{t.resetButton}}</a>
      </p>
      <p>{{t.copyLink}}</p>
      <p style="word-break: break-all;"><a href="{{resetUrl}}">{{resetUrl}}</a></p>
      <p>{{{t.resetExpiry}}}</p>
      <p>{{t.resetIgnore}}</p>
    </div>
    <div class="footer">
      <p>{{t.footer}}</p>
    </div>
  </div>
</body>
</html>
`),

  emailVerification: Handlebars.compile(`
<!DOCTYPE html>
<html lang="{{lang}}" dir="{{dir}}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>{{t.verifyTitle}}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333; }
    .container { max-width: 600px; margin: 0 auto; padding: 20px; }
    .header { background: #059669; color: white; padding: 20px; text-align: center; border-radius: 8px 8px 0 0; }
    .content { background: #f9fafb; padding: 30px; border: 1px solid #e5e7eb; }
    .button { display: inline-block; background: #059669; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; margin: 20px 0; }
    .footer { padding: 20px; text-align: center; font-size: 12px; color: #6b7280; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>{{appName}}</h1>
    </div>
    <div class="content">
      <h2>{{t.verifyTitle}}</h2>
      <p>{{t.greeting}}</p>
      <p>{{t.verifyIntro}}</p>
      <p style="text-align: center;">
        <a href="{{verifyUrl}}" class="button">{{t.verifyButton}}</a>
      </p>
      <p>{{t.copyLink}}</p>
      <p style="word-break: break-all;"><a href="{{verifyUrl}}">{{verifyUrl}}</a></p>
      <p>{{{t.verifyExpiry}}}</p>
      <p>{{t.verifyIgnore}}</p>
    </div>
    <div class="footer">
      <p>{{t.footer}}</p>
    </div>
  </div>
</body>
</html>
`),

  issueCreated: Handlebars.compile(`
<!DOCTYPE html>
<html lang="{{lang}}" dir="{{dir}}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>{{t.issueCreatedTitle}}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333; }
    .container { max-width: 600px; margin: 0 auto; padding: 20px; }
    .header { background: #7c3aed; color: white; padding: 20px; text-align: center; border-radius: 8px 8px 0 0; }
    .content { background: #f9fafb; padding: 30px; border: 1px solid #e5e7eb; }
    .button { display: inline-block; background: #7c3aed; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; margin: 20px 0; }
    .footer { padding: 20px; text-align: center; font-size: 12px; color: #6b7280; }
    .issue-info { background: white; padding: 15px; border-radius: 6px; margin: 15px 0; border-left: 4px solid #7c3aed; }
    .label { color: #6b7280; font-size: 12px; text-transform: uppercase; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>{{appName}}</h1>
    </div>
    <div class="content">
      <h2>{{t.issueCreatedTitle}}</h2>
      <div class="issue-info">
        <p class="label">{{t.fieldTitle}}</p>
        <p><strong>{{title}}</strong></p>
        <p class="label">{{t.fieldPriority}}</p>
        <p>{{priority}}</p>
        <p class="label">{{t.fieldStatus}}</p>
        <p>{{status}}</p>
      </div>
      <p style="text-align: center;">
        <a href="{{issueUrl}}" class="button">{{t.viewIssue}}</a>
      </p>
    </div>
    <div class="footer">
      <p>{{t.replyToComment}}</p>
    </div>
  </div>
</body>
</html>
`),

  issueUpdated: Handlebars.compile(`
<!DOCTYPE html>
<html lang="{{lang}}" dir="{{dir}}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>{{t.issueUpdatedTitle}}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333; }
    .container { max-width: 600px; margin: 0 auto; padding: 20px; }
    .header { background: #0891b2; color: white; padding: 20px; text-align: center; border-radius: 8px 8px 0 0; }
    .content { background: #f9fafb; padding: 30px; border: 1px solid #e5e7eb; }
    .button { display: inline-block; background: #0891b2; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; margin: 20px 0; }
    .footer { padding: 20px; text-align: center; font-size: 12px; color: #6b7280; }
    .changes { background: white; padding: 15px; border-radius: 6px; margin: 15px 0; }
    .change-item { padding: 8px 0; border-bottom: 1px solid #e5e7eb; }
    .change-item:last-child { border-bottom: none; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>{{appName}}</h1>
    </div>
    <div class="content">
      <h2>{{t.issueUpdatedTitle}}</h2>
      <p><strong>{{title}}</strong></p>
      <div class="changes">
        <h3>{{t.changesMade}}</h3>
        {{#each changes}}
        <div class="change-item">
          <strong>{{field}}</strong>: {{from}} → {{to}}
        </div>
        {{/each}}
      </div>
      {{#if comment}}
      <div class="changes">
        <h3>{{t.commentAdded}}</h3>
        <p>{{comment}}</p>
      </div>
      {{/if}}
      <p style="text-align: center;">
        <a href="{{issueUrl}}" class="button">{{t.viewIssue}}</a>
      </p>
    </div>
    <div class="footer">
      <p>{{t.replyToComment}}</p>
    </div>
  </div>
</body>
</html>
`),

  changeApprovalRequired: Handlebars.compile(`
<!DOCTYPE html>
<html lang="{{lang}}" dir="{{dir}}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>{{t.approvalTitle}}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333; }
    .container { max-width: 600px; margin: 0 auto; padding: 20px; }
    .header { background: #dc2626; color: white; padding: 20px; text-align: center; border-radius: 8px 8px 0 0; }
    .content { background: #f9fafb; padding: 30px; border: 1px solid #e5e7eb; }
    .button { display: inline-block; background: #dc2626; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; margin: 10px 5px; }
    .button-approve { background: #059669; }
    .footer { padding: 20px; text-align: center; font-size: 12px; color: #6b7280; }
    .change-info { background: white; padding: 15px; border-radius: 6px; margin: 15px 0; border-left: 4px solid #dc2626; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>{{appName}}</h1>
    </div>
    <div class="content">
      <h2>{{t.approvalTitle}}</h2>
      <div class="change-info">
        <p><strong>{{title}}</strong></p>
        <p><strong>{{t.labelType}}</strong> {{changeType}}</p>
        <p><strong>{{t.labelRisk}}</strong> {{riskLevel}}</p>
        <p><strong>{{t.labelScheduled}}</strong> {{scheduledAt}}</p>
        <p><strong>{{t.labelRequestedBy}}</strong> {{requestedBy}}</p>
      </div>
      <p>{{summary}}</p>
      <p style="text-align: center;">
        <a href="{{changeUrl}}" class="button">{{t.reviewChange}}</a>
      </p>
    </div>
    <div class="footer">
      <p>{{t.approvalNeeded}}</p>
    </div>
  </div>
</body>
</html>
`),

  onCallNotification: Handlebars.compile(`
<!DOCTYPE html>
<html lang="{{lang}}" dir="{{dir}}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>{{t.onCallHeading}}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333; }
    .container { max-width: 600px; margin: 0 auto; padding: 20px; }
    .header { background: #ea580c; color: white; padding: 20px; text-align: center; border-radius: 8px 8px 0 0; }
    .content { background: #f9fafb; padding: 30px; border: 1px solid #e5e7eb; }
    .button { display: inline-block; background: #ea580c; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; margin: 20px 0; }
    .footer { padding: 20px; text-align: center; font-size: 12px; color: #6b7280; }
    .alert { background: #fef2f2; border: 1px solid #fecaca; padding: 15px; border-radius: 6px; margin: 15px 0; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>{{t.onCallHeading}}</h1>
    </div>
    <div class="content">
      <div class="alert">
        <h2>{{alertType}}</h2>
        <p><strong>{{message}}</strong></p>
      </div>
      <p><strong>{{t.labelApplication}}</strong> {{applicationName}}</p>
      <p><strong>{{t.labelSeverity}}</strong> {{severity}}</p>
      <p><strong>{{t.labelTime}}</strong> {{timestamp}}</p>
      <p style="text-align: center;">
        <a href="{{issueUrl}}" class="button">{{t.respondNow}}</a>
      </p>
    </div>
    <div class="footer">
      <p>{{t.onCallReason}}</p>
    </div>
  </div>
</body>
</html>
`),
};

export interface EmailOptions {
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
  attachments?: Array<{
    filename: string;
    content: string | Buffer;
    contentType?: string;
  }>;
  headers?: Record<string, string>;
}

class EmailService {
  private isConfigured: boolean;
  private fromEmail: string;
  private fromName: string;
  private appName: string = 'FireLater';

  constructor() {
    this.isConfigured = !!(config.email.sendgridApiKey && config.email.from);
    this.fromEmail = config.email.from || 'noreply@firelater.io';
    this.fromName = config.email.fromName || 'FireLater';
  }

  private get frontendUrl(): string {
    return notificationBaseUrl('http://localhost:3000');
  }

  private async send(options: EmailOptions): Promise<boolean> {
    if (!this.isConfigured) {
      logger.warn({
        to: options.to,
        subject: options.subject,
        mode: 'development',
      }, 'Email not sent - SendGrid not configured');
      return false;
    }

    try {
      await sgMail.send({
        to: options.to,
        from: {
          email: this.fromEmail,
          name: this.fromName,
        },
        subject: options.subject,
        html: options.html,
        text: options.text,
        replyTo: options.replyTo,
        ...(options.headers ? { headers: options.headers } : {}),
        attachments: options.attachments?.map(a => ({
          filename: a.filename,
          content: typeof a.content === 'string' ? a.content : a.content.toString('base64'),
          type: a.contentType,
          disposition: 'attachment',
        })),
      });

      logger.info({ to: options.to, subject: options.subject }, 'Email sent successfully');
      return true;
    } catch (error) {
      logger.error({ error, to: options.to, subject: options.subject }, 'Failed to send email');
      return false;
    }
  }

  /** Template strings in the recipient's saved language (English when they have none). */
  private async localize(tenantSlug: string, email: string, params: Record<string, string>) {
    const language: Language = languageOf(await userLanguageService.forEmail(tenantSlug, email)) ?? DEFAULT_LANGUAGE;
    return {
      lang: language,
      dir: textDirection(language),
      t: emailStrings(language, { appName: this.appName, ...params }),
    };
  }

  async sendPasswordResetEmail(
    email: string,
    name: string,
    token: string,
    tenantSlug: string
  ): Promise<boolean> {
    const resetUrl = `${this.frontendUrl}/reset-password?token=${token}&tenant=${tenantSlug}`;

    const l10n = await this.localize(tenantSlug, email, { name: name || 'User', url: resetUrl });
    const html = templates.passwordReset({
      ...l10n,
      appName: this.appName,
      name: name || 'User',
      resetUrl,
    });

    return this.send({
      to: email,
      subject: l10n.t.resetSubject,
      html,
      text: l10n.t.resetText,
    });
  }

  async sendVerificationEmail(
    email: string,
    name: string,
    token: string,
    tenantSlug: string
  ): Promise<boolean> {
    const verifyUrl = `${this.frontendUrl}/verify-email?token=${token}&tenant=${tenantSlug}`;

    const l10n = await this.localize(tenantSlug, email, { name: name || 'User', url: verifyUrl });
    const html = templates.emailVerification({
      ...l10n,
      appName: this.appName,
      name: name || 'User',
      verifyUrl,
    });

    return this.send({
      to: email,
      subject: l10n.t.verifySubject,
      html,
      text: l10n.t.verifyText,
    });
  }

  async sendIssueCreatedEmail(
    email: string,
    data: {
      issueNumber: string;
      title: string;
      priority: string;
      status: string;
      tenantSlug: string;
    }
  ): Promise<boolean> {
    const issueUrl = `${this.frontendUrl}/issues/${data.issueNumber}?tenant=${data.tenantSlug}`;

    const l10n = await this.localize(data.tenantSlug, email, { issueNumber: data.issueNumber, title: data.title, url: issueUrl });
    const html = templates.issueCreated({
      ...l10n,
      appName: this.appName,
      issueNumber: data.issueNumber,
      title: data.title,
      priority: data.priority,
      status: data.status,
      issueUrl,
    });

    return this.send({
      to: email,
      subject: `[${data.issueNumber}] ${data.title}`,
      html,
      text: l10n.t.issueCreatedText,
    });
  }

  async sendIssueUpdatedEmail(
    email: string,
    data: {
      issueNumber: string;
      title: string;
      changes: Array<{ field: string; from: string; to: string }>;
      comment?: string;
      tenantSlug: string;
    }
  ): Promise<boolean> {
    const issueUrl = `${this.frontendUrl}/issues/${data.issueNumber}?tenant=${data.tenantSlug}`;

    const changesText = data.changes.map(c => `${c.field}: ${c.from} -> ${c.to}`).join(', ');
    const l10n = await this.localize(data.tenantSlug, email, {
      issueNumber: data.issueNumber, title: data.title, changes: changesText, url: issueUrl,
    });
    const html = templates.issueUpdated({
      ...l10n,
      appName: this.appName,
      issueNumber: data.issueNumber,
      title: data.title,
      changes: data.changes,
      comment: data.comment,
      issueUrl,
    });

    return this.send({
      to: email,
      subject: l10n.t.issueUpdatedSubject,
      html,
      text: l10n.t.issueUpdatedText,
    });
  }

  async sendChangeApprovalEmail(
    email: string,
    data: {
      changeNumber: string;
      title: string;
      changeType: string;
      riskLevel: string;
      scheduledAt: string;
      requestedBy: string;
      summary: string;
      tenantSlug: string;
    }
  ): Promise<boolean> {
    const changeUrl = `${this.frontendUrl}/changes/${data.changeNumber}?tenant=${data.tenantSlug}`;

    const l10n = await this.localize(data.tenantSlug, email, {
      changeNumber: data.changeNumber, title: data.title, riskLevel: data.riskLevel, url: changeUrl,
    });
    const html = templates.changeApprovalRequired({
      ...l10n,
      appName: this.appName,
      ...data,
      changeUrl,
    });

    return this.send({
      to: email,
      subject: l10n.t.approvalSubject,
      html,
      text: l10n.t.approvalText,
    });
  }

  async sendOnCallAlert(
    email: string,
    data: {
      alertType: string;
      message: string;
      applicationName: string;
      severity: string;
      timestamp: string;
      scheduleName: string;
      issueNumber?: string;
      tenantSlug: string;
    }
  ): Promise<boolean> {
    const issueUrl = data.issueNumber
      ? `${this.frontendUrl}/issues/${data.issueNumber}?tenant=${data.tenantSlug}`
      : `${this.frontendUrl}/issues?tenant=${data.tenantSlug}`;

    const l10n = await this.localize(data.tenantSlug, email, {
      alertType: data.alertType, applicationName: data.applicationName, message: data.message,
      severity: data.severity, scheduleName: data.scheduleName, url: issueUrl,
    });
    const html = templates.onCallNotification({
      ...l10n,
      appName: this.appName,
      ...data,
      issueUrl,
    });

    return this.send({
      to: email,
      subject: l10n.t.onCallSubject,
      html,
      text: l10n.t.onCallText,
    });
  }

  async sendBulkEmail(
    recipients: string[],
    subject: string,
    html: string,
    text?: string
  ): Promise<{ success: number; failed: number }> {
    let success = 0;
    let failed = 0;

    // Send in batches of 100 to avoid rate limits
    const batchSize = 100;
    for (let i = 0; i < recipients.length; i += batchSize) {
      const batch = recipients.slice(i, i + batchSize);

      const results = await Promise.allSettled(
        batch.map(email => this.send({ to: email, subject, html, text }))
      );

      for (const result of results) {
        if (result.status === 'fulfilled' && result.value) {
          success++;
        } else {
          failed++;
        }
      }
    }

    return { success, failed };
  }

  isReady(): boolean {
    return this.isConfigured;
  }

  // Public method for sending notification emails
  async sendNotificationEmail(
    to: string,
    subject: string,
    htmlBody: string,
    textBody?: string,
    options: { replyTo?: string; headers?: Record<string, string> } = {}
  ): Promise<boolean> {
    return this.send({
      to,
      subject,
      html: htmlBody,
      text: textBody,
      ...options,
    });
  }
}

export const emailService = new EmailService();
