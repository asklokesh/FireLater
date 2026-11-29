import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { oncallScheduleService, escalationPolicyService, icalExportService } from '../services/oncall.js';
import { shiftSwapService } from '../services/shiftSwaps.js';
import { requirePermission, optionalAuth, authenticate, userHasPermission } from '../middleware/auth.js';
import { oncallAlertService, ALERT_STATUSES } from '../services/oncall-alerts.js';
import { parsePagination, createPaginatedResponse } from '../utils/pagination.js';
import { tenantService as _tenantService } from '../services/tenant.js';
import { validateDate, validateDateRange } from '../utils/validation.js';

// ============================================
// SCHEDULE SCHEMAS
// ============================================

const createScheduleSchema = z.object({
  name: z.string().min(2).max(255),
  description: z.string().max(1000).optional(),
  timezone: z.string().max(100).optional(),
  groupId: z.string().uuid().optional(),
  rotationType: z.enum(['daily', 'weekly', 'bi_weekly', 'custom']).optional(),
  rotationLength: z.number().int().min(1).max(52).optional(),
  handoffTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  handoffDay: z.number().int().min(0).max(6).optional(),
  color: z.string().max(20).optional(),
  metadata: z.record(z.unknown()).optional(),
});

const updateScheduleSchema = z.object({
  name: z.string().min(2).max(255).optional(),
  description: z.string().max(1000).optional(),
  timezone: z.string().max(100).optional(),
  groupId: z.string().uuid().optional().nullable(),
  rotationType: z.enum(['daily', 'weekly', 'bi_weekly', 'custom']).optional(),
  rotationLength: z.number().int().min(1).max(52).optional(),
  handoffTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  handoffDay: z.number().int().min(0).max(6).optional(),
  isActive: z.boolean().optional(),
  color: z.string().max(20).optional(),
  metadata: z.record(z.unknown()).optional(),
});

const addToRotationSchema = z.object({
  userId: z.string().uuid(),
  position: z.number().int().min(1).optional(),
});

const createShiftSchema = z.object({
  userId: z.string().uuid(),
  startTime: z.string().datetime(),
  endTime: z.string().datetime(),
  shiftType: z.enum(['primary', 'secondary']).optional(),
  layer: z.number().int().min(1).max(10).optional(),
});

const createOverrideSchema = z.object({
  userId: z.string().uuid(),
  startTime: z.string().datetime(),
  endTime: z.string().datetime(),
  reason: z.string().max(500).optional(),
  originalUserId: z.string().uuid().optional(),
});

// ============================================
// ESCALATION POLICY SCHEMAS
// ============================================

const createPolicySchema = z.object({
  name: z.string().min(2).max(255),
  description: z.string().max(1000).optional(),
  repeatCount: z.number().int().min(1).max(10).optional(),
  repeatDelayMinutes: z.number().int().min(1).max(60).optional(),
  isDefault: z.boolean().optional(),
  metadata: z.record(z.unknown()).optional(),
});

const updatePolicySchema = z.object({
  name: z.string().min(2).max(255).optional(),
  description: z.string().max(1000).optional(),
  repeatCount: z.number().int().min(1).max(10).optional(),
  repeatDelayMinutes: z.number().int().min(1).max(60).optional(),
  isDefault: z.boolean().optional(),
  isActive: z.boolean().optional(),
  metadata: z.record(z.unknown()).optional(),
});

const addStepSchema = z.object({
  stepNumber: z.number().int().min(1).optional(),
  delayMinutes: z.number().int().min(0).max(120).optional(),
  notifyType: z.enum(['schedule', 'user', 'group']),
  scheduleId: z.string().uuid().optional(),
  userId: z.string().uuid().optional(),
  groupId: z.string().uuid().optional(),
  notificationChannels: z.array(z.enum(['email', 'sms', 'slack', 'phone', 'teams'])).optional(),
});

// ============================================
// ALERT SCHEMAS
// ============================================

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

const listAlertsSchema = z.object({
  status: z.enum(ALERT_STATUSES).optional(),
  application_id: z.string().uuid().optional(),
  schedule_id: z.string().uuid().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
});

// OpenAPI descriptions only; requests are validated with zod above.
const alertDocs = (summary: string, description: string) => ({
  tags: ['On-Call'],
  summary,
  description,
});

// ============================================
// SHIFT SWAP SCHEMAS
// ============================================

const createShiftSwapSchema = z.object({
  scheduleId: z.string().uuid(),
  originalStart: z.string().datetime(),
  originalEnd: z.string().datetime(),
  offeredToUserId: z.string().uuid().optional(),
  originalShiftId: z.string().uuid().optional(),
  reason: z.string().max(500).optional(),
  expiresAt: z.string().datetime().optional(),
});

const updateShiftSwapSchema = z.object({
  reason: z.string().max(500).optional(),
  offeredToUserId: z.string().uuid().nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
});

const swapResponseSchema = z.object({
  message: z.string().max(500).optional(),
});

const adminApproveSchema = z.object({
  accepterUserId: z.string().uuid().optional(),
});

// Parameter validation schemas
const idParamSchema = z.object({
  id: z.string().uuid(),
});

const idRotationParamSchema = z.object({
  id: z.string().uuid(),
  rotationId: z.string().uuid(),
});

const idShiftParamSchema = z.object({
  id: z.string().uuid(),
  shiftId: z.string().uuid(),
});

const idAppParamSchema = z.object({
  id: z.string().uuid(),
  applicationId: z.string().uuid(),
});

const idStepParamSchema = z.object({
  id: z.string().uuid(),
  stepId: z.string().uuid(),
});

const scheduleIdParamSchema = z.object({
  scheduleId: z.string().uuid(),
});

const scheduleIdTokenParamSchema = z.object({
  scheduleId: z.string().uuid(),
  token: z.string().min(1),
});

export default async function oncallRoutes(app: FastifyInstance) {
  // ========================================
  // SCHEDULES
  // ========================================

  // List schedules
  app.get('/schedules', {
    preHandler: [requirePermission('oncall:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const query = request.query as Record<string, string>;
    const pagination = parsePagination(query);

    const filters = {
      groupId: query.group_id,
      isActive: query.is_active === 'true' ? true : query.is_active === 'false' ? false : undefined,
    };

    const { schedules, total } = await oncallScheduleService.list(tenantSlug, pagination, filters);
    reply.send(createPaginatedResponse(schedules, total, pagination));
  });

  // Get schedule by ID
  app.get<{ Params: { id: string } }>('/schedules/:id', {
    preHandler: [requirePermission('oncall:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = idParamSchema.parse(request.params);

    const schedule = await oncallScheduleService.findById(tenantSlug, id);

    if (!schedule) {
      return reply.status(404).send({
        statusCode: 404,
        error: 'Not Found',
        message: `Schedule with id '${id}' not found`,
      });
    }

    reply.send(schedule);
  });

  // Create schedule
  app.post('/schedules', {
    preHandler: [requirePermission('oncall:manage')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const body = createScheduleSchema.parse(request.body);

    const schedule = await oncallScheduleService.create(tenantSlug, body, userId);
    reply.status(201).send(schedule);
  });

  // Update schedule
  app.put<{ Params: { id: string } }>('/schedules/:id', {
    preHandler: [requirePermission('oncall:manage')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { id } = idParamSchema.parse(request.params);
    const body = updateScheduleSchema.parse(request.body);

    const schedule = await oncallScheduleService.update(tenantSlug, id, body, userId);
    reply.send(schedule);
  });

  // Delete schedule
  app.delete<{ Params: { id: string } }>('/schedules/:id', {
    preHandler: [requirePermission('oncall:manage')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { id } = idParamSchema.parse(request.params);

    await oncallScheduleService.delete(tenantSlug, id, userId);
    reply.status(204).send();
  });

  // Get schedule rotations
  app.get<{ Params: { id: string } }>('/schedules/:id/rotations', {
    preHandler: [requirePermission('oncall:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = idParamSchema.parse(request.params);

    const rotations = await oncallScheduleService.getRotations(tenantSlug, id);
    reply.send({ data: rotations });
  });

  // Add user to rotation
  app.post<{ Params: { id: string } }>('/schedules/:id/rotations', {
    preHandler: [requirePermission('oncall:manage')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = idParamSchema.parse(request.params);
    const body = addToRotationSchema.parse(request.body);

    const rotation = await oncallScheduleService.addToRotation(
      tenantSlug,
      id,
      body.userId,
      body.position
    );
    reply.status(201).send(rotation);
  });

  // Update rotation position
  app.put<{ Params: { id: string; rotationId: string } }>('/schedules/:id/rotations/:rotationId', {
    preHandler: [requirePermission('oncall:manage')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id, rotationId } = idRotationParamSchema.parse(request.params);
    const body = z.object({ position: z.number().int().min(1) }).parse(request.body);

    const rotation = await oncallScheduleService.updateRotationPosition(
      tenantSlug,
      id,
      rotationId,
      body.position
    );
    reply.send(rotation);
  });

  // Remove from rotation
  app.delete<{ Params: { id: string; rotationId: string } }>('/schedules/:id/rotations/:rotationId', {
    preHandler: [requirePermission('oncall:manage')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id, rotationId } = idRotationParamSchema.parse(request.params);

    await oncallScheduleService.removeFromRotation(tenantSlug, id, rotationId);
    reply.status(204).send();
  });

  // Get schedule shifts
  app.get<{ Params: { id: string } }>('/schedules/:id/shifts', {
    preHandler: [requirePermission('oncall:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = idParamSchema.parse(request.params);
    const query = request.query as Record<string, string>;

    // Validate and parse date parameters with defaults
    const startDate = query.start_date
      ? validateDate(query.start_date, 'start_date') || new Date()
      : new Date();
    const endDate = query.end_date
      ? validateDate(query.end_date, 'end_date') || new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
      : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    // Validate date range (max 90 days for schedule queries)
    validateDateRange(startDate, endDate, 90);

    const shifts = await oncallScheduleService.getShifts(tenantSlug, id, startDate, endDate);
    reply.send({ data: shifts });
  });

  // Create shift
  app.post<{ Params: { id: string } }>('/schedules/:id/shifts', {
    preHandler: [requirePermission('oncall:manage')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { id } = idParamSchema.parse(request.params);
    const body = createShiftSchema.parse(request.body);

    const shift = await oncallScheduleService.createShift(
      tenantSlug,
      {
        scheduleId: id,
        userId: body.userId,
        startTime: new Date(body.startTime),
        endTime: new Date(body.endTime),
        shiftType: body.shiftType,
        layer: body.layer,
      },
      userId
    );
    reply.status(201).send(shift);
  });

  // Create override
  app.post<{ Params: { id: string } }>('/schedules/:id/override', {
    preHandler: [requirePermission('oncall:update')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { id } = idParamSchema.parse(request.params);
    const body = createOverrideSchema.parse(request.body);

    const override = await oncallScheduleService.createOverride(
      tenantSlug,
      {
        scheduleId: id,
        userId: body.userId,
        startTime: new Date(body.startTime),
        endTime: new Date(body.endTime),
        reason: body.reason,
        originalUserId: body.originalUserId,
      },
      userId
    );
    reply.status(201).send(override);
  });

  // Delete shift
  app.delete<{ Params: { id: string; shiftId: string } }>('/schedules/:id/shifts/:shiftId', {
    preHandler: [requirePermission('oncall:manage')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id, shiftId } = idShiftParamSchema.parse(request.params);

    await oncallScheduleService.deleteShift(tenantSlug, id, shiftId);
    reply.status(204).send();
  });

  // Get linked applications
  app.get<{ Params: { id: string } }>('/schedules/:id/applications', {
    preHandler: [requirePermission('oncall:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = idParamSchema.parse(request.params);

    const applications = await oncallScheduleService.getLinkedApplications(tenantSlug, id);
    reply.send({ data: applications });
  });

  // Link schedule to application
  app.post<{ Params: { id: string } }>('/schedules/:id/applications', {
    preHandler: [requirePermission('oncall:manage')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = idParamSchema.parse(request.params);
    const body = z.object({ applicationId: z.string().uuid() }).parse(request.body);

    await oncallScheduleService.linkToApplication(tenantSlug, id, body.applicationId);
    reply.status(204).send();
  });

  // Unlink schedule from application
  app.delete<{ Params: { id: string; applicationId: string } }>('/schedules/:id/applications/:applicationId', {
    preHandler: [requirePermission('oncall:manage')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id, applicationId } = idAppParamSchema.parse(request.params);

    await oncallScheduleService.unlinkFromApplication(tenantSlug, id, applicationId);
    reply.status(204).send();
  });

  // ========================================
  // WHO IS ON CALL
  // ========================================

  // Get who is on call now
  app.get('/who-is-on-call', {
    preHandler: [requirePermission('oncall:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const query = request.query as Record<string, string>;

    const onCall = await oncallScheduleService.whoIsOnCall(
      tenantSlug,
      query.schedule_id,
      query.application_id
    );
    reply.send({ data: onCall });
  });

  // ========================================
  // ALERTS
  // ========================================

  // Alert history
  app.get('/alerts', {
    schema: alertDocs(
      'List on-call alerts',
      'Query: status, application_id, schedule_id, from and to (ISO 8601, filtering on triggered_at), page, per_page. Requires oncall:read.'
    ),
    preHandler: [requirePermission('oncall:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const query = listAlertsSchema.parse(request.query);
    const pagination = parsePagination(request.query);
    // A date without a time includes that whole day.
    const to = query.to && DATE_ONLY.test(query.to) ? `${query.to}T23:59:59.999Z` : query.to;

    const { alerts, total } = await oncallAlertService.list(tenantSlug, pagination, {
      status: query.status,
      applicationId: query.application_id,
      scheduleId: query.schedule_id,
      from: validateDate(query.from, 'from'),
      to: validateDate(to, 'to'),
    });
    reply.send(createPaginatedResponse(alerts, total, pagination));
  });

  // Alert with its timeline
  app.get<{ Params: { id: string } }>('/alerts/:id', {
    schema: alertDocs('Get an on-call alert', 'The alert and its event timeline. Requires oncall:read.'),
    preHandler: [requirePermission('oncall:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = idParamSchema.parse(request.params);

    reply.send(await oncallAlertService.findById(tenantSlug, id));
  });

  // Acknowledge and resolve are open to paged users without oncall permissions,
  // so the service checks access instead of requirePermission.
  for (const action of ['acknowledge', 'resolve'] as const) {
    app.post<{ Params: { id: string } }>(`/alerts/:id/${action}`, {
      schema: alertDocs(
        `${action === 'acknowledge' ? 'Acknowledge' : 'Resolve'} an on-call alert`,
        'Allowed for users paged at the current or an earlier step, and for oncall:manage. Stops escalation. Returns 409 if it was already done.'
      ),
      preHandler: [async (request, reply) => authenticate(request, reply)],
    }, async (request, reply) => {
      const { tenantSlug, userId } = request.user;
      const { id } = idParamSchema.parse(request.params);
      const canManage = await userHasPermission(request, 'oncall:manage');

      reply.send(await oncallAlertService[action](tenantSlug, id, { userId, canManage }));
    });
  }

  // ========================================
  // ESCALATION POLICIES
  // ========================================

  // List policies
  app.get('/escalation-policies', {
    preHandler: [requirePermission('oncall:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const query = request.query as Record<string, string>;
    const pagination = parsePagination(query);

    const { policies, total } = await escalationPolicyService.list(tenantSlug, pagination);
    reply.send(createPaginatedResponse(policies, total, pagination));
  });

  // Get policy by ID
  app.get<{ Params: { id: string } }>('/escalation-policies/:id', {
    preHandler: [requirePermission('oncall:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = idParamSchema.parse(request.params);

    const policy = await escalationPolicyService.findById(tenantSlug, id);

    if (!policy) {
      return reply.status(404).send({
        statusCode: 404,
        error: 'Not Found',
        message: `Escalation policy with id '${id}' not found`,
      });
    }

    // Include steps
    const steps = await escalationPolicyService.getSteps(tenantSlug, id);
    reply.send({ ...policy, steps });
  });

  // Create policy
  app.post('/escalation-policies', {
    preHandler: [requirePermission('oncall:manage')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const body = createPolicySchema.parse(request.body);

    const policy = await escalationPolicyService.create(tenantSlug, body, userId);
    reply.status(201).send(policy);
  });

  // Update policy
  app.put<{ Params: { id: string } }>('/escalation-policies/:id', {
    preHandler: [requirePermission('oncall:manage')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { id } = idParamSchema.parse(request.params);
    const body = updatePolicySchema.parse(request.body);

    const policy = await escalationPolicyService.update(tenantSlug, id, body, userId);
    reply.send(policy);
  });

  // Delete policy
  app.delete<{ Params: { id: string } }>('/escalation-policies/:id', {
    preHandler: [requirePermission('oncall:manage')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { id } = idParamSchema.parse(request.params);

    await escalationPolicyService.delete(tenantSlug, id, userId);
    reply.status(204).send();
  });

  // Get policy steps
  app.get<{ Params: { id: string } }>('/escalation-policies/:id/steps', {
    preHandler: [requirePermission('oncall:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = idParamSchema.parse(request.params);

    const steps = await escalationPolicyService.getSteps(tenantSlug, id);
    reply.send({ data: steps });
  });

  // Add step
  app.post<{ Params: { id: string } }>('/escalation-policies/:id/steps', {
    preHandler: [requirePermission('oncall:manage')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = idParamSchema.parse(request.params);
    const body = addStepSchema.parse(request.body);

    const step = await escalationPolicyService.addStep(tenantSlug, id, body);
    reply.status(201).send(step);
  });

  // Update step
  app.put<{ Params: { id: string; stepId: string } }>('/escalation-policies/:id/steps/:stepId', {
    preHandler: [requirePermission('oncall:manage')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id, stepId } = idStepParamSchema.parse(request.params);
    const body = addStepSchema.partial().parse(request.body);

    const step = await escalationPolicyService.updateStep(
      tenantSlug,
      id,
      stepId,
      body
    );
    reply.send(step);
  });

  // Delete step
  app.delete<{ Params: { id: string; stepId: string } }>('/escalation-policies/:id/steps/:stepId', {
    preHandler: [requirePermission('oncall:manage')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id, stepId } = idStepParamSchema.parse(request.params);

    await escalationPolicyService.deleteStep(tenantSlug, id, stepId);
    reply.status(204).send();
  });

  // ========================================
  // SHIFT SWAPS
  // ========================================

  // List all shift swap requests with pagination and filters
  app.get('/shift-swaps', {
    preHandler: [requirePermission('oncall:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const query = request.query as Record<string, string>;
    const pagination = parsePagination(query);

    const filters = {
      scheduleId: query.schedule_id,
      status: query.status,
      requesterId: query.requester_id,
      offeredToUserId: query.offered_to_user_id,
      fromDate: query.from_date,
      toDate: query.to_date,
    };

    const { swaps, total } = await shiftSwapService.list(tenantSlug, pagination, filters);
    reply.send(createPaginatedResponse(swaps, total, pagination));
  });

  // Get current user's outgoing swap requests
  app.get('/shift-swaps/my-requests', {
    preHandler: [requirePermission('oncall:read')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;

    const swaps = await shiftSwapService.getMyRequests(tenantSlug, userId);
    reply.send({ data: swaps });
  });

  // Get swaps available for current user to accept
  app.get('/shift-swaps/available', {
    preHandler: [requirePermission('oncall:read')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;

    const swaps = await shiftSwapService.getAvailableToAccept(tenantSlug, userId);
    reply.send({ data: swaps });
  });

  // Get shift swap by ID
  app.get<{ Params: { id: string } }>('/shift-swaps/:id', {
    preHandler: [requirePermission('oncall:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = idParamSchema.parse(request.params);

    const swap = await shiftSwapService.getById(tenantSlug, id);
    reply.send(swap);
  });

  // Create new shift swap request
  app.post('/shift-swaps', {
    preHandler: [requirePermission('oncall:update')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const body = createShiftSwapSchema.parse(request.body);

    const swap = await shiftSwapService.create(tenantSlug, userId, body);
    reply.status(201).send(swap);
  });

  // Update swap request (reason, offeredToUserId, expiresAt)
  app.put<{ Params: { id: string } }>('/shift-swaps/:id', {
    preHandler: [requirePermission('oncall:update')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { id } = idParamSchema.parse(request.params);
    const body = updateShiftSwapSchema.parse(request.body);

    const swap = await shiftSwapService.update(tenantSlug, id, userId, body);
    reply.send(swap);
  });

  // Cancel own swap request
  app.post<{ Params: { id: string } }>('/shift-swaps/:id/cancel', {
    preHandler: [requirePermission('oncall:update')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { id } = idParamSchema.parse(request.params);

    const swap = await shiftSwapService.cancel(tenantSlug, id, userId);
    reply.send(swap);
  });

  // Accept a swap offer
  app.post<{ Params: { id: string } }>('/shift-swaps/:id/accept', {
    preHandler: [requirePermission('oncall:update')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { id } = idParamSchema.parse(request.params);
    const body = swapResponseSchema.parse(request.body || {});

    const swap = await shiftSwapService.accept(tenantSlug, id, userId, body.message);
    reply.send(swap);
  });

  // Reject a swap offer (if specifically offered)
  app.post<{ Params: { id: string } }>('/shift-swaps/:id/reject', {
    preHandler: [requirePermission('oncall:update')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { id } = idParamSchema.parse(request.params);
    const body = swapResponseSchema.parse(request.body || {});

    const swap = await shiftSwapService.reject(tenantSlug, id, userId, body.message);
    reply.send(swap);
  });

  // Admin force-approve a swap
  app.post<{ Params: { id: string } }>('/shift-swaps/:id/admin-approve', {
    preHandler: [requirePermission('oncall:manage')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { id } = idParamSchema.parse(request.params);
    const body = adminApproveSchema.parse(request.body || {});

    const swap = await shiftSwapService.adminApprove(
      tenantSlug,
      id,
      userId,
      body.accepterUserId
    );
    reply.send(swap);
  });

  // Get swap statistics for a schedule
  app.get<{ Params: { scheduleId: string } }>('/shift-swaps/schedule/:scheduleId/stats', {
    preHandler: [requirePermission('oncall:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { scheduleId } = scheduleIdParamSchema.parse(request.params);
    const query = request.query as Record<string, string>;

    const stats = await shiftSwapService.getScheduleStats(
      tenantSlug,
      scheduleId,
      query.from_date,
      query.to_date
    );
    reply.send(stats);
  });

  // ============================================
  // ICAL EXPORT ROUTES
  // ============================================

  // Get iCal export for a schedule (authenticated)
  app.get<{ Params: { scheduleId: string } }>('/schedules/:scheduleId/ical', {
    preHandler: [requirePermission('oncall:read')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { scheduleId } = scheduleIdParamSchema.parse(request.params);
    const query = request.query as Record<string, string>;

    const from = validateDate(query.from, 'from');
    const to = validateDate(query.to, 'to');
    if (from && to) {
      validateDateRange(from, to, 365);
    }

    const icalContent = await icalExportService.generateICalendar(tenantSlug, {
      scheduleId,
      from,
      to,
      userId: query.user_id || userId,
    });

    reply
      .header('Content-Type', 'text/calendar; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="oncall-schedule.ics"`)
      .send(icalContent);
  });

  // Create a calendar subscription token
  app.post<{ Params: { scheduleId: string } }>('/schedules/:scheduleId/ical/subscribe', {
    preHandler: [requirePermission('oncall:read')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { scheduleId } = scheduleIdParamSchema.parse(request.params);

    const { token, url } = await icalExportService.createSubscriptionToken(
      tenantSlug,
      scheduleId,
      userId
    );

    reply.send({ token, url });
  });

  // Public iCal subscription endpoint (token-based auth)
  app.get<{ Params: { scheduleId: string; token: string } }>('/schedules/:scheduleId/ical/subscribe/:token', {
    preHandler: [optionalAuth],
  }, async (request, reply) => {
    const { scheduleId, token } = scheduleIdTokenParamSchema.parse(request.params);
    const query = request.query as Record<string, string>;

    // Look up tenant from schedule and validate token (searches all tenant schemas)
    const subscription = await icalExportService.validatePublicSubscriptionToken(
      scheduleId,
      token
    );

    if (!subscription) {
      reply.code(401).send({ error: 'Invalid or expired subscription token' });
      return;
    }

    const from = validateDate(query.from, 'from');
    const to = validateDate(query.to, 'to');
    if (from && to) {
      validateDateRange(from, to, 365);
    }

    const icalContent = await icalExportService.generateICalendar(subscription.tenantSlug, {
      scheduleId,
      from,
      to,
      userId: subscription.filterUserId || subscription.userId,
    });

    reply
      .header('Content-Type', 'text/calendar; charset=utf-8')
      .header('Cache-Control', 'no-cache, no-store, must-revalidate')
      .send(icalContent);
  });

  // Revoke a calendar subscription
  app.delete<{ Params: { scheduleId: string } }>('/schedules/:scheduleId/ical/subscribe', {
    preHandler: [requirePermission('oncall:read')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { scheduleId } = scheduleIdParamSchema.parse(request.params);

    await icalExportService.revokeSubscriptionToken(
      tenantSlug,
      scheduleId,
      userId
    );

    reply.send({ message: 'Subscription revoked' });
  });
}
