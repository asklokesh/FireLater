import { api } from './api';
import type { AiProvider } from './aiKeys';

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export type ChatMessage =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[]; provider?: AiProvider; providerState?: string }
  | { role: 'tool'; toolCallId: string; content: string; isError?: boolean };

export interface PendingAction {
  id: string;
  method: string;
  path: string;
  query?: Record<string, string | string[]>;
  body?: unknown;
}

export interface AssistantStep {
  status: 'done' | 'continue' | 'needs_confirmation';
  messages: ChatMessage[];
  pending: PendingAction[];
  changed: boolean;
}

export type Decisions = Record<string, 'approve' | 'reject'>;

export interface ChatRequest {
  provider: AiProvider;
  model: string;
  messages: ChatMessage[];
  decisions?: Decisions;
}

const keyHeader = (apiKey: string) => ({ 'x-ai-api-key': apiKey });

export const aiApi = {
  chat: async (request: ChatRequest, apiKey: string): Promise<AssistantStep> => {
    // model answers can take much longer than a normal API call
    const response = await api.post('/v1/ai/chat', request, { headers: keyHeader(apiKey), timeout: 150_000 });
    return response.data;
  },
  models: async (provider: AiProvider, apiKey: string): Promise<Array<{ id: string; name: string }>> => {
    const response = await api.get('/v1/ai/models', { params: { provider }, headers: keyHeader(apiKey) });
    return response.data.data;
  },
};
