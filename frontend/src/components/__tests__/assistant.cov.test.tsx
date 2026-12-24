import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError } from 'axios';
import { api } from '@/lib/api';
import WorkspaceAssistant from '../assistant/workspace-assistant';
import { assistantApi, errorText, type ProviderSettings } from '../assistant/assistant-api';
import { applyPageAction, pageCommand } from '../assistant/page-controls';
import { contextForChat } from '../assistant/use-assistant-thread';
import { allowedDestination, localNavigation, pageTitle } from '../assistant/workspace-navigation';

const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }), usePathname: () => '/issues' }));
vi.mock('@/stores/auth', () => {
  const state = { user: { tenantSlug: 'test', id: 'user', roles: [] } };
  return { useAuthStore: Object.assign((select: (s: unknown) => unknown) => select(state), { getState: () => state, subscribe: () => () => {} }) };
});

const settings: ProviderSettings = {
  activeProvider: 'anthropic',
  providers: [
    { provider: 'openai', model: 'openai-model', configured: false },
    { provider: 'anthropic', model: 'claude-model', configured: true },
  ],
};
const rejected = (status: number, message: string) =>
  new AxiosError('x', 'ERR', undefined, undefined, { status, data: { message } } as never);

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= () => {};
});
beforeEach(() => {
  vi.spyOn(assistantApi, 'settings').mockResolvedValue(settings);
});
afterEach(() => {
  vi.restoreAllMocks();
  document.querySelectorAll('main').forEach((el) => el.remove());
});

async function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <WorkspaceAssistant />
    </QueryClientProvider>,
  );
  await act(async () => {
    window.dispatchEvent(new Event('firelater:open-assistant'));
  });
  return client;
}
const input = () => screen.getByLabelText('Message the assistant');
const click = (name: string | RegExp) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
async function say(text: string) {
  fireEvent.change(input(), { target: { value: text } });
  await act(async () => void fireEvent.keyDown(input(), { key: 'Enter' }));
}

describe('assistant panel', () => {
  it('toggles with Alt+J and closes from the header', async () => {
    await open();
    fireEvent.keyDown(window, { altKey: true, code: 'KeyJ' });
    expect(screen.queryByLabelText('Message the assistant')).toBeNull();
    fireEvent.keyDown(window, { altKey: true, code: 'KeyJ' });
    expect(input()).toBeInTheDocument();
    await click('Close assistant');
    expect(screen.queryByLabelText('Message the assistant')).toBeNull();
  });

  it('reviews a page field change before applying it, and can cancel it', async () => {
    const main = document.createElement('main');
    main.innerHTML = '<label>Title<input type="text"/></label><button type="button">Preview</button>';
    document.body.appendChild(main);
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    const chat = vi.spyOn(assistantApi, 'chat');
    await open();
    await say('set field Title to Printer down');
    expect(screen.getByRole('region', { name: 'Review page action' })).toHaveTextContent('Printer down');
    expect(main.querySelector('input')!.value).toBe('');
    await click('Cancel');
    expect(screen.getByText('Cancelled.')).toBeInTheDocument();
    await say('set field Title to Printer down');
    await click('Apply on page');
    expect(main.querySelector('input')!.value).toBe('Printer down');

    await act(async () => window.dispatchEvent(new Event('firelater:open-assistant')));
    await say('click Preview');
    main.querySelector('button')!.disabled = true;
    await click('Apply on page');
    await waitFor(() => expect(screen.getByText('The page has changed. Ask for the action again.')).toBeInTheDocument());
    expect(chat).not.toHaveBeenCalled();
    await click('Start new conversation');
    expect(screen.getByText('How can I help?')).toBeInTheDocument();
  });

  it('marks a proposal expired on conflict and formats reply text', async () => {
    vi.spyOn(assistantApi, 'chat').mockResolvedValue({
      message: 'Update **INC-1** using `PATCH`.',
      links: [{ label: 'Open issue', href: '/issues/1' }],
      proposal: { id: 'p', method: 'PATCH', path: '/v1/issues/1', expiresAt: new Date().toISOString() },
    });
    vi.spyOn(assistantApi, 'resolveProposal').mockRejectedValue(rejected(409, 'Proposal expired'));
    await open();
    await say('change it');
    expect(screen.getByText('INC-1').tagName).toBe('STRONG');
    expect(screen.getByText('PATCH', { selector: 'code' })).toBeInTheDocument();
    await click('Confirm action');
    expect(screen.getByRole('alert')).toHaveTextContent('Proposal expired');
    expect(screen.getByText('Closed or expired')).toBeInTheDocument();
    await click('Open issue');
    expect(push).toHaveBeenCalledWith('/issues/1');
  });

  it('offers a retry when the provider connection cannot be read', async () => {
    vi.spyOn(assistantApi, 'settings').mockRejectedValueOnce(rejected(500, 'Provider store down'));
    await open();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Provider store down'));
    await say('hello there');
    expect(screen.getByRole('status')).toHaveTextContent('Retry the provider connection');
    await click('Retry connection');
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('switches and removes a saved provider connection', async () => {
    vi.spyOn(assistantApi, 'configure').mockRejectedValue(rejected(400, 'Bad model'));
    const disconnect = vi
      .spyOn(assistantApi, 'disconnect')
      .mockRejectedValueOnce(rejected(500, 'Could not remove'))
      .mockResolvedValue({ ...settings, activeProvider: null });
    await open();
    await waitFor(() => expect(assistantApi.settings).toHaveBeenCalled());
    await click('Provider settings');
    fireEvent.click(await screen.findByRole('button', { name: 'Show API key' }));
    expect(screen.getByLabelText('API key', { exact: true })).toHaveAttribute('type', 'text');
    await click(/Use this connection/);
    expect(screen.getByRole('alert')).toHaveTextContent('Bad model');
    await click('Remove connection');
    await click('Keep key');
    await click('Remove connection');
    await click('Remove key');
    expect(screen.getByRole('alert')).toHaveTextContent('Could not remove');
    await click('Remove key');
    expect(disconnect).toHaveBeenLastCalledWith('anthropic');
    expect(screen.getByRole('status')).toHaveTextContent('Connection removed.');
  });

  it('opens the private action list from a starter and returns', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: { operations: [] } });
    await open();
    await click(/Browse private actions/);
    expect(screen.getByRole('heading', { name: 'Private actions' })).toBeInTheDocument();
    await click('Back to conversation');
    expect(input()).toBeInTheDocument();
  });
});

describe('assistant helpers', () => {
  it('prefers the server message and otherwise explains the failure', () => {
    expect(errorText(rejected(400, 'Server says'))).toBe('Server says');
    expect(errorText(new Error('boom'))).toEqual(expect.any(String));
  });

  it('bounds the context sent to the model', () => {
    const turns = Array.from({ length: 40 }, (_, i) => ({
      id: String(i), role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', content: 'x'.repeat(5000),
    }));
    const context = contextForChat(turns, 'now');
    expect(context.length).toBeLessThan(8);
    expect(context[0].role).toBe('user');
    expect(context.at(-1)).toEqual({ role: 'user', content: 'now' });
    expect(context.every((m) => m.content.length <= 4000)).toBe(true);
  });

  it('refuses unsafe destinations and resolves spoken navigation', () => {
    for (const href of ['https://x.test', '//x', '/issues#a', '/issues?x=1', '/admin/users']) {
      expect(allowedDestination(href, false)).toBe(false);
    }
    expect(allowedDestination('/admin/users', true)).toBe(true);
    expect(localNavigation('search for vpn down', false)).toEqual({ label: 'Search workspace', href: '/search?q=vpn%20down' });
    expect(localNavigation('open the approvals', false)?.href).toBe('/requests/approvals');
    expect(localNavigation('go to /issues/abc', false)).toEqual({ href: '/issues/abc', label: 'Issues' });
    expect(localNavigation('open nowhere', false)).toBeUndefined();
    expect(pageTitle('/nowhere')).toBe('Workspace');
  });

  it('handles selects, links, duplicate names and unusable controls', () => {
    const main = document.createElement('main');
    main.innerHTML =
      '<label for="pr">Priority</label><select id="pr"><option value="1">High</option><option value="2" disabled>Low</option></select>' +
      '<button type="button">Go</button><button type="button">Go</button><a href="/issues" title="Queue">q</a>' +
      '<span id="n">Named</span><button type="button" aria-labelledby="n"></button>' +
      '<input type="checkbox" aria-label="Flag"/><a href="https://elsewhere.test/">Away</a>';
    document.body.appendChild(main);
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    const list = pageCommand('list page controls', '/issues')!.message;
    for (const name of ['Priority (field)', 'Go (button)', 'Go (2) (button)', 'Queue (link)', 'Named (button)', 'Flag (button)']) {
      expect(list).toContain(name);
    }
    expect(list).not.toContain('Away');
    expect(pageCommand('click Missing', '/issues')!.message).toMatch(/unavailable/);
    expect(pageCommand('set field Go to x', '/issues')!.message).toMatch(/Use “click Go”/);
    expect(pageCommand('tell me a joke', '/issues')).toBeUndefined();
    expect(applyPageAction(pageCommand('set field Priority to high', '/issues')!.action!, '/issues')).toBe('Filled Priority.');
    expect(() => applyPageAction(pageCommand('set field Priority to low', '/issues')!.action!, '/issues')).toThrow('listed option');
    expect(applyPageAction(pageCommand('focus Flag', '/issues')!.action!, '/issues')).toBe('Focused Flag.');
    expect(applyPageAction(pageCommand('click Flag', '/issues')!.action!, '/issues')).toBe('Activated Flag.');
    expect((main.querySelector('input[type="checkbox"]') as HTMLInputElement).checked).toBe(true);
  });
});
