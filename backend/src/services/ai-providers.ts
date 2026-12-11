/**
 * Adapters for the three LLM providers the assistant supports. The chat loop
 * speaks one neutral format; each adapter translates it to the provider's
 * tool-calling API (Anthropic Messages, or OpenAI-style chat completions for
 * OpenAI and OpenRouter).
 */
import { config } from '../config/index.js';
import { AppError, BadRequestError, ErrorCode, RateLimitError } from '../utils/errors.js';
import type { AiCredentials } from './ai-settings.js';
import type { AiProvider } from '../schemas/ai.js';

const REPLY_LIMIT = 8192;
const REQUEST_TIMEOUT_MS = 120_000;

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /** Set when the model produced arguments that are not a JSON object. */
  invalidArgs?: boolean;
}

export type Turn =
  | { role: 'user'; text: string }
  /** raw: the provider's own message, replayed unchanged so provider-specific blocks survive. */
  | { role: 'assistant'; text: string; raw?: unknown }
  | { role: 'tool'; results: Array<{ id: string; content: string; isError: boolean }> };

export interface ModelReply {
  text: string;
  toolCalls: ToolCall[];
  /** The output limit was hit: tool arguments may be incomplete. */
  truncated: boolean;
  raw: unknown;
}

export interface ModelRequest {
  system: string;
  turns: Turn[];
  tools: ToolDefinition[];
}

const PROVIDER_NAMES: Record<AiProvider, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
};

function gatewayError(message: string, status = 502): AppError {
  return new AppError(status, status === 504 ? 'Gateway Timeout' : 'Bad Gateway', message, undefined, {
    code: status === 504 ? ErrorCode.TIMEOUT : ErrorCode.EXTERNAL_SERVICE_ERROR,
    userMessage: message,
  });
}

/**
 * Provider failures are never reported as 401: the web client treats 401 as an
 * expired FireLater session and would sign the user out.
 */
function providerError(credentials: AiCredentials, status: number, body: unknown): AppError {
  const name = PROVIDER_NAMES[credentials.provider];
  const raw = (body as { error?: { message?: unknown } } | null)?.error?.message;
  const detail = typeof raw === 'string' ? raw.split(credentials.apiKey).join('[key]').slice(0, 300) : '';

  if (status === 401 || status === 403) {
    return new BadRequestError(`${name} rejected the API key. Check it in AI settings.`);
  }
  if (status === 429) {
    const message = `${name} is rate limiting this API key. Wait a moment and try again.`;
    return new RateLimitError(message, undefined, { userMessage: message });
  }
  if (status >= 400 && status < 500) {
    return new BadRequestError(`${name} rejected the request (${status})${detail ? `: ${detail}` : ''}`);
  }
  return gatewayError(`${name} is not available right now (${status}). Try again shortly.`);
}

async function post(
  credentials: AiCredentials,
  url: string,
  headers: Record<string, string>,
  body: unknown
): Promise<unknown> {
  const name = PROVIDER_NAMES[credentials.provider];
  let response: Response;
  let data: unknown;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      // A redirect could forward the key header to another host.
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    data = await response.json().catch(() => null);
  } catch (err) {
    if ((err as Error).name === 'TimeoutError') throw gatewayError(`${name} took too long to answer.`, 504);
    throw gatewayError(`Could not reach ${name}.`);
  }
  if (!response.ok) throw providerError(credentials, response.status, data);
  if (!data || typeof data !== 'object') throw gatewayError(`${name} returned an unreadable response.`);
  return data;
}

function asArgs(value: unknown): { args: Record<string, unknown>; invalidArgs?: boolean } {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? { args: value as Record<string, unknown> }
    : { args: {}, invalidArgs: true };
}

interface AnthropicBlock {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
}

async function callAnthropic(credentials: AiCredentials, request: ModelRequest): Promise<ModelReply> {
  const messages = request.turns.map((turn) => {
    if (turn.role === 'user') return { role: 'user', content: turn.text };
    if (turn.role === 'assistant') return { role: 'assistant', content: turn.raw ?? turn.text };
    return {
      role: 'user',
      content: turn.results.map((r) => ({
        type: 'tool_result',
        tool_use_id: r.id,
        content: r.content,
        is_error: r.isError,
      })),
    };
  });

  const data = (await post(
    credentials,
    `${config.ai.anthropicBaseUrl}/v1/messages`,
    { 'x-api-key': credentials.apiKey, 'anthropic-version': '2023-06-01' },
    {
      model: credentials.model,
      max_tokens: REPLY_LIMIT,
      system: request.system,
      messages,
      tools: request.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema,
      })),
    }
  )) as { content?: AnthropicBlock[]; stop_reason?: string };

  const blocks = Array.isArray(data.content) ? data.content : [];
  const text = blocks
    .filter((b) => b.type === 'text')
    .map((b) => b.text ?? '')
    .join('\n')
    .trim();
  return {
    text: text || (data.stop_reason === 'refusal' ? 'The model declined to answer this request.' : ''),
    toolCalls: blocks
      .filter((b) => b.type === 'tool_use')
      .map((b) => ({ id: String(b.id), name: String(b.name), ...asArgs(b.input) })),
    truncated: data.stop_reason === 'max_tokens',
    raw: blocks,
  };
}

interface OpenAiMessage {
  content?: string | null;
  tool_calls?: Array<{ id: string; function?: { name?: string; arguments?: string } }>;
}

function parseArguments(json: string | undefined): { args: Record<string, unknown>; invalidArgs?: boolean } {
  if (!json) return { args: {} };
  try {
    return asArgs(JSON.parse(json));
  } catch {
    return { args: {}, invalidArgs: true };
  }
}

async function callOpenAiCompatible(credentials: AiCredentials, request: ModelRequest): Promise<ModelReply> {
  const openRouter = credentials.provider === 'openrouter';
  const messages: unknown[] = [{ role: 'system', content: request.system }];
  for (const turn of request.turns) {
    if (turn.role === 'user') messages.push({ role: 'user', content: turn.text });
    else if (turn.role === 'assistant') messages.push(turn.raw ?? { role: 'assistant', content: turn.text });
    else for (const r of turn.results) messages.push({ role: 'tool', tool_call_id: r.id, content: r.content });
  }

  const data = (await post(
    credentials,
    `${openRouter ? config.ai.openrouterBaseUrl : config.ai.openaiBaseUrl}/v1/chat/completions`,
    {
      authorization: `Bearer ${credentials.apiKey}`,
      ...(openRouter ? { 'x-title': 'FireLater' } : {}),
    },
    {
      model: credentials.model,
      messages,
      // OpenAI's newer models only accept max_completion_tokens.
      ...(openRouter ? { max_tokens: REPLY_LIMIT } : { max_completion_tokens: REPLY_LIMIT }),
      tools: request.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.inputSchema },
      })),
    }
  )) as { choices?: Array<{ message?: OpenAiMessage; finish_reason?: string }> };

  const choice = data.choices?.[0];
  if (!choice?.message) {
    // OpenRouter reports some upstream failures as 200 with an error object.
    throw providerError(credentials, 502, data);
  }
  return {
    text: (choice.message.content ?? '').trim(),
    toolCalls: (choice.message.tool_calls ?? []).map((c) => ({
      id: c.id,
      name: String(c.function?.name),
      ...parseArguments(c.function?.arguments),
    })),
    truncated: choice.finish_reason === 'length',
    raw: choice.message,
  };
}

export function callModel(credentials: AiCredentials, request: ModelRequest): Promise<ModelReply> {
  return credentials.provider === 'anthropic'
    ? callAnthropic(credentials, request)
    : callOpenAiCompatible(credentials, request);
}
