import { z } from 'zod';

export const AI_PROVIDERS = ['anthropic', 'openai', 'openrouter'] as const;

export const saveAiSettingsSchema = z.object({
  provider: z.enum(AI_PROVIDERS),
  model: z
    .string()
    .trim()
    .max(200)
    .regex(/^[A-Za-z0-9._:/-]*$/, 'Model may contain letters, digits and . _ : / - only')
    .optional(),
  // Omit to keep the stored key when only the model changes.
  apiKey: z
    .string()
    .trim()
    .min(8)
    .max(500)
    .regex(/^[\x21-\x7e]+$/, 'API key must be printable characters without spaces')
    .optional(),
});

export const aiChatSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().min(1).max(20000),
      })
    )
    .min(1)
    .max(60)
    .refine((messages) => messages[messages.length - 1].role === 'user', {
      message: 'The last message must be from the user',
    }),
});

export const aiActionSchema = z.object({
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
  path: z.string().min(4).max(500),
  query: z.record(z.unknown()).optional(),
  body: z.unknown().optional(),
});

export type SaveAiSettingsInput = z.infer<typeof saveAiSettingsSchema>;
export type AiChatInput = z.infer<typeof aiChatSchema>;
export type AiActionInput = z.infer<typeof aiActionSchema>;
export type AiProvider = (typeof AI_PROVIDERS)[number];
