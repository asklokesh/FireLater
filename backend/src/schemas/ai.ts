import { z } from 'zod';

export const AI_PROVIDERS = ['anthropic', 'openai', 'openrouter'] as const;
export const aiProviderSchema = z.enum(AI_PROVIDERS);

/** Provider API key, sent in the x-ai-api-key header: printable ASCII only. */
export const aiApiKeySchema = z.string().min(8).max(512).regex(/^[\x21-\x7e]+$/);

const toolCallSchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(100),
  input: z.record(z.unknown()),
});

const messageSchema = z.discriminatedUnion('role', [
  z.object({ role: z.literal('user'), content: z.string().min(1).max(20000) }),
  z.object({
    role: z.literal('assistant'),
    content: z.string().max(100000),
    toolCalls: z.array(toolCallSchema).max(30).optional(),
    provider: aiProviderSchema.optional(),
    /** Opaque (base64) provider data that has to be replayed unchanged. */
    providerState: z.string().max(1_000_000).optional(),
  }),
  z.object({
    role: z.literal('tool'),
    toolCallId: z.string().min(1).max(200),
    content: z.string().max(100000),
    isError: z.boolean().optional(),
  }),
]);

export const chatSchema = z.object({
  provider: aiProviderSchema,
  model: z.string().min(1).max(200).regex(/^[\w.:/-]+$/),
  messages: z.array(messageSchema).min(1).max(400),
  /** The user's answer for each pending change, keyed by tool call id. */
  decisions: z.record(z.enum(['approve', 'reject'])).optional(),
});

export const modelsQuerySchema = z.object({ provider: aiProviderSchema });

export type AiProvider = z.infer<typeof aiProviderSchema>;
export type ChatInput = z.infer<typeof chatSchema>;
export type ChatMessage = ChatInput['messages'][number];
export type ToolCall = z.infer<typeof toolCallSchema>;
