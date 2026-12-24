import { fail, fakeApi, never, renderPage, signIn } from '@/test/page-api';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import PortalHome from '@/app/portal/page';
import MyItemsPage from '@/app/portal/items/page';
import PortalTicketPage from '@/app/portal/items/[type]/[id]/page';
import ReportIssuePage from '@/app/portal/report/page';
import RequestSomethingPage from '@/app/portal/request/page';
import PortalLayout from '@/app/portal/layout';
import PortalCatalogItemPage from '@/app/portal/request/[id]/page';
import { useAuthStore } from '@/stores/auth';

const nav = vi.hoisted(() => ({
  router: { push: vi.fn(), replace: vi.fn(), back: vi.fn() },
  params: {} as Record<string, string>,
  pathname: '/portal',
}));
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  useParams: () => nav.params,
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/components/layout/notifications-menu', () => ({
  NotificationsMenu: ({ open, onToggle, onClose }: { open: boolean; onToggle: () => void; onClose: () => void }) => (
    <>
      <button onClick={onToggle}>Notices</button>
      {open && <button onClick={onClose}>Notice panel</button>}
    </>
  ),
}));
vi.mock('@/components/providers/theme-provider', () => ({ AppearanceControl: () => null }));
vi.mock('@/components/catalog/catalog-order', () => ({ default: ({ portal }: { portal?: boolean }) => <p>{portal ? 'portal order form' : 'order form'}</p> }));
vi.mock('@/components/RecordAttachments', () => ({ RecordAttachments: () => null }));

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const type = (element: Element, value: string) => fireEvent.change(element, { target: { value } });
const item = (over: Record<string, unknown> = {}) => ({
  type: 'issue',
  id: 'i1',
  number: 'ISS-1',
  title: 'Broken dock',
  status: 'in_progress',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
  ...over,
});
const page = (data: unknown[], totalPages = 1) => ({ data, pagination: { page: 1, limit: 20, total: data.length, totalPages } });

beforeEach(() => {
  signIn(['requester']);
  nav.router.push.mockClear();
  nav.router.replace.mockClear();
  nav.pathname = '/portal';
});

describe('portal home', () => {
  it('lists open items and searches services and items', async () => {
    const api = fakeApi({
      'GET /v1/portal/items': (call: { params: Record<string, unknown> }) =>
        page(call.params.state === 'open' ? [item()] : [item({ id: 'i2', title: 'Old dock', status: 'closed' })]),
      'GET /v1/catalog/items': page([{ id: 's1', name: 'New dock' }]),
    });
    renderPage(<PortalHome />);
    expect(await screen.findByText('Broken dock')).toBeInTheDocument();
    type(screen.getByRole('searchbox'), ' dock ');
    click('Search');
    expect(await screen.findByRole('link', { name: 'New dock' })).toBeInTheDocument();
    expect(await screen.findByText('Old dock')).toBeInTheDocument();
    expect(api.last('GET', '/v1/catalog/items')?.params.search).toBe('dock');
    type(screen.getByRole('searchbox'), '');
    expect(screen.queryByRole('link', { name: 'New dock' })).not.toBeInTheDocument();
  });

  it('says when nothing is open and nothing matches', async () => {
    fakeApi({ 'GET /v1/portal/items': page([]), 'GET /v1/catalog/items': page([]) });
    renderPage(<PortalHome />);
    expect(await screen.findByText('You have nothing open.')).toBeInTheDocument();
    type(screen.getByRole('searchbox'), 'zzz');
    click('Search');
    expect(await screen.findByText(/Nothing matches/)).toBeInTheDocument();
  });

  it('reports failures', async () => {
    fakeApi({ 'GET /v1/portal/items': fail(500, 'Items down'), 'GET /v1/catalog/items': fail(500, 'Catalog down') });
    renderPage(<PortalHome />);
    await screen.findByRole('alert');
    type(screen.getByRole('searchbox'), 'x');
    click('Search');
    await waitFor(() => expect(screen.getAllByRole('alert').length).toBeGreaterThan(1));
  });

  it('lets an approver decide on waiting requests', async () => {
    signIn(['manager'], ['approvals:read', 'approvals:approve']);
    const api = fakeApi({
      'GET /v1/portal/items': page([]),
      'GET /v1/requests/pending-approvals': { data: [{ id: 'ap1', request_id: 'r1', request_number: 'REQ-1', catalog_item_name: null, requester_name: null, notes: 'Urgent' }] },
    });
    renderPage(<PortalHome />);
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(api.sent('POST', '/v1/requests/r1/approvals/ap1/approve')).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reject' })).toBeEnabled());
    api.set('POST /v1/requests/r1/approvals/ap1/reject', fail(409, 'Already decided'));
    click('Reject');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });
});

describe('my items', () => {
  it('switches between open and closed and pages through them', async () => {
    const api = fakeApi({ 'GET /v1/portal/items': page([item()], 3) });
    renderPage(<MyItemsPage />);
    expect(await screen.findByRole('list', { name: 'Open items' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Broken dock/ })).toHaveAttribute('href', '/portal/items/issue/i1');
    click('Next');
    await waitFor(() => expect(api.last('GET', '/v1/portal/items')?.params.page).toBe(2));
    click('Previous');
    click('Closed');
    expect(await screen.findByRole('list', { name: 'Closed items' })).toBeInTheDocument();
    expect(api.last('GET', '/v1/portal/items')?.params).toMatchObject({ state: 'closed', page: 1 });
  });

  it('shows empty and failed lists', async () => {
    fakeApi({ 'GET /v1/portal/items': page([]) });
    const empty = renderPage(<MyItemsPage />);
    expect(await screen.findByText('No open items.')).toBeInTheDocument();
    empty.unmount();
    fakeApi({ 'GET /v1/portal/items': fail(500, 'Boom') });
    renderPage(<MyItemsPage />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });
});

describe('portal ticket', () => {
  const issue = (over: Record<string, unknown> = {}) => ({
    id: 'i1', status: 'new', issue_number: 'ISS-1', title: 'Broken dock', description: 'No power',
    created_at: '2026-01-01T00:00:00Z', ...over,
  });

  it('rejects an unknown ticket type', () => {
    nav.params = { type: 'change', id: 'x' };
    fakeApi();
    renderPage(<PortalTicketPage />);
    expect(screen.getByRole('alert')).toHaveTextContent('This page does not exist.');
  });

  it('shows loading and a failed read', async () => {
    nav.params = { type: 'issue', id: 'i1' };
    fakeApi({ 'GET /v1/issues/i1': never });
    const loading = renderPage(<PortalTicketPage />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
    loading.unmount();
    fakeApi({ 'GET /v1/issues/i1': fail(404, 'Not yours') });
    renderPage(<PortalTicketPage />);
    expect(await screen.findByRole('link', { name: 'Back to my items' })).toHaveAttribute('href', '/portal/items');
  });

  it('shows the conversation, sends a reply and cancels an issue', async () => {
    nav.params = { type: 'issue', id: 'i1' };
    const api = fakeApi({
      'GET /v1/issues/i1': issue(),
      'GET /v1/issues/i1/comments': { data: [{ id: 'c1', content: 'We are on it', user_name: null, created_at: '2026-01-02T00:00:00Z' }] },
    });
    renderPage(<PortalTicketPage />);
    expect(await screen.findByText('We are on it')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send reply' })).toBeDisabled();
    type(screen.getByLabelText('Your reply'), ' thanks ');
    click('Send reply');
    await waitFor(() => expect(api.last('POST', '/v1/issues/i1/comments')?.body).toEqual({ content: 'thanks' }));
    await waitFor(() => expect(screen.getByLabelText('Your reply')).toHaveValue(''));
    click('Cancel this issue');
    click('Keep it');
    click('Cancel this issue');
    click('Yes, cancel it');
    await waitFor(() => expect(api.sent('POST', '/v1/issues/i1/close')).toHaveLength(1));
  });

  it('cancels a request with a reason and shows refusals', async () => {
    nav.params = { type: 'request', id: 'r1' };
    const api = fakeApi({
      'GET /v1/requests/r1': { id: 'r1', status: 'submitted', request_number: 'REQ-1', notes: 'Blue one', created_at: '2026-01-01T00:00:00Z' },
      'GET /v1/requests/r1/comments': { data: [] },
      'POST /v1/requests/r1/comments': fail(403, 'Closed to replies'),
      'POST /v1/requests/r1/cancel': fail(409, 'Too late'),
    });
    renderPage(<PortalTicketPage />);
    expect(await screen.findByText('No replies yet.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Service request' })).toBeInTheDocument();
    type(screen.getByLabelText('Your reply'), 'hello');
    click('Send reply');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    click('Cancel this request');
    type(screen.getByLabelText('Why?'), ' changed mind ');
    click('Yes, cancel it');
    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(2));
    expect(api.last('POST', '/v1/requests/r1/cancel')?.body).toEqual({ reason: 'changed mind' });
  });

  it('shows the resolution of a closed issue and reopens it', async () => {
    nav.params = { type: 'issue', id: 'i1' };
    const api = fakeApi({
      'GET /v1/issues/i1': issue({ status: 'resolved', resolution_notes: 'Replaced the dock' }),
      'GET /v1/issues/i1/comments': fail(500, 'No comments'),
    });
    renderPage(<PortalTicketPage />);
    expect(await screen.findByText('Replaced the dock')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    click('Reopen');
    await waitFor(() => expect(api.sent('POST', '/v1/issues/i1/reopen')).toHaveLength(1));
  });
});

describe('report an issue', () => {
  const file = new File(['x'], 'shot.png', { type: 'image/png' });
  const submit = () => fireEvent.submit(screen.getByLabelText('What is wrong?').closest('form')!);

  it('needs five characters and shows a refusal', async () => {
    const api = fakeApi({ 'POST /v1/issues': fail(400, 'Title rejected') });
    renderPage(<ReportIssuePage />);
    type(screen.getByLabelText('What is wrong?'), 'abc');
    submit();
    expect(screen.getByRole('alert')).toHaveTextContent('at least 5 characters');
    expect(api.sent('POST', '/v1/issues')).toHaveLength(0);
    type(screen.getByLabelText('What is wrong?'), 'Dock is broken');
    submit();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('creates the issue and opens it', async () => {
    const api = fakeApi({ 'POST /v1/issues': { id: 'i7' } });
    renderPage(<ReportIssuePage />);
    type(screen.getByLabelText('What is wrong?'), ' Dock is broken ');
    type(screen.getByLabelText('Details (optional)'), 'No lights');
    fireEvent.change(screen.getByLabelText(/Screenshots/), { target: { files: [file] } });
    submit();
    await waitFor(() => expect(nav.router.push).toHaveBeenCalledWith('/portal/items/issue/i7'));
    expect(api.last('POST', '/v1/issues')?.body).toEqual({ title: 'Dock is broken', description: 'No lights' });
    expect(api.sent('POST', '/v1/attachments/issue/i7')).toHaveLength(1);
  });

  it('keeps the created issue when an upload fails and retries only the upload', async () => {
    const api = fakeApi({ 'POST /v1/issues': { id: 'i8' }, 'POST /v1/attachments/issue/i8': fail(500) });
    renderPage(<ReportIssuePage />);
    type(screen.getByLabelText('What is wrong?'), 'Dock is broken');
    fireEvent.change(screen.getByLabelText(/Screenshots/), { target: { files: [file] } });
    submit();
    expect(await screen.findByText(/shot.png did not upload/)).toBeInTheDocument();
    click('Continue without the file');
    expect(nav.router.push).toHaveBeenCalledWith('/portal/items/issue/i8');
    submit();
    await waitFor(() => expect(api.sent('POST', '/v1/attachments/issue/i8')).toHaveLength(2));
    expect(api.sent('POST', '/v1/issues')).toHaveLength(1);
  });
});

describe('request something', () => {
  it('lists, searches and pages through services', async () => {
    const api = fakeApi({ 'GET /v1/catalog/items': page([{ id: 's1', name: 'Laptop', short_description: '14 inch' }], 2) });
    renderPage(<RequestSomethingPage />);
    expect(await screen.findByRole('link', { name: /Laptop/ })).toHaveAttribute('href', '/portal/request/s1');
    click('Next');
    await waitFor(() => expect(api.last('GET', '/v1/catalog/items')?.params.page).toBe(2));
    click('Previous');
    type(screen.getByRole('searchbox'), 'lap');
    await waitFor(() => expect(api.last('GET', '/v1/catalog/items')?.params).toMatchObject({ search: 'lap', page: 1 }));
  });

  it('shows empty and failed catalogs', async () => {
    fakeApi({ 'GET /v1/catalog/items': page([]) });
    const empty = renderPage(<RequestSomethingPage />);
    expect(await screen.findByText('No services found.')).toBeInTheDocument();
    empty.unmount();
    fakeApi({ 'GET /v1/catalog/items': fail(500, 'x') });
    renderPage(<RequestSomethingPage />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });
});

describe('portal catalog item', () => {
  it('renders the order form in portal mode', () => {
    renderPage(<PortalCatalogItemPage />);
    expect(screen.getByText('portal order form')).toBeInTheDocument();
  });
});

describe('portal layout', () => {
  const me = (roles: string[]) => ({ id: 'me', name: 'Me', email: 'me@acme.test', tenantSlug: 'acme', roles, permissions: [] });
  const stub = (roles: string[]) => {
    signIn(roles);
    localStorage.setItem('accessToken', 'token');
    useAuthStore.setState({ checkAuth: async () => {} });
    fakeApi({ 'GET /v1/auth/me': me(roles) });
  };

  it('marks the current section, toggles notices and signs out', async () => {
    stub(['requester']);
    const logout = vi.fn().mockResolvedValue(undefined);
    useAuthStore.setState({ logout });
    nav.pathname = '/portal/items/issue/1';
    renderPage(<PortalLayout>content</PortalLayout>);
    expect(await screen.findByRole('link', { name: 'My items' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('link', { name: 'Workspace' })).not.toBeInTheDocument();
    click('Notices');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('button', { name: 'Notice panel' })).not.toBeInTheDocument();
    click('Notices');
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('button', { name: 'Notice panel' })).not.toBeInTheDocument();
    click('Notices');
    click('Notice panel');
    click('Sign out');
    expect(logout).toHaveBeenCalled();
  });

  it('links staff back to the workspace', async () => {
    stub(['agent']);
    renderPage(<PortalLayout>content</PortalLayout>);
    expect(await screen.findByRole('link', { name: 'Workspace' })).toHaveAttribute('href', '/dashboard');
  });

  it('sends a signed-out visitor to sign in', async () => {
    useAuthStore.setState({ isAuthenticated: false, user: null, _hasHydrated: true, checkAuth: async () => {} });
    renderPage(<PortalLayout>content</PortalLayout>);
    await waitFor(() => expect(nav.router.replace).toHaveBeenCalledWith('/login'));
  });
});
