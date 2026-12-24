import { fail, fakeApi, never, renderPage, signIn } from '@/test/page-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import RequestDetailPage from '@/app/(dashboard)/requests/[id]/page';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useParams: () => ({ id: 'r1' }),
  usePathname: () => '/requests/r1',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/components/RecordAttachments', () => ({ RecordAttachments: () => null }));
vi.mock('@/components/ImportedHistory', () => ({ ImportedHistory: () => null }));

const record = (over: Record<string, unknown> = {}) => ({
  id: 'r1',
  request_number: 'REQ-1',
  status: 'approved',
  priority: 'high',
  form_data: { laptop_size: 14, extras: { dock: true } },
  notes: 'Please hurry',
  cost_center: 'CC-1',
  due_date: '2026-02-01T00:00:00Z',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  completed_at: null,
  catalog_item_id: 'ci1',
  catalog_item_name: 'Laptop',
  catalog_item_description: 'A laptop',
  requester_id: 'u1',
  requester_name: 'Ada',
  requester_email: 'ada@acme.test',
  requested_for_id: 'u2',
  requested_for_name: 'Bob',
  ...over,
});

function setup(over: Record<string, unknown> = {}, routes: Record<string, unknown> = {}) {
  return fakeApi({
    'GET /v1/requests/r1': record(over),
    'GET /v1/users': { data: [{ id: 'u3', name: 'Cy' }] },
    'GET /v1/requests/r1/watch': { watching: false, watchers: 0 },
    'GET /v1/requests/r1/watchers': { watching: false, watchers: 0 },
    ...routes,
  });
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const type = (element: Element, value: string) => fireEvent.change(element, { target: { value } });
const open = async () => {
  renderPage(<RequestDetailPage />);
  await screen.findByRole('heading', { name: /REQ-1/ });
};

beforeEach(() => {
  signIn();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('request detail', () => {
  it('shows a spinner while loading', () => {
    setup({}, { 'GET /v1/requests/r1': never });
    const { container } = renderPage(<RequestDetailPage />);
    expect(container.querySelector('.animate-spin')).toBeInTheDocument();
  });

  it('reports a request that cannot be read', async () => {
    setup({}, {
      'GET /v1/requests/r1': fail(404),
      'GET /v1/requests/r1/approvals': fail(500),
      'GET /v1/requests/r1/comments': fail(500),
      'GET /v1/requests/r1/history': fail(500),
      'GET /v1/users': fail(500),
    });
    renderPage(<RequestDetailPage />);
    expect(await screen.findByText('Failed to load request details')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back to Catalog' })).toBeInTheDocument();
  });

  it('shows the request, its form and people', async () => {
    setup();
    await open();
    expect(screen.getByText('laptop size')).toBeInTheDocument();
    expect(screen.getByText('{"dock":true}')).toBeInTheDocument();
    expect(screen.getByText('Bob')).toBeInTheDocument();
    expect(screen.getByText('CC-1')).toBeInTheDocument();
    expect(screen.getByText('Not assigned')).toBeInTheDocument();
  });

  it('assigns the request to someone', async () => {
    const api = setup();
    await open();
    await screen.findByRole('option', { name: 'Cy' });
    type(screen.getByRole('combobox'), 'u3');
    click('Assign');
    await waitFor(() => expect(api.last('POST', '/v1/requests/r1/assign')?.body).toEqual({ assignedTo: 'u3' }));
  });

  it.each([
    ['approved', 'Start Work', '/v1/requests/r1/start', { assigned_to: 'u3', assignee_name: 'Cy', assignee_email: 'cy@acme.test' }],
    ['in_progress', 'Complete', '/v1/requests/r1/complete', {}],
  ])('moves a %s request with %s and shows a refusal', async (status, button, url, extra) => {
    const api = setup({ status, ...extra });
    await open();
    click(button);
    await waitFor(() => expect(api.sent('POST', url)).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole('button', { name: button })).toBeEnabled());
    api.set(`POST ${url}`, fail(409, 'Already moved'));
    click(button);
    expect(await screen.findByText('Already moved')).toBeInTheDocument();
    click('Dismiss');
    expect(screen.queryByText('Already moved')).not.toBeInTheDocument();
  });

  it('cancels with a reason', async () => {
    const api = setup();
    await open();
    click('Cancel');
    click('Keep Request');
    click('Cancel');
    expect(screen.getByRole('button', { name: 'Cancel Request' })).toBeDisabled();
    type(screen.getByPlaceholderText('Reason for cancellation...'), 'Not needed');
    click('Cancel Request');
    await waitFor(() => expect(api.last('POST', '/v1/requests/r1/cancel')?.body).toEqual({ reason: 'Not needed' }));
    await waitFor(() => expect(screen.queryByPlaceholderText('Reason for cancellation...')).not.toBeInTheDocument());
  });

  it('edits priority, notes and cost centre', async () => {
    const api = setup();
    await open();
    click('Edit');
    type(screen.getAllByRole('combobox')[0], 'low');
    type(screen.getByPlaceholderText('Add additional notes...'), 'Changed');
    type(screen.getByPlaceholderText('Enter cost center...'), 'CC-2');
    click('Save');
    await waitFor(() =>
      expect(api.last('PUT', '/v1/requests/r1')?.body).toEqual({ priority: 'low', notes: 'Changed', costCenter: 'CC-2' }),
    );
    await screen.findByRole('button', { name: 'Edit' });
  });

  it('keeps the editor open when saving fails, then cancels', async () => {
    const api = setup({}, { 'PUT /v1/requests/r1': fail(500, 'Cannot save') });
    await open();
    click('Edit');
    click('Save');
    expect(await screen.findByText('Cannot save')).toBeInTheDocument();
    expect(api.last('PUT', '/v1/requests/r1')?.body).not.toHaveProperty('notes');
    click('Cancel');
    expect(screen.queryByPlaceholderText('Enter cost center...')).not.toBeInTheDocument();
  });

  it('decides a pending approval with a comment', async () => {
    const api = setup({ status: 'pending_approval' }, {
      'GET /v1/requests/r1/approvals': { data: [
        { id: 'ap1', step_name: 'Manager', approver_name: 'Mo', status: 'pending', can_decide: true },
        { id: 'ap2', step_name: 'Finance', status: 'approved', comments: 'Fine', approved_at: '2026-01-02T00:00:00Z' },
        { id: 'ap3', step_name: 'Security', status: 'rejected', rejected_at: '2026-01-03T00:00:00Z' },
      ] },
    });
    await open();
    click(/Approvals/);
    expect((await screen.findAllByText('Pending assignment', { exact: false })).length).toBeGreaterThan(0);
    type(screen.getByPlaceholderText('Add comments (optional)'), 'Yes');
    click('Approve');
    await waitFor(() => expect(api.last('POST', '/v1/requests/r1/approvals/ap1/approve')?.body).toEqual({ comments: 'Yes' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reject' })).toBeEnabled());
    click('Reject');
    await waitFor(() => expect(api.sent('POST', '/v1/requests/r1/approvals/ap1/reject')).toHaveLength(1));
    api.set('POST /v1/requests/r1/approvals/ap1/reject', fail(403, 'Not your step'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reject' })).toBeEnabled());
    click('Reject');
    expect(await screen.findByText('Not your step')).toBeInTheDocument();
    api.set('POST /v1/requests/r1/approvals/ap1/approve', fail(403, 'No approval right'));
    click('Approve');
    expect(await screen.findByText('No approval right')).toBeInTheDocument();
  });

  it('adds internal comments and lists earlier ones', async () => {
    const api = setup({}, {
      'GET /v1/requests/r1/comments': { data: [
        { id: 'c1', content: 'Noted', is_internal: true, user_name: 'Ada', created_at: '2026-01-02T00:00:00Z' },
        { id: 'c2', content: 'Imported', is_internal: false, created_at: '2026-01-02T00:00:00Z' },
        { id: 'c3', content: 'Anonymous', is_internal: false, created_at: '2026-01-02T00:00:00Z' },
      ] },
    });
    await open();
    click(/Comments/);
    expect(await screen.findByText('Noted')).toBeInTheDocument();
    expect(screen.getAllByText('Former user')).toHaveLength(2);
    type(screen.getByPlaceholderText('Add a comment...'), 'Hello');
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.submit(screen.getByPlaceholderText('Add a comment...').closest('form')!);
    await waitFor(() => expect(api.last('POST', '/v1/requests/r1/comments')?.body).toEqual({ content: 'Hello', isInternal: true }));
    api.set('POST /v1/requests/r1/comments', fail(500, 'Comment failed'));
    await waitFor(() => expect(screen.getByPlaceholderText('Add a comment...')).toHaveValue(''));
    type(screen.getByPlaceholderText('Add a comment...'), 'Again');
    fireEvent.submit(screen.getByPlaceholderText('Add a comment...').closest('form')!);
    expect(await screen.findByText('Comment failed')).toBeInTheDocument();
  });

  it('shows the status history and a cancelled request', async () => {
    setup({ status: 'cancelled', cancel_reason: 'Duplicate', completed_at: '2026-01-05T00:00:00Z', assigned_to: 'u3', assignee_name: 'Cy', assignee_email: 'cy@acme.test', notes: null, form_data: {} }, {
      'GET /v1/requests/r1/history': { data: [
        { id: 'h1', from_status: 'submitted', to_status: 'pending_approval', changed_by_name: 'Ada', notes: 'Sent', created_at: '2026-01-02T00:00:00Z' },
        { id: 'h2', from_status: null, to_status: 'submitted', changed_by_name: 'Ada', notes: null, created_at: '2026-01-01T00:00:00Z' },
      ] },
    });
    await open();
    expect(screen.getByText('Duplicate')).toBeInTheDocument();
    expect(screen.getByText('No form data submitted')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    click('History');
    const items = await screen.findAllByRole('listitem');
    expect(within(items[0]).getByText('pending approval')).toBeInTheDocument();
    click(/Approvals/);
    expect(screen.getByText('No approvals required for this request')).toBeInTheDocument();
  });

  it('marks a rejected request', async () => {
    setup({ status: 'rejected', priority: 'low' });
    await open();
    expect(screen.getAllByText('Rejected').length).toBeGreaterThan(0);
  });
});
