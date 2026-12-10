import { FastifyInstance } from 'fastify';
import { slaService } from '../services/sla.js';
import { slaCalendarService, type SlaCalendarInput } from '../services/sla-calendars.js';
import { validateDate, validateDateRange } from '../utils/validation.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { validate } from '../middleware/validation.js';
import {
  slaPolicySchema,
  slaTargetSchema,
  updateSlaPolicySchema,
  updateSlaTargetSchema,
  slaCalendarSchema,
  updateSlaCalendarSchema,
  slaHolidaySchema,
  updateSlaHolidaySchema,
  slaHolidayParamsSchema,
  type SlaHolidayInput,
  type UpdateSlaHolidayInput,
  type SlaPolicyInput,
  type SlaTargetInput,
  type UpdateSlaPolicyInput,
  type UpdateSlaTargetInput,
} from '../schemas/sla.js';

// ============================================
// SCHEMAS
// ============================================





// ============================================
// ROUTES
// ============================================

export default async function slaRoutes(fastify: FastifyInstance) {
  // Changing policies, targets, calendars or holidays; reading them only needs sign-in.
  const administer = requirePermission('settings:update');

  // ----------------------------------------
  // LIST SLA POLICIES
  // ----------------------------------------
  fastify.get('/policies', {
    preHandler: [authenticate],
  }, async (request, _reply) => {
    const { tenantSlug } = request.user;
    const query = request.query as { entityType?: string; isActive?: string };

    const policies = await slaService.listSlaPolicies(tenantSlug, {
      entityType: query.entityType,
      isActive: query.isActive === 'true' ? true : query.isActive === 'false' ? false : undefined,
    });

    return { data: policies };
  });

  // ----------------------------------------
  // GET SLA POLICY BY ID
  // ----------------------------------------
  fastify.get('/policies/:id', {
    preHandler: [authenticate],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as { id: string };

    const policy = await slaService.getSlaPolicy(tenantSlug, id);

    if (!policy) {
      return reply.code(404).send({ error: 'SLA policy not found' });
    }

    return { data: policy };
  });

  // ----------------------------------------
  // CREATE SLA POLICY
  // ----------------------------------------
  fastify.post('/policies', {
    preHandler: [administer, validate({ body: slaPolicySchema })],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const body = request.body as SlaPolicyInput;

    try {
      const policy = await slaService.createSlaPolicy(tenantSlug, body);
      return reply.code(201).send({ data: policy });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to create policy';
      return reply.code(400).send({ error: message });
    }
  });

  // ----------------------------------------
  // UPDATE SLA POLICY
  // ----------------------------------------
  fastify.patch('/policies/:id', {
    preHandler: [administer, validate({ body: updateSlaPolicySchema })],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as { id: string };
    const body = request.body as UpdateSlaPolicyInput;

    try {
      const policy = await slaService.updateSlaPolicy(tenantSlug, id, body);

      if (!policy) {
        return reply.code(404).send({ error: 'SLA policy not found' });
      }

      return { data: policy };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to update policy';
      return reply.code(400).send({ error: message });
    }
  });

  // ----------------------------------------
  // DELETE SLA POLICY
  // ----------------------------------------
  fastify.delete('/policies/:id', {
    preHandler: [administer],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as { id: string };

    try {
      const deleted = await slaService.deleteSlaPolicy(tenantSlug, id);

      if (!deleted) {
        return reply.code(404).send({ error: 'SLA policy not found or is default' });
      }

      return reply.code(204).send();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to delete policy';
      return reply.code(400).send({ error: message });
    }
  });

  // ----------------------------------------
  // CREATE SLA TARGET
  // ----------------------------------------
  fastify.post('/policies/:policyId/targets', {
    preHandler: [administer, validate({ body: slaTargetSchema })],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { policyId } = request.params as { policyId: string };
    const body = request.body as SlaTargetInput;

    try {
      const target = await slaService.createSlaTarget(tenantSlug, policyId, body);
      return reply.code(201).send({ data: target });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to create target';
      return reply.code(400).send({ error: message });
    }
  });

  // ----------------------------------------
  // UPDATE SLA TARGET
  // ----------------------------------------
  fastify.patch('/targets/:id', {
    preHandler: [administer, validate({ body: updateSlaTargetSchema })],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as { id: string };
    const body = request.body as UpdateSlaTargetInput;

    const target = await slaService.updateSlaTarget(tenantSlug, id, body);

    if (!target) {
      return reply.code(404).send({ error: 'SLA target not found' });
    }

    return { data: target };
  });

  // ----------------------------------------
  // DELETE SLA TARGET
  // ----------------------------------------
  fastify.delete('/targets/:id', {
    preHandler: [administer],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as { id: string };

    const deleted = await slaService.deleteSlaTarget(tenantSlug, id);

    if (!deleted) {
      return reply.code(404).send({ error: 'SLA target not found' });
    }

    return reply.code(204).send();
  });

  // ----------------------------------------
  // GET SLA STATISTICS
  // ----------------------------------------
  fastify.get('/stats', {
    preHandler: [authenticate],
  }, async (request, _reply) => {
    const { tenantSlug } = request.user;
    const query = request.query as {
      entityType?: 'issue' | 'problem';
      startDate?: string;
      endDate?: string;
    };

    let dateRange: { start: Date; end: Date } | undefined;
    if (query.startDate && query.endDate) {
      // Validate date parameters
      const startDate = validateDate(query.startDate, 'startDate');
      const endDate = validateDate(query.endDate, 'endDate');

      if (startDate && endDate) {
        validateDateRange(startDate, endDate, 365);
        dateRange = {
          start: startDate,
          end: endDate,
        };
      }
    }

    const stats = await slaService.getSlaStats(
      tenantSlug,
      query.entityType || 'issue',
      dateRange
    );

    return { data: stats };
  });

  // ----------------------------------------
  // GET DEFAULT SLA CONFIG (for display)
  // ----------------------------------------
  fastify.get('/config', {
    preHandler: [authenticate],
  }, async (request, _reply) => {
    const { tenantSlug } = request.user;
    const query = request.query as { entityType?: 'issue' | 'problem' };

    const config = await slaService.getSlaConfigFromDb(
      tenantSlug,
      query.entityType || 'issue'
    );

    return { data: config };
  });

  // ----------------------------------------
  // BUSINESS CALENDARS AND HOLIDAYS
  // Guarded like the policy routes above.
  // ----------------------------------------
  fastify.get('/calendars', {
    preHandler: [authenticate],
  }, async (request) => {
    return { data: await slaCalendarService.listCalendars(request.user.tenantSlug) };
  });

  fastify.get('/calendars/:id', {
    preHandler: [authenticate],
  }, async (request) => {
    const { id } = request.params as { id: string };
    return { data: await slaCalendarService.getCalendar(request.user.tenantSlug, id) };
  });

  fastify.post('/calendars', {
    preHandler: [administer, validate({ body: slaCalendarSchema })],
  }, async (request, reply) => {
    const calendar = await slaCalendarService.createCalendar(
      request.user.tenantSlug, request.body as SlaCalendarInput
    );
    return reply.code(201).send({ data: calendar });
  });

  fastify.patch('/calendars/:id', {
    preHandler: [administer, validate({ body: updateSlaCalendarSchema })],
  }, async (request) => {
    const { id } = request.params as { id: string };
    return {
      data: await slaCalendarService.updateCalendar(
        request.user.tenantSlug, id, request.body as Partial<SlaCalendarInput>
      ),
    };
  });

  fastify.delete('/calendars/:id', {
    preHandler: [administer],
  }, async (request, reply) => {
    const { id } = request.params as { id: string };
    await slaCalendarService.deleteCalendar(request.user.tenantSlug, id);
    return reply.code(204).send();
  });

  fastify.get('/calendars/:id/holidays', {
    preHandler: [authenticate],
  }, async (request) => {
    const { id } = request.params as { id: string };
    const calendar = await slaCalendarService.getCalendar(request.user.tenantSlug, id);
    return { data: calendar.holidays };
  });

  fastify.post('/calendars/:id/holidays', {
    preHandler: [administer, validate({ body: slaHolidaySchema })],
  }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const holiday = await slaCalendarService.addHoliday(
      request.user.tenantSlug, id, request.body as SlaHolidayInput
    );
    return reply.code(201).send({ data: holiday });
  });

  fastify.patch('/calendars/:id/holidays/:holidayId', {
    preHandler: [administer, validate({ params: slaHolidayParamsSchema, body: updateSlaHolidaySchema })],
  }, async (request) => {
    const { id, holidayId } = request.params as { id: string; holidayId: string };
    return {
      data: await slaCalendarService.updateHoliday(
        request.user.tenantSlug, id, holidayId, request.body as UpdateSlaHolidayInput
      ),
    };
  });

  fastify.delete('/calendars/:id/holidays/:holidayId', {
    preHandler: [administer, validate({ params: slaHolidayParamsSchema })],
  }, async (request, reply) => {
    const { id, holidayId } = request.params as { id: string; holidayId: string };
    await slaCalendarService.deleteHoliday(request.user.tenantSlug, id, holidayId);
    return reply.code(204).send();
  });
}
