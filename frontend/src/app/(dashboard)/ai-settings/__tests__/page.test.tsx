import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AiSettingsPage from '../page';
import { aiApi } from '@/lib/api';

// Mock the API
vi.mock('@/lib/api', () => ({
  aiApi: {
    getSettings: vi.fn(),
    saveSettings: vi.fn(),
    deleteSettings: vi.fn(),
  },
}));

const defaultModels = { anthropic: 'claude-sonnet-5-5', openai: 'gpt-5', openrouter: 'openrouter/auto' };
const empty = { configured: false, provider: null, model: null, apiKeyMasked: null, updatedAt: null, defaultModels };
const stored = { ...empty, configured: true, provider: 'anthropic' as const, model: 'claude-sonnet-5-5', apiKeyMasked: '••••••••WXYZ' };

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AiSettingsPage />
    </QueryClientProvider>
  );
}

describe('AiSettingsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(aiApi.getSettings).mockResolvedValue(empty);
    vi.mocked(aiApi.saveSettings).mockResolvedValue(stored);
    vi.mocked(aiApi.deleteSettings).mockResolvedValue(undefined);
  });

  it.each([
    ['Anthropic', 'anthropic'],
    ['OpenAI', 'openai'],
    ['OpenRouter', 'openrouter'],
  ])('saves an %s key', async (name, provider) => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('radio', { name: new RegExp(`^${name}`) }));
    await user.type(screen.getByLabelText('API key'), 'sk-test-key-123456');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(aiApi.saveSettings).toHaveBeenCalledTimes(1));
    expect(vi.mocked(aiApi.saveSettings).mock.calls[0][0]).toEqual({ provider, model: undefined, apiKey: 'sk-test-key-123456' });
    expect(await screen.findByText(/^Saved/)).toBeInTheDocument();
  });

  it('shows only the masked key and keeps it when the model changes', async () => {
    vi.mocked(aiApi.getSettings).mockResolvedValue(stored);
    const user = userEvent.setup();
    renderPage();

    const key = await screen.findByLabelText('API key');
    expect(key).toHaveValue('');
    expect(key).toHaveAttribute('placeholder', '••••••••WXYZ (leave empty to keep)');

    await user.clear(screen.getByLabelText('Model'));
    await user.type(screen.getByLabelText('Model'), 'claude-opus-5-5');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(aiApi.saveSettings).toHaveBeenCalledTimes(1));
    expect(vi.mocked(aiApi.saveSettings).mock.calls[0][0]).toEqual({ provider: 'anthropic', model: 'claude-opus-5-5', apiKey: undefined });
  });

  it('removes the stored key', async () => {
    vi.mocked(aiApi.getSettings).mockResolvedValue(stored);
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Remove key' }));

    await waitFor(() => expect(aiApi.deleteSettings).toHaveBeenCalledTimes(1));
  });
});
