import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChatPanel, recordHref } from '../chat-panel';

const chat = vi.fn();
const runAction = vi.fn();
let settings: { configured: boolean; provider: string | null; model: string | null };

vi.mock('@/hooks/useApi', () => ({
  useAiSettings: () => ({ data: settings, isError: false }),
  useAiChat: () => ({ mutateAsync: chat, isPending: false, reset: vi.fn() }),
  useRunAiAction: () => ({ mutateAsync: runAction }),
  getErrorMessage: (e: Error) => e.message,
}));

const ID = '4f1b3b3e-8f52-4c53-9d0e-0d5c3b1f0a11';

async function openAndSend(text: string) {
  const user = userEvent.setup();
  render(<ChatPanel />);
  await user.click(screen.getByRole('button', { name: 'Open AI assistant' }));
  await user.type(screen.getByLabelText('Message the assistant'), `${text}{Enter}`);
  return user;
}

describe('ChatPanel', () => {
  beforeEach(() => {
    chat.mockReset();
    runAction.mockReset();
    settings = { configured: true, provider: 'anthropic', model: 'claude-sonnet-5-5' };
  });

  it('points a user without a key to the settings page', async () => {
    settings = { configured: false, provider: null, model: null };
    const user = userEvent.setup();
    render(<ChatPanel />);
    await user.click(screen.getByRole('button', { name: 'Open AI assistant' }));

    expect(screen.getByRole('link', { name: 'Set up assistant' })).toHaveAttribute('href', '/ai-settings');
    expect(screen.getByLabelText('Message the assistant')).toBeDisabled();
  });

  it('sends the message and links the record that was created', async () => {
    chat.mockResolvedValue({
      message: 'Raised it.',
      actions: [{ tool: 'create_issue', method: 'POST', path: '/v1/issues', status: 201, ok: true, recordId: ID, recordNumber: 'ISS-00007' }],
      pendingActions: [],
    });

    await openAndSend('VPN is down');

    expect(chat).toHaveBeenCalledWith([{ role: 'user', content: 'VPN is down' }]);
    expect(await screen.findByText('Raised it.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Created ISS-00007/ })).toHaveAttribute('href', `/issues/${ID}`);
  });

  it('runs a queued action only after approval and tells the model the outcome', async () => {
    const pending = { id: 'p1', method: 'DELETE', path: `/v1/issues/${ID}` };
    chat.mockResolvedValue({ message: 'Please approve.', actions: [], pendingActions: [pending] });
    runAction.mockResolvedValue({ status: 204, ok: true });

    const user = await openAndSend('Delete it');
    await screen.findByText('Needs your approval');
    expect(runAction).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Approve' }));
    expect(runAction).toHaveBeenCalledWith(expect.objectContaining(pending));
    expect(await screen.findByText('Done (204)')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Message the assistant'), 'thanks{Enter}');
    expect(chat.mock.calls[1][0][1].content).toContain('approved by the user and done (204)');
  });

  it('shows a failure without sending it back as something the assistant said', async () => {
    chat.mockRejectedValueOnce(new Error('Anthropic rejected the API key.'));
    chat.mockResolvedValue({ message: 'Hi.', actions: [], pendingActions: [] });

    const user = await openAndSend('hello');
    expect(await screen.findByText('Anthropic rejected the API key.')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Message the assistant'), 'again{Enter}');
    expect(chat.mock.calls[1][0]).toEqual([
      { role: 'user', content: 'hello' },
      { role: 'user', content: 'again' },
    ]);
  });

  it('only links successful writes to records that have a page', () => {
    const base = { tool: 't', status: 200, ok: true };
    expect(recordHref({ ...base, method: 'POST', path: `/v1/issues/${ID}/comments`, recordId: 'comment' })).toBe(`/issues/${ID}`);
    expect(recordHref({ ...base, method: 'DELETE', path: `/v1/issues/${ID}` })).toBeUndefined();
    expect(recordHref({ ...base, method: 'GET', path: '/v1/issues' })).toBeUndefined();
    expect(recordHref({ ...base, method: 'POST', path: '/v1/oncall/schedules', recordId: ID })).toBeUndefined();
  });
});
