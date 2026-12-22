// Deterministic provider protocol fixture. It has no upstream client or stored conversations.
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const demoKey = 'firelater-local-simulation';
const demoModel = 'firelater-simulator';
const protocols = new Map([
  ['/v1/responses', 'openai'],
  ['/v1/messages', 'anthropic'],
  ['/api/v1/chat/completions', 'openrouter'],
]);

function decide(messages) {
  const result = messages.findLast(
    (message) =>
      message.type === 'function_call_output' ||
      message.role === 'tool' ||
      (Array.isArray(message.content) && message.content.some((item) => item.type === 'tool_result')),
  );
  if (result) {
    const raw =
      result.output ?? (typeof result.content === 'string' ? result.content : result.content[0].content);
    const payload = JSON.parse(raw);
    const data = payload.body ?? payload.data ?? payload;
    const rows = Array.isArray(data) ? data : (data.items ?? data.data ?? []);
    return {
      text:
        'Local simulation found ' +
        rows.length +
        ' work items.' +
        rows
          .slice(0, 5)
          .map((item) => '\n' + (item.title || item.name || item.id))
          .join(''),
    };
  }
  const prompt = messages.findLast((message) => message.role === 'user')?.content || '';
  const create =
    typeof prompt === 'string' &&
    prompt.match(/(?:create|open) (?:an? )?(?:incident|issue)(?: (?:called|titled))?\s*[:\s]\s*(.+)/i);
  if (create)
    return {
      input: {
        operation: 'POST /v1/issues',
        body: { title: create[1].trim().slice(0, 200), priority: 'medium' },
      },
    };
  if (typeof prompt === 'string' && /work|queue|assigned/i.test(prompt))
    return { input: { operation: 'GET /v1/my-work' } };
  return { text: 'Local simulation supports “Show my work” and “Create an incident titled Example”.' };
}

function response(protocol, result) {
  const id = randomUUID(),
    name = 'workspace_action';
  const fn = { name, arguments: JSON.stringify(result.input) };
  if (protocol === 'openai')
    return {
      id,
      object: 'response',
      model: demoModel,
      output: result.input
        ? [{ type: 'function_call', id, call_id: id, ...fn }]
        : [
            {
              type: 'message',
              role: 'assistant',
              id,
              status: 'completed',
              content: [{ type: 'output_text', text: result.text, annotations: [] }],
            },
          ],
    };
  if (protocol === 'anthropic')
    return {
      id,
      type: 'message',
      role: 'assistant',
      model: demoModel,
      stop_reason: result.input ? 'tool_use' : 'end_turn',
      content: result.input
        ? [{ type: 'tool_use', id, name, input: result.input }]
        : [{ type: 'text', text: result.text }],
      usage: { input_tokens: 1, output_tokens: 1 },
    };
  return {
    id,
    object: 'chat.completion',
    model: demoModel,
    choices: [
      {
        index: 0,
        finish_reason: result.input ? 'tool_calls' : 'stop',
        message: result.input
          ? { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: fn }] }
          : { role: 'assistant', content: result.text },
      },
    ],
  };
}

export function modelServer() {
  return createServer(async (request, reply) => {
    const send = (status, data) => {
      reply.writeHead(status, { 'content-type': 'application/json' });
      reply.end(JSON.stringify(data));
    };
    const protocol = protocols.get(request.url);
    if (!protocol || request.method !== 'POST') return send(404, { error: 'Unknown fixture operation' });
    const authorized =
      request.headers.authorization === 'Bearer ' + demoKey ||
      (protocol === 'anthropic' && request.headers['x-api-key'] === demoKey);
    if (!authorized) return send(401, { error: 'Use the designated simulation key' });
    try {
      const chunks = [];
      let length = 0;
      for await (const chunk of request) {
        length += chunk.length;
        if (length > 256 * 1024) return send(413, { error: 'Fixture input exceeds its limit' });
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString());
      if (
        body.model !== demoModel ||
        !body.tools?.some((tool) => (tool.name ?? tool.function?.name) === 'workspace_action')
      )
        return send(400, { error: 'Invalid simulation model or tools' });
      send(200, response(protocol, decide(body.input || body.messages)));
    } catch {
      send(400, { error: 'Invalid fixture request' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  modelServer().listen(Number(process.env.PORT || 8080), process.env.HOST || '127.0.0.1');
}
