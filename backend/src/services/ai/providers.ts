/**
 * Minimal clients for the three supported LLM providers (Anthropic Messages API,
 * OpenAI and OpenRouter Chat Completions). The caller's own API key is used per
 * request; it is never stored or logged. Base URLs are fixed.
 */
import { AppError, BadRequestError, RateLimitError, TimeoutError } from '../../utils/errors.js';
import type { AiProvider, ChatMessage, ToolCall } from '../../schemas/ai.js';

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ModelTurn {
  content: string;
  toolCalls: ToolCall[];
  providerState?: string;
}

export interface ModelRequest {
  provider: AiProvider;
  apiKey: string;
  model: string;
  system: string;
  messages: ChatMessage[];
  tools: ToolDefinition[];
}

const REQUEST_TIMEOUT_MS = 120_000;
const OUTPUT_LIMIT = 8192;

const PROVIDERS: Record<AiProvider, { label: string; baseUrl: string }> = {
  anthropic: { label: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1' },
  openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  openrouter: { label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' },
};

function authHeaders(provider: AiProvider, apiKey: string): Record<string, string> {
  return provider === 'anthropic'
    ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
    : { authorization: `Bearer ${apiKey}` };
}

async function providerFetch(
  provider: AiProvider,
  apiKey: string,
  path: string,
  body?: unknown
): Promise<any> {
  const { label, baseUrl } = PROVIDERS[provider];
  const unreachable = `${label} could not be reached. Please try again.`;
  let res: Response;
  let data: any;
  try {
    res = await fetch(`${baseUrl}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { ...authHeaders(provider, apiKey), 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    data = await res.json().catch(() => null);
  } catch (err) {
    if ((err as Error).name === 'TimeoutError') {
      throw new TimeoutError(`${label} took too long to answer`);
    }
    throw new AppError(502, 'Bad Gateway', unreachable, undefined, { userMessage: unreachable });
  }

  // OpenRouter can report an upstream failure inside a 200 response.
  if (res.ok && data && !data.error) return data;

  // The key must never travel back in an error (or into the logs).
  const detail = String(data?.error?.message ?? res.statusText ?? 'Unknown error')
    .split(apiKey).join('[key]')
    .slice(0, 300);

  // Deliberately not 401: that would end the user's FireLater session in the browser.
  if (res.status === 401 || res.status === 403) {
    throw new BadRequestError(`${label} rejected the API key: ${detail}`);
  }
  if (res.status === 429) {
    const message = `${label} rate limit reached: ${detail}`;
    throw new RateLimitError(message, Number(res.headers.get('retry-after')) || undefined, { userMessage: message });
  }
  if (res.status >= 400 && res.status < 500) {
    throw new BadRequestError(`${label}: ${detail}`);
  }
  const message = `${label} error: ${detail}`;
  throw new AppError(502, 'Bad Gateway', message, undefined, { userMessage: message });
}

const encodeState = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64');

function decodeState(state: string | undefined): any {
  if (!state) return undefined;
  try {
    return JSON.parse(Buffer.from(state, 'base64').toString('utf8'));
  } catch {
    return undefined;
  }
}

/**
 * Providers require a result for every tool call. A change the user neither
 * approved nor rejected before typing again gets a "not executed" result.
 */
export function closeOpenToolCalls(messages: ChatMessage[]): ChatMessage[] {
  const answered = new Set(messages.flatMap((m) => (m.role === 'tool' ? [m.toolCallId] : [])));
  const out: ChatMessage[] = [];
  let open: ToolCall[] = [];
  const flush = () => {
    for (const call of open) {
      out.push({ role: 'tool', toolCallId: call.id, content: 'Not executed.', isError: true });
    }
    open = [];
  };
  for (const message of messages) {
    if (message.role !== 'tool') flush();
    out.push(message);
    if (message.role === 'assistant') {
      open = (message.toolCalls ?? []).filter((c) => !answered.has(c.id));
    }
  }
  flush();
  return out;
}

export function toAnthropicMessages(messages: ChatMessage[]): Array<{ role: string; content: unknown }> {
  const out: Array<{ role: string; content: any }> = [];
  for (const m of closeOpenToolCalls(messages)) {
    if (m.role === 'user') {
      out.push({ role: 'user', content: m.content });
    } else if (m.role === 'assistant') {
      // Replaying the original blocks keeps thinking blocks intact.
      const saved = m.provider === 'anthropic' ? decodeState(m.providerState) : undefined;
      const blocks = saved ?? [
        ...(m.content ? [{ type: 'text', text: m.content }] : []),
        ...(m.toolCalls ?? []).map((c) => ({ type: 'tool_use', id: c.id, name: c.name, input: c.input })),
      ];
      if (blocks.length) out.push({ role: 'assistant', content: blocks });
    } else {
      const block = { type: 'tool_result', tool_use_id: m.toolCallId, content: m.content, is_error: !!m.isError };
      const last = out[out.length - 1];
      // All results of one turn go into a single user message.
      if (last?.role === 'user' && Array.isArray(last.content)) last.content.push(block);
      else out.push({ role: 'user', content: [block] });
    }
  }
  return out;
}

export function toOpenAiMessages(
  provider: AiProvider,
  system: string,
  messages: ChatMessage[]
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [{ role: 'system', content: system }];
  for (const m of closeOpenToolCalls(messages)) {
    if (m.role === 'user') {
      out.push({ role: 'user', content: m.content });
    } else if (m.role === 'tool') {
      out.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.content });
    } else {
      if (!m.content && !m.toolCalls?.length) continue;
      const saved = provider === 'openrouter' && m.provider === 'openrouter' ? decodeState(m.providerState) : undefined;
      out.push({
        role: 'assistant',
        content: m.content || null,
        ...(m.toolCalls?.length
          ? {
              tool_calls: m.toolCalls.map((c) => ({
                id: c.id,
                type: 'function',
                function: { name: c.name, arguments: JSON.stringify(c.input) },
              })),
            }
          : {}),
        ...(saved ? { reasoning_details: saved } : {}),
      });
    }
  }
  return out;
}

function parseArguments(raw: unknown): Record<string, unknown> {
  try {
    const value = JSON.parse(String(raw || '{}'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

export async function callModel(request: ModelRequest): Promise<ModelTurn> {
  const { provider, apiKey, model, system, messages, tools } = request;

  if (provider === 'anthropic') {
    const data = await providerFetch(provider, apiKey, '/messages', {
      model,
      max_tokens: OUTPUT_LIMIT,
      system,
      messages: toAnthropicMessages(messages),
      tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })),
    });
    const blocks: any[] = Array.isArray(data.content) ? data.content : [];
    const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    // A reply cut off by the token limit may hold half-written tool input: never run it.
    const truncated = data.stop_reason === 'max_tokens';
    return {
      content: truncated ? `${text}\n\n(The reply was cut off because it was too long.)`.trim() : text,
      toolCalls: truncated
        ? []
        : blocks.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, input: b.input ?? {} })),
      providerState: truncated ? undefined : encodeState(blocks),
    };
  }

  const data = await providerFetch(provider, apiKey, '/chat/completions', {
    model,
    messages: toOpenAiMessages(provider, system, messages),
    tools: tools.map((t) => ({ type: 'function', function: t })),
  });
  const choice = data.choices?.[0];
  const message = choice?.message ?? {};
  const truncated = choice?.finish_reason === 'length';
  const text = typeof message.content === 'string' ? message.content : '';
  return {
    content: truncated ? `${text}\n\n(The reply was cut off because it was too long.)`.trim() : text,
    toolCalls: truncated
      ? []
      : (message.tool_calls ?? []).map((c: any) => ({
          id: c.id,
          name: c.function?.name ?? '',
          input: parseArguments(c.function?.arguments),
        })),
    providerState:
      provider === 'openrouter' && !truncated && message.reasoning_details
        ? encodeState(message.reasoning_details)
        : undefined,
  };
}

const NOT_CHAT_MODELS = /embedding|whisper|tts|dall-e|moderation|audio|realtime|transcribe|image|sora/;

export async function listModels(
  provider: AiProvider,
  apiKey: string
): Promise<Array<{ id: string; name: string }>> {
  // OpenRouter's model list is public, so check the key itself first.
  if (provider === 'openrouter') await providerFetch(provider, apiKey, '/key');
  const data = await providerFetch(provider, apiKey, provider === 'anthropic' ? '/models?limit=100' : '/models');
  return (data.data ?? [])
    // OpenRouter lists what each model can do; the assistant needs tool calling.
    .filter((m: any) => !m.supported_parameters || m.supported_parameters.includes('tools'))
    // OpenAI also lists models that cannot chat at all.
    .filter((m: any) => provider !== 'openai' || !NOT_CHAT_MODELS.test(m.id))
    .map((m: any) => ({ id: String(m.id), name: String(m.display_name ?? m.name ?? m.id) }))
    .sort((a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id));
}
