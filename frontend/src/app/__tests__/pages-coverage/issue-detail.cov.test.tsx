import { fail, fakeApi, never, renderPage, signIn } from '@/test/page-api';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import IssuePage from '@/app/(dashboard)/issues/[id]/page';
import IssueEditPage from '@/app/(dashboard)/issues/[id]/edit/page';

const nav = vi.hoisted(() => ({ router: { push: vi.fn(), replace: vi.fn(), back: vi.fn() } }));
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  useParams: () => ({ id: 'i1' }),
  usePathname: () => '/issues/i1',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/components/RecordAttachments', () => ({ RecordAttachments: () => null }));
vi.mock('@/components/ImportedHistory', () => ({ ImportedHistory: () => null }));
vi.mock('@/components/WatchButton', () => ({ WatchButton: () => null }));

const ago = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();
const issue = (over: Record<string, unknown> = {}) => ({
  id: 'i1',
  issue_number: 'ISS-1',
  title: 'Dock broken',
  description: 'No power',
  status: 'new',
  priority: 'high',
  version: 'v1',
  assigned_to: null,
  reporter_name: 'Rita',
  reporter_email: 'rita@acme.test',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
  ...over,
});

function setup(over: Record<string, unknown> = {}, routes: Record<string, unknown> = {}) {
  return fakeApi({
    'GET /v1/issues/i1': issue(over),
    'GET /v1/users': { data: [{ id: 'u1', name: 'Uma', email: 'uma@acme.test' }] },
    'GET /v1/groups': { data: [{ id: 'g1', name: 'Desk' }] },
    'GET /v1/applications': { data: [{ id: 'a1', name: 'Portal app' }] },
    'GET /v1/problems': { data: [{ id: 'p1', problem_number: 'PRB-1', title: 'Power faults' }] },
    'GET /v1/issues/i1/problem': { data: null },
    'GET /v1/issues/i1/history': { data: [] },
    ...routes,
  });
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const type = (element: Element, value: string) => fireEvent.change(element, { target: { value } });
const open = async () => {
  renderPage(<IssuePage />);
  await screen.findByRole('heading', { name: /ISS-1/ });
};

beforeEach(() => {
  signIn();
  nav.router.replace.mockClear();
  nav.router.push.mockClear();
});

describe('issue detail', () => {
  it('shows loading and missing states', async () => {
    setup({}, { 'GET /v1/issues/i1': never });
    const loading = renderPage(<IssuePage />);
    expect(loading.container.querySelector('.animate-spin')).toBeInTheDocument();
    loading.unmount();
    setup({}, { 'GET /v1/issues/i1': fail(404) });
    renderPage(<IssuePage />);
    expect(await screen.findByRole('heading', { name: /not found/i })).toBeInTheDocument();
  });

  it.each([
    ['new', 'Start Working', 'in_progress'],
    ['assigned', 'Start Working', 'in_progress'],
    ['in_progress', 'Put On Hold', 'pending'],
    ['in_progress', 'Resolve', 'resolved'],
    ['pending', 'Resume', 'in_progress'],
    ['resolved', 'Close', 'closed'],
    ['resolved', 'Reopen', 'in_progress'],
    ['pending', 'Close', 'closed'],
  ])('moves a %s issue with %s', async (status, button, next) => {
    const api = setup({ status });
    await open();
    click(button);
    await waitFor(() => expect(api.last('POST', '/v1/issues/i1/status')?.body).toEqual({ status: next }));
  });

  it('assigns a new issue and reports refusals', async () => {
    const api = setup({}, { 'POST /v1/issues/i1/status': fail(403, 'No status right') });
    await open();
    click('Start Working');
    expect(await screen.findByText('No status right')).toBeInTheDocument();
    click('Assign');
    click('Cancel');
    click('Assign');
    fireEvent.click(await screen.findByRole('button', { name: /uma@acme.test/ }));
    await waitFor(() => expect(api.last('POST', '/v1/issues/i1/assign')?.body).toEqual({ assignedTo: 'u1' }));
    api.set('POST /v1/issues/i1/assign', fail(403, 'No assign right'));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Assign Issue' })).not.toBeInTheDocument());
    click('Assign');
    fireEvent.click(screen.getByRole('button', { name: /uma@acme.test/ }));
    expect(await screen.findByText('No assign right')).toBeInTheDocument();
  });

  it('escalates with one idempotency key and shows a failure', async () => {
    const api = setup({ status: 'assigned' }, { 'POST /v1/issues/i1/escalate': fail(500, 'Cannot escalate') });
    await open();
    click(/escalate/i);
    expect(await screen.findByText('Cannot escalate')).toBeInTheDocument();
    api.set('POST /v1/issues/i1/escalate', {});
    click(/escalate/i);
    await waitFor(() => expect(api.sent('POST', '/v1/issues/i1/escalate')).toHaveLength(2));
  });

  it('shows the recorded details and timeline dates', async () => {
    setup({
      status: 'closed', severity: 'S1', urgency: 'high', impact: 'major', sla_breached: true,
      sla_breached_at: '2026-01-03T00:00:00Z', first_response_at: '2026-01-02T00:00:00Z',
      resolved_at: '2026-01-04T00:00:00Z', closed_at: '2026-01-05T00:00:00Z',
      assigned_to: 'u1', assignee_name: 'Uma', assignee_email: 'uma@acme.test',
    });
    await open();
    expect(screen.getByText('Breached')).toBeInTheDocument();
    expect(screen.getByText('SLA Breached At')).toBeInTheDocument();
    expect(screen.getByText('rita@acme.test')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
  });

  it('shows response and resolution due times and what is left', async () => {
    setup({
      status: 'in_progress',
      response_due_at: '2026-01-02T12:00:00Z',
      resolution_due_at: '2026-01-05T12:00:00Z',
      sla: { paused: true, responseBusinessHours: true, resolutionBusinessHours: false, timezone: 'UTC', calendarName: 'Office', responseRemainingMinutes: 90, resolutionRemainingMinutes: -5 },
    });
    await open();
    expect(screen.getByText('Response Due (business hours)')).toBeInTheDocument();
    expect(screen.getByText(/1h 30m of business time left \(clock paused\)/)).toBeInTheDocument();
    expect(screen.getByText(/Overdue by 5m of time/)).toBeInTheDocument();
    expect(screen.getByText('Paused')).toBeInTheDocument();
  });

  it('posts an internal comment and keeps a refused draft', async () => {
    const api = setup({}, {
      'GET /v1/issues/i1/comments': { data: [
        { id: 'c1', content: 'Just checked', user_name: 'Uma', is_internal: true, created_at: ago(2) },
        { id: 'c2', content: 'Older', created_at: ago(90) },
        { id: 'c3', content: 'Oldest', created_at: ago(4000) },
      ] },
    });
    await open();
    expect(await screen.findByText('Just checked')).toBeInTheDocument();
    expect(screen.getByText('1h ago')).toBeInTheDocument();
    expect(screen.getByText('2d ago')).toBeInTheDocument();
    type(screen.getByPlaceholderText('Add a comment...'), 'Internal');
    fireEvent.click(screen.getByRole('checkbox'));
    click(/send|comment|post/i);
    await waitFor(() => expect(api.last('POST', '/v1/issues/i1/comments')?.body).toEqual({ content: 'Internal', isInternal: true }));
    await waitFor(() => expect(screen.getByPlaceholderText('Add a comment...')).toHaveValue(''));
    api.set('POST /v1/issues/i1/comments', fail(500, 'Comment refused'));
    type(screen.getByPlaceholderText('Add a comment...'), 'Again');
    click(/send|comment|post/i);
    expect(await screen.findByText('Comment refused')).toBeInTheDocument();
  });

  it('links a problem and reports a refusal', async () => {
    const api = setup();
    await open();
    const linkProblem = () => fireEvent.click(screen.getAllByRole('button', { name: 'Link' })[0]);
    linkProblem();
    await screen.findByRole('option', { name: /PRB-1/ });
    const [problemSelect, relation] = screen.getAllByRole('combobox');
    type(problemSelect, 'p1');
    type(relation, relation.querySelectorAll('option')[1].value);
    click('Link to Problem');
    await waitFor(() => expect(api.last('POST', '/v1/issues/i1/problem')?.body.problemId).toBe('p1'));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Link to Problem' })).not.toBeInTheDocument());
    api.set('POST /v1/issues/i1/problem', fail(409, 'Already linked'));
    linkProblem();
    type(screen.getAllByRole('combobox')[0], 'p1');
    click('Link to Problem');
    expect(await screen.findByText('Already linked')).toBeInTheDocument();
  });

  it('shows the linked problem and unlinks it', async () => {
    const api = setup({}, {
      'GET /v1/issues/i1/problem': { data: { id: 'p1', problem_number: 'PRB-1', title: 'Power faults', status: 'known_error', is_known_error: true, workaround: 'Use spare' } },
    });
    await open();
    expect(await screen.findByRole('link', { name: /PRB-1/ })).toHaveAttribute('href', '/problems/p1');
    expect(screen.getByText(/Use spare\.\.\./)).toBeInTheDocument();
    click('Unlink');
    await waitFor(() => expect(api.sent('DELETE', '/v1/issues/i1/problem')).toHaveLength(1));
    api.set('DELETE /v1/issues/i1/problem', fail(500, 'Unlink refused'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Unlink' })).toBeEnabled());
    click('Unlink');
    expect(await screen.findByText('Unlink refused')).toBeInTheDocument();
  });

  it('links a knowledge article', async () => {
    const api = setup({}, {
      'GET /v1/kb/issue/i1': { data: [{ id: 'k1', title: 'Dock fixes', summary: 'Power cycle', type: 'how_to' }] },
      'GET /v1/kb': { data: [{ id: 'k2', title: 'Cables', type: 'reference' }] },
      'POST /v1/kb/k2/link': fail(409, 'Already linked article'),
    });
    await open();
    expect(await screen.findByText('Dock fixes')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Link' }).at(-1)!);
    await screen.findByRole('option', { name: /Cables/ });
    type(screen.getByRole('option', { name: /Cables/ }).closest('select')!, 'k2');
    click('Link Article');
    expect(await screen.findByText('Already linked article')).toBeInTheDocument();
    api.set('POST /v1/kb/k2/link', {});
    click('Link Article');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Link Article' })).not.toBeInTheDocument());
  });

  it('saves only the changed fields against the version it read', async () => {
    const api = setup();
    await open();
    click('Edit');
    await screen.findByRole('option', { name: 'Desk' });
    type(screen.getByDisplayValue('Dock broken'), 'Dock is dead');
    type(screen.getByPlaceholderText('Describe the issue...'), 'Still dead');
    const [priority, severity, assignee, group, application] = screen.getAllByRole('combobox');
    type(priority, 'critical');
    type(severity, 'S2');
    type(assignee, 'u1');
    type(group, 'g1');
    type(application, 'a1');
    click('Save');
    await waitFor(() =>
      expect(api.last('PUT', '/v1/issues/i1')?.body).toMatchObject({
        title: 'Dock is dead', priority: 'critical', severity: 'S2', assignedTo: 'u1',
        assignedGroup: 'g1', applicationId: 'a1', expectedVersion: 'v1',
      }),
    );
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeInTheDocument();
  });

  it('lets the editor resolve a conflict, then saves against the latest version', async () => {
    let reads = 0;
    let writes = 0;
    const api = setup({}, {
      'GET /v1/issues/i1': () => issue(reads++ ? { version: 'v2', title: 'Theirs', priority: 'low', assigned_to: 'u1', assigned_group: 'g1', application_id: 'a1' } : {}),
      'PUT /v1/issues/i1': () => (writes++ ? {} : fail(409)),
    });
    await open();
    click('Edit');
    await screen.findByRole('option', { name: 'Desk' });
    type(screen.getByDisplayValue('Dock broken'), 'Mine');
    const [priority, , assignee] = screen.getAllByRole('combobox');
    type(priority, 'critical');
    type(assignee, '');
    click('Save');
    click((await screen.findByRole('button', { name: 'Keep my title' })).getAttribute('aria-label')!);
    click('Use latest priority');
    click('Save');
    await waitFor(() => expect(api.last('PUT', '/v1/issues/i1')?.body).toEqual({ title: 'Mine', expectedVersion: 'v2' }));
  });

  it('asks to save again after two conflicts and then reloads first', async () => {
    let failReload = false;
    const api = setup({}, {
      'GET /v1/issues/i1': () => (failReload ? fail(500) : issue()),
      'PUT /v1/issues/i1': fail(409),
    });
    await open();
    click('Edit');
    type(screen.getByDisplayValue('Dock broken'), 'Mine');
    click('Save');
    expect(await screen.findByText('The issue changed again. Save to check the latest version and retry.')).toBeInTheDocument();
    expect(api.sent('PUT', '/v1/issues/i1')).toHaveLength(2);
    failReload = true;
    click('Save');
    expect(await screen.findByText('Could not load the latest issue. Your draft is here. Try saving again.')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Mine')).toBeInTheDocument();
  });

  it('shows a failed save, then cancels without another request', async () => {
    const api = setup({}, { 'PUT /v1/issues/i1': fail(500, 'Write failed') });
    await open();
    click('Edit');
    type(screen.getByDisplayValue('Dock broken'), 'Mine');
    click('Save');
    expect(await screen.findByText('Write failed')).toBeInTheDocument();
    click('Cancel');
    click('Edit');
    click('Save');
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(api.sent('PUT', '/v1/issues/i1')).toHaveLength(1);
  });

  it('opens straight into editing from the edit route and returns to the record', async () => {
    setup();
    renderPage(<IssueEditPage />);
    await screen.findByDisplayValue('Dock broken');
    click('Cancel');
    expect(nav.router.replace).toHaveBeenCalledWith('/issues/i1');
    const heading = screen.getByRole('heading', { name: /ISS-1/ });
    fireEvent.click(within(heading.closest('.flex.items-center.space-x-4') as HTMLElement).getAllByRole('button')[0]);
    expect(nav.router.back).toHaveBeenCalled();
  });
});
