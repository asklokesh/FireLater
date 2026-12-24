import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const get = vi.fn();
const post = vi.fn();
const del = vi.fn();
vi.mock('@/lib/api', async () => ({
  ...(await vi.importActual<object>('@/lib/api')),
  api: {
    get: (...args: unknown[]) => get(...args),
    post: (...args: unknown[]) => post(...args),
    delete: (...args: unknown[]) => del(...args),
  },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a>,
}));
vi.mock('@/stores/auth', () => ({ usePermission: () => true }));
const createIssue = vi.fn();
const createArticle = vi.fn();
vi.mock('@/hooks/useApi', () => ({
  useCreateIssue: () => ({ mutateAsync: createIssue, isPending: false }),
  useApplications: () => ({ data: { data: [] } }),
  useUsers: () => ({ data: { data: [] } }),
  useGroups: () => ({ data: { data: [] } }),
  useCreateKBArticle: () => ({ mutateAsync: createArticle, isPending: false }),
  useKBCategories: () => ({ data: [] }),
}));

import { ArticleSuggestions } from '../ArticleSuggestions';
import { TicketArticles } from '../TicketArticles';
import NewIssuePage from '@/app/(dashboard)/issues/new/page';
import NewArticlePage from '@/app/(dashboard)/knowledge-base/new/page';
import NotFound from '@/app/not-found';

const article = { id: 'a1', title: 'Clear a stuck printer queue', summary: 'Restart the spooler.' };
const suggestCalls = () => get.mock.calls.filter(([url]) => url === '/v1/kb/suggest');
const wrap = (node: ReactNode) => <QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>;

beforeEach(() => {
  vi.clearAllMocks();
  get.mockImplementation(async (url: string) => ({ data: { data: url === '/v1/kb/suggest' ? [article] : [] } }));
  post.mockResolvedValue({ data: {} });
  del.mockResolvedValue({ data: {} });
  window.history.replaceState({}, '', '/');
});
afterEach(() => vi.useRealTimers());

describe('suggestions while typing', () => {
  it('waits for three words and 300 ms, and cancels the request it replaces', async () => {
    vi.useFakeTimers();
    get.mockImplementation(() => new Promise(() => {}));
    const view = render(<ArticleSuggestions title="printer queue" source="issue_form" onSolved={vi.fn()} />);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(suggestCalls()).toHaveLength(0);

    view.rerender(<ArticleSuggestions title="printer queue is" source="issue_form" onSolved={vi.fn()} />);
    await act(() => vi.advanceTimersByTimeAsync(299));
    expect(suggestCalls()).toHaveLength(0);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(suggestCalls()).toHaveLength(1);

    view.rerender(<ArticleSuggestions title="printer queue is stuck" source="issue_form" onSolved={vi.fn()} />);
    expect(suggestCalls()[0][1].signal.aborted).toBe(true);
  });

  it('"This solved my problem" records the deflection and closes the form', async () => {
    const solved = vi.fn();
    render(<ArticleSuggestions title="printer queue is stuck" description="Nothing prints" source="portal" onSolved={solved} />);
    fireEvent.click(await screen.findByRole('button', { name: 'This solved my problem' }));
    await waitFor(() => expect(solved).toHaveBeenCalled());
    expect(post).toHaveBeenCalledWith('/v1/kb/a1/deflect', { searchText: 'printer queue is stuck — Nothing prints', source: 'portal' });
    expect(createIssue).not.toHaveBeenCalled();
  });

  it.each([
    ['fail', () => Promise.reject(new Error('down'))],
    ['never answer', () => new Promise(() => {})],
  ])('the issue form still submits when suggestions %s', async (_mode, behaviour) => {
    get.mockImplementation(behaviour);
    render(<NewIssuePage />);
    fireEvent.change(screen.getByPlaceholderText(/brief summary/i), { target: { value: 'printer queue is stuck' } });
    fireEvent.change(screen.getByPlaceholderText(/detailed description/i), { target: { value: 'Nothing comes out at all.' } });
    await waitFor(() => expect(suggestCalls().length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: 'Create Issue' }));
    await waitFor(() => expect(createIssue).toHaveBeenCalled());
  });
});

describe('agent panel', () => {
  it('links, replies and removes', async () => {
    get.mockResolvedValue({ data: { data: [{ id: 'a2', title: 'Another fix' }] } });
    const changed = vi.fn();
    render(<TicketArticles kind="issue" ticketId="i1" linked={[article]} onChanged={changed} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Link: Another fix' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/v1/kb/a2/link', { issueId: 'i1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Link and reply: Another fix' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/v1/kb/a2/link-and-reply', { issueId: 'i1' }));
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Remove link: Clear a stuck printer queue' }));
    await waitFor(() => expect(del).toHaveBeenCalledWith('/v1/kb/a1/link/issue/i1'));
  });
});

describe('article from a resolved issue', () => {
  it('prefills from description and resolution notes without reading comments', async () => {
    window.history.replaceState({}, '', '/knowledge-base/new?issue=i1');
    get.mockResolvedValue({ data: {
      id: 'i1', issue_number: 'ISS-1', title: 'Printer queue stuck', description: 'Jobs stay queued.',
      resolution_notes: 'Restarted the spooler.',
    } });
    render(wrap(<NewArticlePage />));
    expect(await screen.findByDisplayValue('Printer queue stuck')).toBeInTheDocument();
    const content = document.querySelector<HTMLTextAreaElement>('#content')!.value;
    expect(content).toContain('Jobs stay queued.');
    expect(content).toContain('Restarted the spooler.');
    expect(get.mock.calls.map(([url]) => url)).toEqual(['/v1/issues/i1']);

    fireEvent.submit(screen.getByRole('form'));
    await waitFor(() => expect(createArticle).toHaveBeenCalledWith(expect.objectContaining({ relatedIssueId: 'i1' })));
    expect(createArticle.mock.calls[0][0]).not.toHaveProperty('status');
  });
});

describe('knowledge base links', () => {
  it('the not-found page opens the knowledge base', () => {
    render(<NotFound />);
    expect(screen.getByRole('link', { name: 'Check the Knowledge Base' })).toHaveAttribute('href', '/knowledge-base');
  });
});
