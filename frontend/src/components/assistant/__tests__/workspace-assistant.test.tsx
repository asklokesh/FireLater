import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import WorkspaceAssistant from '../workspace-assistant';
import { assistantApi, type ProviderSettings } from '../assistant-api';
import { allowedDestination } from '../workspace-navigation';

const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  usePathname: () => '/issues',
}));
vi.mock('@/stores/auth', () => ({
  useAuthStore: (select: (state: unknown) => unknown) => select({
    user: { tenantSlug: 'test', id: 'user', roles: [] },
  }),
}));
vi.mock('../assistant-api', async importOriginal => ({
  ...await importOriginal<typeof import('../assistant-api')>(),
  assistantApi: { settings: vi.fn(), configure: vi.fn(), disconnect: vi.fn(), chat: vi.fn(), resolveProposal: vi.fn() },
}));

const connected: ProviderSettings = {
  activeProvider: 'anthropic',
  providers: [
    { provider: 'openai', model: 'openai-model', configured: false },
    { provider: 'anthropic', model: 'claude-model', configured: true },
    { provider: 'openrouter', model: 'openrouter-model', configured: false },
  ],
};
async function openAssistant() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><WorkspaceAssistant /></QueryClientProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Open workspace assistant' }));
  await waitFor(() => expect(client.getQueryState(['assistant-settings', 'test/user'])?.status).toBe('success'));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  return client;
}
async function message(text: string) {
  fireEvent.change(screen.getByLabelText('Message the assistant'), { target: { value: text } });
  const submit = screen.getByRole('button', { name: 'Send message' });
  await waitFor(() => expect(submit).toBeEnabled());
  await act(async () => { fireEvent.click(submit); });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(assistantApi.settings).mockResolvedValue(connected);
});

describe('workspace assistant', () => {
  it('connects a provider and sends the draft with the current workspace path', async () => {
    vi.mocked(assistantApi.settings).mockResolvedValue({
      activeProvider: null, providers: connected.providers.map(p => ({ ...p, configured: false })),
    });
    vi.mocked(assistantApi.configure).mockResolvedValue(connected);
    vi.mocked(assistantApi.chat).mockResolvedValue({ message: 'No open issues were returned.' });
    await openAssistant();
    await screen.findByRole('button', { name: /Connect an AI provider/ });
    await message('List open issues');
    const provider = await screen.findByLabelText('Provider');
    fireEvent.change(provider, { target: { value: 'anthropic' } });
    fireEvent.change(screen.getByLabelText('API key', { exact: true }), { target: { value: 'test-only-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save connection' }));
    await screen.findByText('Claude is active.');
    expect(assistantApi.configure).toHaveBeenCalledWith('anthropic', 'claude-model', 'test-only-key');
    expect(screen.getByLabelText('Message the assistant')).toHaveValue('List open issues');
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await screen.findByText('No open issues were returned.');
    expect(assistantApi.chat).toHaveBeenCalledWith([{ role: 'user', content: 'List open issues' }], '/issues');
  });

  it.each(['confirm', 'cancel'] as const)('submits a proposal only after the signed-in user chooses %s', async decision => {
    vi.mocked(assistantApi.chat).mockResolvedValue({
      message: 'Review this issue update.',
      proposal: { id: 'abc', method: 'PATCH', path: '/v1/issues/123', body: { title: 'Fix printing' },
        expiresAt: new Date(Date.now() + 120000).toISOString() },
    });
    vi.mocked(assistantApi.resolveProposal).mockResolvedValue({
      message: decision === 'confirm' ? 'Issue updated.' : 'Update cancelled.',
    });
    const client = await openAssistant();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    await message('Change the issue title');
    const confirm = await screen.findByRole('button', { name: 'Confirm action' });
    expect(screen.getByLabelText('Proposed changes')).toHaveTextContent('Fix printing');
    expect(screen.getByLabelText('Message the assistant')).toBeDisabled();
    expect(assistantApi.resolveProposal).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(decision === 'confirm' ? confirm : screen.getByRole('button', { name: 'Cancel' })); });
    await screen.findByText(decision === 'confirm' ? 'Issue updated.' : 'Update cancelled.');
    expect(assistantApi.resolveProposal).toHaveBeenCalledWith('abc', decision);
    expect(screen.getByLabelText('Message the assistant')).toBeEnabled();
    expect(invalidate).toHaveBeenCalledTimes(decision === 'confirm' ? 1 : 0);
  });

  it('navigates locally without a provider call and retains the conversation across close and reopen', async () => {
    await openAssistant();
    await message('Open my approvals');
    expect(push).toHaveBeenCalledWith('/requests/approvals');
    expect(assistantApi.chat).not.toHaveBeenCalled();
    act(() => { window.dispatchEvent(new Event('firelater:open-assistant')); });
    await screen.findByText('Opened Request approvals.');
  });

  it('restores a failed draft and displays the server error', async () => {
    vi.mocked(assistantApi.chat).mockRejectedValue({ isAxiosError: true, response: { status: 429, data: { message: 'Provider quota exceeded.' } } });
    await openAssistant();
    await message('Summarize my queue');
    await screen.findByRole('alert');
    expect(screen.getByRole('alert')).toHaveTextContent('Provider quota exceeded.');
    expect(screen.getByLabelText('Message the assistant')).toHaveValue('Summarize my queue');
  });

  it('keeps proposed navigation in authorized workspace pages', () => {
    expect(allowedDestination('/issues/123', false)).toBe(true);
    for (const href of ['//example.org', '/\\example.org', 'javascript:alert(1)', '/api/secret', '/issues/..', '/admin/users']) {
      expect(allowedDestination(href, false)).toBe(false);
    }
    expect(allowedDestination('/my-work/cab/01234567-89ab-cdef-0123-456789abcdef', false)).toBe(true);
    expect(allowedDestination('/my-work/cab/invalid', false)).toBe(false);
    expect(allowedDestination('/admin/users', true)).toBe(true);
    expect(allowedDestination('/admin/import', true)).toBe(true);
    expect(allowedDestination('/admin/directory', true)).toBe(true);
    expect(allowedDestination('/admin/directory', false)).toBe(false);
    expect(allowedDestination('/admin/sso', false)).toBe(false);
    expect(allowedDestination('/reports/record/schedule/saved', false)).toBe(true);
    expect(allowedDestination('/reports/record/schedule/saved/extra', false)).toBe(false);
  });
});
