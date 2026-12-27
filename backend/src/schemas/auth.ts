import { z } from 'zod';
import { uuidSchema } from './common.js';
import { languageOf } from '../i18n/index.js';

export const sessionParamsSchema = z.object({ sessionId: uuidSchema });
export const userSessionsParamsSchema = z.object({ userId: uuidSchema });
export const authAuditQuerySchema = z.object({
  userId: uuidSchema.optional(),
  action: z.string().max(60).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  startDate: z.coerce.date().optional(),
  endDate: z.coerce.date().optional(),
});

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  tenant: z.string().min(1).optional(), // Optional - can come from header
  deviceId: z.string().min(1).max(255).optional(), // Optional - can come from x-device-id header
});

export const refreshSchema = z.object({
  refreshToken: z.string().min(1).optional(), // Optional - can come from cookie
  tenant: z.string().min(1).optional(), // Optional - can come from header
  deviceId: z.string().min(1).max(255).optional(), // Optional - can come from x-device-id header
});

export const changePasswordSchema = z.object({
  oldPassword: z.string().min(1),
  newPassword: z.string().min(8),
});

export const forgotPasswordSchema = z.object({
  tenant: z.string().min(1),
  email: z.string().email(),
});

export const resetPasswordSchema = z.object({
  tenant: z.string().min(1),
  token: z.string().min(1),
  newPassword: z.string().min(8),
});

export const verifyEmailSchema = z.object({
  tenant: z.string().min(1),
  token: z.string().min(1),
});

export const resendVerificationSchema = z.object({
  tenant: z.string().min(1),
  email: z.string().email(),
});

export const registerTenantSchema = z.object({
  tenantName: z.string().min(2).max(255),
  tenantSlug: z.string().min(2).max(56).regex(/^[a-z0-9-]+$/).refine(slug => slug !== 'template', 'Reserved organization slug'),
  adminEmail: z.string().email(),
  adminName: z.string().min(2).max(255),
  adminPassword: z.string().min(8),
  deviceId: z.string().min(1).max(255).optional(), // Optional - can come from x-device-id header
});

export const registerUserSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  name: z.string().min(2).max(255),
  deviceId: z.string().min(1).max(255).optional(), // Optional - can come from x-device-id header
});

export type LoginInput = z.infer<typeof loginSchema>;
export type RefreshInput = z.infer<typeof refreshSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
export type VerifyEmailInput = z.infer<typeof verifyEmailSchema>;
export type ResendVerificationInput = z.infer<typeof resendVerificationSchema>;
export type RegisterTenantInput = z.infer<typeof registerTenantSchema>;
export type RegisterUserInput = z.infer<typeof registerUserSchema>;

/** A supported language, optionally with a region: `de`, `de-CH`, `pt-BR`. */
export const languagePreferenceSchema = z.object({
  language: z.string().max(10).refine(
    (value) => /^[a-z]{2}(-[A-Z]{2})?$/.test(value) && languageOf(value) === value.slice(0, 2),
    'Unsupported language'
  ),
});
