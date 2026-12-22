import { z } from 'zod';
import { ALERT_STATUSES } from '../services/oncall-alerts.js';

const timeZone = z.string().min(1).max(100).refine(zone => {
  try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true; } catch { return false; }
}, 'Choose an IANA time zone');
const handoffTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
export const createScheduleSchema = z.object({
  name: z.string().min(2).max(255),
  description: z.string().max(1000).optional(),
  timezone: timeZone.optional(),
  rotationEnabled: z.boolean().optional(),
  groupId: z.guid().optional(),
  rotationType: z.enum(['daily', 'weekly', 'bi_weekly', 'custom']).optional(),
  rotationLength: z.number().int().min(1).max(52).optional(),
  handoffTime: handoffTime.optional(),
  handoffDay: z.number().int().min(0).max(6).optional(),
  color: z.string().max(20).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const updateScheduleSchema = z.object({
  name: z.string().min(2).max(255).optional(),
  description: z.string().max(1000).optional(),
  timezone: timeZone.optional(),
  rotationEnabled: z.boolean().optional(),
  groupId: z.guid().optional().nullable(),
  rotationType: z.enum(['daily', 'weekly', 'bi_weekly', 'custom']).optional(),
  rotationLength: z.number().int().min(1).max(52).optional(),
  handoffTime: handoffTime.optional(),
  handoffDay: z.number().int().min(0).max(6).optional(),
  isActive: z.boolean().optional(),
  color: z.string().max(20).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const addToRotationSchema = z.object({
  userId: z.guid(),
  position: z.number().int().min(1).optional(),
});

export const createShiftSchema = z.object({
  userId: z.guid(),
  startTime: z.string().datetime(),
  endTime: z.string().datetime(),
  shiftType: z.enum(['primary', 'secondary']).optional(),
  layer: z.number().int().min(1).max(10).optional(),
});

export const createOverrideSchema = z.object({
  userId: z.guid(),
  startTime: z.string().datetime(),
  endTime: z.string().datetime(),
  reason: z.string().max(500).optional(),
  originalUserId: z.guid().optional(),
});

export const createPolicySchema = z.object({
  name: z.string().min(2).max(255),
  description: z.string().max(1000).optional(),
  repeatCount: z.number().int().min(1).max(10).optional(),
  repeatDelayMinutes: z.number().int().min(1).max(60).optional(),
  isDefault: z.boolean().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const updatePolicySchema = z.object({
  name: z.string().min(2).max(255).optional(),
  description: z.string().max(1000).optional(),
  repeatCount: z.number().int().min(1).max(10).optional(),
  repeatDelayMinutes: z.number().int().min(1).max(60).optional(),
  isDefault: z.boolean().optional(),
  isActive: z.boolean().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const addStepSchema = z.object({
  stepNumber: z.number().int().min(1).optional(),
  delayMinutes: z.number().int().min(0).max(120).optional(),
  notifyType: z.enum(['schedule', 'user', 'group']),
  scheduleId: z.guid().optional(),
  userId: z.guid().optional(),
  groupId: z.guid().optional(),
  notificationChannels: z.array(z.enum(['email', 'sms', 'slack', 'phone', 'teams'])).optional(),
});

export const createShiftSwapSchema = z.object({
  scheduleId: z.guid(),
  originalStart: z.string().datetime(),
  originalEnd: z.string().datetime(),
  offeredToUserId: z.guid().optional(),
  originalShiftId: z.guid().optional(),
  reason: z.string().max(500).optional(),
  expiresAt: z.string().datetime().optional(),
});

export const updateShiftSwapSchema = z.object({
  reason: z.string().max(500).optional(),
  offeredToUserId: z.guid().nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
});

export const swapResponseSchema = z.object({
  message: z.string().max(500).optional(),
});

export const adminApproveSchema = z.object({
  accepterUserId: z.guid().optional(),
});

export const idParamSchema = z.object({
  id: z.guid(),
});

export const idRotationParamSchema = z.object({
  id: z.guid(),
  rotationId: z.guid(),
});

export const idShiftParamSchema = z.object({
  id: z.guid(),
  shiftId: z.guid(),
});

export const idAppParamSchema = z.object({
  id: z.guid(),
  applicationId: z.guid(),
});

export const idStepParamSchema = z.object({
  id: z.guid(),
  stepId: z.guid(),
});

export const scheduleIdParamSchema = z.object({
  scheduleId: z.guid(),
});

export const scheduleIdTokenParamSchema = z.object({
  scheduleId: z.guid(),
  token: z.string().min(1),
});


export type CreateScheduleInput = z.infer<typeof createScheduleSchema>;
export type UpdateScheduleInput = z.infer<typeof updateScheduleSchema>;
export type AddToRotationInput = z.infer<typeof addToRotationSchema>;
export type CreateShiftInput = z.infer<typeof createShiftSchema>;
export type CreateOverrideInput = z.infer<typeof createOverrideSchema>;
export type CreatePolicyInput = z.infer<typeof createPolicySchema>;
export type UpdatePolicyInput = z.infer<typeof updatePolicySchema>;
export type AddStepInput = z.infer<typeof addStepSchema>;
export type CreateShiftSwapInput = z.infer<typeof createShiftSwapSchema>;
export type UpdateShiftSwapInput = z.infer<typeof updateShiftSwapSchema>;
export type SwapResponseInput = z.infer<typeof swapResponseSchema>;
export type AdminApproveInput = z.infer<typeof adminApproveSchema>;
export type IdParamInput = z.infer<typeof idParamSchema>;
export type IdRotationParamInput = z.infer<typeof idRotationParamSchema>;
export type IdShiftParamInput = z.infer<typeof idShiftParamSchema>;
export type IdAppParamInput = z.infer<typeof idAppParamSchema>;
export type IdStepParamInput = z.infer<typeof idStepParamSchema>;
export type ScheduleIdParamInput = z.infer<typeof scheduleIdParamSchema>;
export type ScheduleIdTokenParamInput = z.infer<typeof scheduleIdTokenParamSchema>;

export const swapResponseBodySchema = swapResponseSchema.default({});
export type SwapResponseBodyInput = z.infer<typeof swapResponseBodySchema>;

export const adminApproveBodySchema = adminApproveSchema.default({});
export type AdminApproveBodyInput = z.infer<typeof adminApproveBodySchema>;

export const rotationPositionSchema = z.object({ position: z.number().int().min(1) });
export type RotationPositionInput = z.infer<typeof rotationPositionSchema>;

export const linkApplicationSchema = z.object({ applicationId: z.guid() });
export type LinkApplicationInput = z.infer<typeof linkApplicationSchema>;

export const updateStepSchema = addStepSchema.partial();
export type UpdateStepInput = z.infer<typeof updateStepSchema>;

export const listAlertsSchema = z.object({
  status: z.enum(ALERT_STATUSES).optional(),
  application_id: z.guid().optional(),
  schedule_id: z.guid().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
});
