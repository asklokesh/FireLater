import { afterEach, describe, expect, it, vi } from 'vitest';
import { startModel } from '../../../src/services/assistant/provider.js';
import type { Provider } from '../../../src/services/assistant/settings.js';

const history = [{ role: 'user' as const, content: 'List issues' }];
const args = { operation: 'GET /v1/issues' };
const call = { name: 'workspace_action', input: args, id: 'c1' };
const sample = {
  openai: { id: 'r', output: [{ type: 'function_call', name: call.name, arguments: JSON.stringify(args), call_id: 'c1' }] },
  anthropic: { content: [{ type: 'tool_use', ...call }] },
  openrouter: { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: call.name, arguments: JSON.stringify(args) } }] } }] },
};
const urls = {
  openai: 'https://api.openai.com/v1/responses',
  anthropic: 'https://api.anthropic.com/v1/messages',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
};
afterEach(() => vi.unstubAllGlobals());
describe.each<Provider>(['openai', 'anthropic', 'openrouter'])('%s SDK adapter', provider => {
  it('uses the fixed provider origin and native tool response format', async () => {
    const fetch = vi.fn().mockImplementation(async () => new Response(JSON.stringify(sample[provider]), { headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetch);
    const next = startModel({ provider, model: 'model', apiKey: 'fixture' }, history, '/issues');
    expect((await next()).calls).toEqual([call]);
    await next([{ id: 'c1', content: '{"count":5}' }]);
    expect(String(fetch.mock.calls[0][0])).toBe(urls[provider]);
    const payload = JSON.parse(fetch.mock.calls[1][1].body);
    expect(JSON.stringify(payload)).toContain('count');
    expect(JSON.stringify(payload)).not.toContain('fixture');
    expect(payload.tools.map((tool: { name?: string; function?: { name: string } }) => tool.name ?? tool.function?.name)).toEqual([
      'find_operations', 'open_private_action', 'open_workspace', 'workspace_action',
    ]);
  });
  it('returns a sanitized error when credentials are rejected', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: { message: 'raw secret detail' } }), { status: 401 }));
    const next = startModel({ provider, model: 'model', apiKey: 'fixture' }, history);
    await expect(next()).rejects.toMatchObject({ statusCode: 502, message: expect.stringContaining('rejected this key') });
  });
});
