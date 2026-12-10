import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AssistantChat } from '../AssistantChat';
import { aiApi } from '@/lib/ai';
import { clearAiSessionKeys, getAiKey, saveAiKey } from '@/lib/aiKeys';
import { useAssistantStore } from '@/stores/assistant';

// Recent Node versions replace the DOM's Web Storage with an unusable global.
vi.hoisted(() => {
  for (const name of ['localStorage', 'sessionStorage']) {
    const items = new Map<string, string>();
    vi.stubGlobal(name, {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, String(value)),
      removeItem: (key: string) => void items.delete(key),
      clear: () => items.clear(),
      key: (index: number) => [...items.keys()][index] ?? null,
      get length() {
        return items.size;
      },
    });
  }
});

vi.mock('@/lib/ai', () => ({ aiApi: { chat: vi.fn(), models: vi.fn() } }));
vi.mock('@/stores/auth', () => ({
  useAuthStore: (selector: (state: unknown) => unknown) => selector({ user: { id: 'u1' } }),
}));

const chat = vi.mocked(aiApi.chat);
const proposal = {
  status: 'needs_confirmation' as const,
  changed: false,
  messages: [{
    role: 'assistant' as const,
    content: 'I will open it.',
    toolCalls: [{ id: 'c1', name: 'api_request', input: { method: 'POST', path: '/v1/issues' } }],
  }],
  pending: [{ id: 'c1', method: 'POST', path: '/v1/issues', body: { title: 'Mail outage' } }],
};
const executed = {
  status: 'continue' as const,
  changed: true,
  messages: [{ role: 'tool' as const, toolCallId: 'c1', content: 'HTTP 201' }],
  pending: [],
};
const finished = {
  status: 'done' as const,
  changed: false,
  messages: [{ role: 'assistant' as const, content: 'Opened ISS-00001.' }],
  pending: [],
};

function renderChat() {
  const queryClient = new QueryClient();
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  render(
    <QueryClientProvider client={queryClient}>
      <AssistantChat />
    </QueryClientProvider>
  );
  return { invalidate };
}

async function say(text: string) {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Message the assistant'), `${text}{Enter}`);
  return user;
}

const httpError = (status: number | undefined) =>
  Object.assign(new Error('boom'), status ? { response: { status, data: { userMessage: 'It broke' } } } : {});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  useAssistantStore.getState().reset();
  useAssistantStore.setState({ provider: 'anthropic', owner: 'u1' });
});

describe('AssistantChat', () => {
  it('asks for a key first and keeps it for the session only', async () => {
    renderChat();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('API key'), 'sk-ant-12345678');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(screen.queryByLabelText('API key')).not.toBeInTheDocument();
    expect(getAiKey('u1', 'anthropic')).toBe('sk-ant-12345678');
    expect(localStorage.getItem('firelater-ai-key:u1:anthropic')).toBeNull();
    expect(getAiKey('someone-else', 'anthropic')).toBe('');
    clearAiSessionKeys();
    expect(getAiKey('u1', 'anthropic')).toBe('');
  });

  it('shows a proposed change, runs it only on approval and reloads app data', async () => {
    saveAiKey('u1', 'anthropic', 'sk-ant-12345678', false);
    chat.mockResolvedValueOnce(proposal).mockResolvedValueOnce(executed).mockResolvedValueOnce(finished);
    const { invalidate } = renderChat();
    const user = await say('open an incident');

    expect(await screen.findByText('Approve this change?')).toBeInTheDocument();
    expect(chat).toHaveBeenCalledTimes(1);
    expect(invalidate).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Approve' }));

    expect(await screen.findByText('Opened ISS-00001.')).toBeInTheDocument();
    expect(chat.mock.calls[1][0].decisions).toEqual({ c1: 'approve' });
    // the approval is sent once, not repeated on the follow-up request
    expect(chat.mock.calls[2][0].decisions).toBeUndefined();
    expect(chat.mock.calls[2][1]).toBe('sk-ant-12345678');
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it('sends a rejection', async () => {
    saveAiKey('u1', 'anthropic', 'sk-ant-12345678', false);
    chat.mockResolvedValueOnce(proposal).mockResolvedValueOnce(finished);
    renderChat();
    const user = await say('open an incident');
    await user.click(await screen.findByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(chat.mock.calls[1][0].decisions).toEqual({ c1: 'reject' }));
  });

  it('never resends an approval whose outcome is unknown', async () => {
    saveAiKey('u1', 'anthropic', 'sk-ant-12345678', false);
    chat.mockResolvedValueOnce(proposal).mockRejectedValueOnce(httpError(undefined)).mockResolvedValueOnce(finished);
    renderChat();
    const user = await say('open an incident');
    await user.click(await screen.findByRole('button', { name: 'Approve' }));

    await screen.findByRole('alert');
    expect(screen.queryByText('Approve this change?')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Retry/ }));
    await screen.findByText('Opened ISS-00001.');
    const retried = chat.mock.calls[2][0];
    expect(retried.decisions).toBeUndefined();
    expect(retried.messages.at(-1)).toMatchObject({ role: 'tool', toolCallId: 'c1', isError: true });
  });

  it('offers the change again when the server refused the request before running it', async () => {
    saveAiKey('u1', 'anthropic', 'sk-ant-12345678', false);
    chat.mockResolvedValueOnce(proposal).mockRejectedValueOnce(httpError(429));
    renderChat();
    const user = await say('open an incident');
    await user.click(await screen.findByRole('button', { name: 'Approve' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('It broke');
    expect(screen.getByText('Approve this change?')).toBeInTheDocument();
  });

  it('drops the conversation of another user', () => {
    useAssistantStore.setState({ owner: 'previous-user', messages: [{ role: 'user', content: 'secret plans' }] });
    renderChat();
    expect(screen.queryByText('secret plans')).not.toBeInTheDocument();
  });
});
