import { requirePermission } from '../middleware/auth.js';
import { FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import { authenticateSendGrid, inboundSecret, matchesSecret, verifyMailgun } from '../middleware/inboundEmail.js';
import { redis } from '../config/redis.js';
import { emailInboundService, InboundEmail } from '../services/email-inbound.js';
import { validate } from '../middleware/validation.js';
import {
  emailConfigSchema,
  genericInboundSchema,
  mailgunInboundSchema,
  sendgridInboundSchema,
  updateEmailConfigSchema,
  type EmailConfigInput,
  type GenericInboundInput,
  type UpdateEmailConfigInput,
} from '../schemas/email.js';

// ============================================
// EMAIL WEBHOOK & CONFIGURATION ROUTES
// ============================================

// Schemas


// SendGrid inbound parse webhook format

// Mailgun inbound webhook format

// Generic inbound email format (for testing or custom integrations)

// ============================================
// WEBHOOK SIGNATURE VERIFICATION
// ============================================

export default async function emailRoutes(fastify: FastifyInstance) {
  await fastify.register(multipart, {
    attachFieldsToBody: 'keyValues', limits: { fields: 80, fieldSize: 2 * 1024 * 1024, files: 10, parts: 90 },
    async onFile(part) { part.file.resume(); },
  });
  fastify.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) =>
    done(null, Object.fromEntries(new URLSearchParams(String(body)))));

  // ============================================
  // WEBHOOK ENDPOINTS (Public - no auth required)
  // ============================================

  // SendGrid inbound parse webhook
  fastify.post('/webhook/sendgrid/:tenantSlug', {
    preParsing: authenticateSendGrid,
  }, async (request, reply) => {
    const { tenantSlug } = request.params as { tenantSlug: string };

    try {
      // SendGrid sends form-encoded data
      const body = request.body as Record<string, string>;

      const parsed = sendgridInboundSchema.parse(body);

      // Parse envelope to get actual recipient
      let toAddress = parsed.to;
      if (parsed.envelope) {
        try {
          const envelope = JSON.parse(parsed.envelope);
          toAddress = envelope.to?.[0] || parsed.to;
        } catch {
          // Use parsed.to
        }
      }

      const email: InboundEmail = {
        from: parsed.from,
        to: toAddress,
        subject: parsed.subject || 'No Subject',
        textBody: parsed.text,
        htmlBody: parsed.html,
      };

      const result = await emailInboundService.processInboundEmail(tenantSlug, email, toAddress);

      return reply.send(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to process email';
      return reply.code(400).send({ error: message });
    }
  });

  // Mailgun inbound webhook
  fastify.post('/webhook/mailgun/:tenantSlug', async (request, reply) => {
    const { tenantSlug } = request.params as { tenantSlug: string };

    try {
      const body = request.body as Record<string, string>;
      const parsed = mailgunInboundSchema.parse(body);

      // Verify Mailgun webhook signature if credentials provided
      if (!verifyMailgun(tenantSlug, parsed.timestamp, parsed.token, parsed.signature)) {
        return reply.code(401).send({ error: 'Invalid webhook signature' });
      }
      const nonce = `email:mailgun:${tenantSlug}:${parsed.signature}`;
      const claim = await redis.set(nonce, 'processing', 'EX', 600, 'NX');
      if (!claim) {
        const handled = await redis.get(nonce);
        return handled === 'done' ? reply.send({ duplicate: true }) : reply.code(409).send({ error: 'Delivery is being processed' });
      }

      const email: InboundEmail = {
        from: parsed.sender,
        to: parsed.recipient,
        subject: parsed.subject || 'No Subject',
        textBody: parsed['body-plain'],
        htmlBody: parsed['body-html'],
        messageId: parsed['Message-Id'],
        inReplyTo: parsed['In-Reply-To'],
        references: parsed.References ? parsed.References.split(/\s+/) : undefined,
      };

      try {
        const result = await emailInboundService.processInboundEmail(tenantSlug, email, parsed.recipient);
        await redis.set(nonce, 'done', 'EX', 600);
        return reply.send(result);
      } catch (error) {
        await redis.del(nonce);
        throw error;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to process email';
      return reply.code(400).send({ error: message });
    }
  });

  // Generic/test inbound webhook (useful for testing)
  fastify.post('/webhook/inbound/:tenantSlug', {
    onRequest: async (request, reply) => {
      const { tenantSlug } = request.params as { tenantSlug: string };
      if (!matchesSecret(request.headers['x-inbound-webhook-secret'], inboundSecret('INBOUND_WEBHOOK_SECRET', tenantSlug))) {
        return reply.code(401).send({ error: 'Invalid webhook credential' });
      }
    },
    preHandler: [validate({ body: genericInboundSchema })],
  }, async (request, reply) => {
    const { tenantSlug } = request.params as { tenantSlug: string };

    try {
      const parsed = request.body as GenericInboundInput;

      const email: InboundEmail = {
        from: parsed.from,
        fromName: parsed.fromName,
        to: parsed.to,
        subject: parsed.subject,
        textBody: parsed.textBody,
        htmlBody: parsed.htmlBody,
        messageId: parsed.messageId,
        inReplyTo: parsed.inReplyTo,
        references: parsed.references,
      };

      const result = await emailInboundService.processInboundEmail(tenantSlug, email, parsed.to);

      return reply.send(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to process email';
      return reply.code(400).send({ error: message });
    }
  });

  // ============================================
  // CONFIGURATION ENDPOINTS (Authenticated)
  // ============================================

  // Require authentication for config management
  // List email configurations
  fastify.get('/configs', { preHandler: [requirePermission('settings:read')] }, async (request, _reply) => {
    const { tenantSlug } = request.user;

    const configs = await emailInboundService.listEmailConfigs(tenantSlug);

    return { data: configs };
  });

  // Get single email configuration
  fastify.get('/configs/:id', { preHandler: [requirePermission('settings:read')] }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as { id: string };

    const config = await emailInboundService.getEmailConfigById(tenantSlug, id);

    if (!config) {
      return reply.code(404).send({ error: 'Email configuration not found' });
    }

    return { data: config };
  });

  // Create email configuration
  fastify.post('/configs', {
    preHandler: [requirePermission('settings:update'), validate({ body: emailConfigSchema })],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const body = request.body as EmailConfigInput;

    try {
      const config = await emailInboundService.createEmailConfig(tenantSlug, body);
      return reply.code(201).send({ data: config });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to create email configuration';
      return reply.code(400).send({ error: message });
    }
  });

  // Update email configuration
  fastify.patch('/configs/:id', {
    preHandler: [requirePermission('settings:update'), validate({ body: updateEmailConfigSchema })],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as { id: string };
    const body = request.body as UpdateEmailConfigInput;

    try {
      const config = await emailInboundService.updateEmailConfig(tenantSlug, id, body);

      if (!config) {
        return reply.code(404).send({ error: 'Email configuration not found' });
      }

      return { data: config };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to update email configuration';
      return reply.code(400).send({ error: message });
    }
  });

  // Delete email configuration
  fastify.delete('/configs/:id', { preHandler: [requirePermission('settings:update')] }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as { id: string };

    try {
      const deleted = await emailInboundService.deleteEmailConfig(tenantSlug, id);

      if (!deleted) {
        return reply.code(404).send({ error: 'Email configuration not found' });
      }

      return reply.code(204).send();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to delete email configuration';
      return reply.code(400).send({ error: message });
    }
  });

  // Get email logs
  fastify.get('/logs', { preHandler: [requirePermission('settings:read')] }, async (request, _reply) => {
    const { tenantSlug } = request.user;
    const query = request.query as {
      configId?: string;
      action?: string;
      success?: string;
      page?: string;
      limit?: string;
    };

    const result = await emailInboundService.getEmailLogs(tenantSlug, {
      configId: query.configId,
      action: query.action,
      success: query.success ? query.success === 'true' : undefined,
      page: query.page ? parseInt(query.page) : 1,
      limit: query.limit ? parseInt(query.limit) : 50,
    });

    return {
      data: result.logs,
      meta: {
        total: result.total,
        page: query.page ? parseInt(query.page) : 1,
        limit: query.limit ? parseInt(query.limit) : 50,
      },
    };
  });

  // Test webhook endpoint (for verifying setup)
  fastify.post('/test', { preHandler: [requirePermission('settings:update')] }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const body = request.body as { to: string; subject?: string; body?: string };

    if (!body.to) {
      return reply.code(400).send({ error: 'Email address (to) is required' });
    }

    const testEmail: InboundEmail = {
      from: 'test@example.com',
      fromName: 'Test User',
      to: body.to,
      subject: body.subject || 'Test Email',
      textBody: body.body || 'This is a test email to verify the email-to-ticket integration.',
    };

    const result = await emailInboundService.processInboundEmail(tenantSlug, testEmail, body.to);

    return result;
  });

  // Get webhook URLs for setup instructions
  fastify.get('/webhook-urls', { preHandler: [requirePermission('settings:read')] }, async (request, _reply) => {
    const { tenantSlug } = request.user;
    const baseUrl = process.env.API_URL || `${request.protocol}://${request.hostname}`;

    return {
      data: {
        sendgrid: `${baseUrl}/v1/email/webhook/sendgrid/${tenantSlug}`,
        mailgun: `${baseUrl}/v1/email/webhook/mailgun/${tenantSlug}`,
        generic: `${baseUrl}/v1/email/webhook/inbound/${tenantSlug}`,
        instructions: {
          sendgrid: 'Configure SendGrid Inbound Parse to point to the SendGrid webhook URL. Enable text and html body fields.',
          mailgun: 'Configure Mailgun Routes to forward to the Mailgun webhook URL. Set up a receiving route matching your support email.',
          generic: 'Use the generic endpoint for testing or custom email integrations. Send POST requests with JSON body.',
        },
      },
    };
  });
}
