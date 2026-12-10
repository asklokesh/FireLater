import { z } from 'zod';
import { isValidTimeZone, parseTimeOfDay } from '../utils/businessTime.js';

const pauseStatusesSchema = z.array(z.enum(['new', 'assigned', 'in_progress', 'pending'])).max(10)
  .transform((statuses) => [...new Set(statuses)]);

// 100% is the breach itself.
const warningPercentagesSchema = z.array(z.number().int().min(1).max(99)).max(10)
  .transform((values) => [...new Set(values)].sort((a, b) => a - b));

const timeOfDaySchema = z.string().refine((v) => parseTimeOfDay(v) !== null, 'Must be a time as HH:MM');

const workingWindowSchema = z.object({
  day: z.number().int().min(0).max(6),
  start: timeOfDaySchema,
  end: timeOfDaySchema,
}).refine((w) => (parseTimeOfDay(w.end) ?? 0) > (parseTimeOfDay(w.start) ?? 0), {
  message: 'End must be after start',
  path: ['end'],
});

// HH:MM strings compare correctly as text.
const workingWindowsSchema = z.array(workingWindowSchema).min(1).max(100).refine(
  (windows) => windows.every((a, i) => windows.every((b, j) =>
    i === j || a.day !== b.day || a.end <= b.start || b.end <= a.start)),
  'Working windows on the same day must not overlap'
);

const timeZoneSchema = z.string().min(1).max(100).refine(isValidTimeZone, 'Must be an IANA time zone');

const holidayDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be a date as YYYY-MM-DD').refine(
  (v) => {
    const parsed = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(v);
  },
  'Not a calendar date'
);

export const slaCalendarSchema = z.object({
  name: z.string().trim().min(1).max(255),
  timezone: timeZoneSchema,
  workingWindows: workingWindowsSchema,
  isDefault: z.boolean().optional(),
});

export const updateSlaCalendarSchema = slaCalendarSchema.partial();

export const slaHolidaySchema = z.object({
  date: holidayDateSchema,
  name: z.string().trim().min(1).max(255),
});

export const updateSlaHolidaySchema = slaHolidaySchema.partial();

export const slaHolidayParamsSchema = z.object({
  id: z.string().uuid(),
  holidayId: z.string().uuid(),
});

export const slaPolicySchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  entityType: z.enum(['issue', 'problem', 'change']),
  isDefault: z.boolean().optional(),
  calendarId: z.string().uuid().nullable().optional(),
  pauseStatuses: pauseStatusesSchema.optional(),
  warningPercentages: warningPercentagesSchema.optional(),
  targets: z.array(z.object({
    metricType: z.enum(['response_time', 'resolution_time']),
    priority: z.enum(['critical', 'high', 'medium', 'low']),
    targetMinutes: z.number().int().positive(),
    warningThresholdPercent: z.number().int().min(1).max(100).optional(),
    businessHoursOnly: z.boolean().optional(),
  })).optional(),
});

export const updateSlaPolicySchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(500).optional(),
  isDefault: z.boolean().optional(),
  isActive: z.boolean().optional(),
  calendarId: z.string().uuid().nullable().optional(),
  pauseStatuses: pauseStatusesSchema.optional(),
  warningPercentages: warningPercentagesSchema.optional(),
});

export const slaTargetSchema = z.object({
  metricType: z.enum(['response_time', 'resolution_time']),
  priority: z.enum(['critical', 'high', 'medium', 'low']),
  targetMinutes: z.number().int().positive(),
  warningThresholdPercent: z.number().int().min(1).max(100).optional(),
  businessHoursOnly: z.boolean().optional(),
});

export const updateSlaTargetSchema = z.object({
  targetMinutes: z.number().int().positive().optional(),
  warningThresholdPercent: z.number().int().min(1).max(100).optional(),
  businessHoursOnly: z.boolean().optional(),
});


export type SlaPolicyInput = z.infer<typeof slaPolicySchema>;
export type UpdateSlaPolicyInput = z.infer<typeof updateSlaPolicySchema>;
export type SlaTargetInput = z.infer<typeof slaTargetSchema>;
export type UpdateSlaTargetInput = z.infer<typeof updateSlaTargetSchema>;
export type SlaHolidayInput = z.infer<typeof slaHolidaySchema>;
export type UpdateSlaHolidayInput = z.infer<typeof updateSlaHolidaySchema>;
