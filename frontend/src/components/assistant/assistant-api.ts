import { isAxiosError } from 'axios';
import { api, getErrorMessage } from '@/lib/api';

export type Provider = 'openai' | 'anthropic' | 'openrouter';

export const providerNames: Record<Provider, string> = {
  openai: 'OpenAI',
  anthropic: 'Claude',
  openrouter: 'OpenRouter',
};

export interface ProviderSettings {
  activeProvider: Provider | null;
  providers: Array<{ provider: Provider; model: string; configured: boolean }>;
}

export interface Proposal {
  id: string;
  method: string;
  path: string;
  body?: Record<string, unknown>;
  expiresAt: string;
}

export interface WorkspaceLink {
  label: string;
  href: string;
}

export interface ChatReply {
  privateAction?: {operation: string; title: string};
  message: string;
  links?: WorkspaceLink[];
  proposal?: Proposal;
}

export interface Message {
  role: 'user' | 'assistant';
  content: string;
}

const base = '/v1/assistant';

export const assistantApi = {
  async settings(signal?: AbortSignal) {
    return (await api.get<ProviderSettings>(base + '/settings', { signal })).data;
  },
  async configure(provider: Provider, model: string, apiKey?: string) {
    return (await api.put<ProviderSettings>(base + '/settings', { provider, model, apiKey })).data;
  },
  async disconnect(provider: Provider) {
    return (await api.delete<ProviderSettings>(base + '/settings/' + provider)).data;
  },
  async chat(messages: Message[], pathname: string) {
    return (await api.post<ChatReply>(base + '/chat', { messages, pathname })).data;
  },
  async resolveProposal(id: string, decision: 'confirm' | 'cancel') {
    return (await api.post<ChatReply>(base + '/proposals/' + encodeURIComponent(id) + '/' + decision)).data;
  },
};

export function errorText(error: unknown) {
  if (isAxiosError(error) && typeof error.response?.data?.message === 'string') {
    return error.response.data.message;
  }
  return getErrorMessage(error);
}
