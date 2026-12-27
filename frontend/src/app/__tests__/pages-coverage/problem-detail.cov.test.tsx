import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { fail, fakeApi, never, renderPage, signIn } from '@/test/page-api';
import ProblemDetailPage from '@/app/(dashboard)/problems/[id]/page';

const nav = vi.hoisted(() => ({ router: { push: vi.fn(), replace: vi.fn(), back: vi.fn() } }));
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  useParams: () => ({ id: 'p1' }),
  usePathname: () => '/problems/p1',
  useSearchParams: () => new URLSearchParams(),
}));

const problem = (over: Record<string, unknown> = {}) => ({
  id: 'p1',
  problem_number: 'PRB-1',
  title: 'Pool exhaustion',
  description: 'Connections run out',
  priority: 'high',
  impact: 'significant',
  urgency: 'high',
  status: 'new',
  problem_type: 'reactive',
  is_known_error: false,
  assigned_to: 'u1',
  assignee_name: 'Ada',
  application_id: 'a1',
  application_name: 'Core API',
  assigned_group: 'g1',
  group_name: 'DBA',
  root_cause: null,
  workaround: null,
  resolution: null,
  rca_data: null,
  created_at: '2024-01-15T10:00:00Z',
  updated_at: '2024-01-16T10:00:00Z',
  ...over,
});

const ago = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();

function setup(over: Record<string, unknown> = {}, routes: Record<string, unknown> = {}) {
  return fakeApi({
    'GET /v1/problems/p1': problem(over),
    'GET /v1/users': { data: [{ id: 'u1', name: 'Ada', email: 'ada@acme.test' }, { id: 'u2', name: 'Bob', email: 'bob@acme.test' }] },
    'GET /v1/groups': { data: [{ id: 'g1', name: 'DBA' }] },
    'GET /v1/applications': { data: [{ id: 'a1', name: 'Core API' }] },
    'GET /v1/issues': { data: [{ id: 'i2', issue_number: 'ISS-2', title: 'Timeouts', status: 'new' }] },
    ...routes,
  });
}

const open = async () => {
  renderPage(<ProblemDetailPage />);
  await screen.findByRole('heading', { name: /PRB-1/ });
};
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const type = (element: HTMLElement, value: string) => fireEvent.change(element, { target: { value } });

beforeEach(() => {
  signIn();
  nav.router.push.mockClear();
});

describe('problem detail', () => {
  it('shows a spinner while loading', () => {
    setup({}, { 'GET /v1/problems/p1': never });
    const { container } = renderPage(<ProblemDetailPage />);
    expect(container.querySelector('.animate-spin')).toBeInTheDocument();
  });

  it('offers a way back when the problem cannot be read', async () => {
    setup({}, { 'GET /v1/problems/p1': fail(404) });
    renderPage(<ProblemDetailPage />);
    await screen.findByText('Problem not found');
    click('Back to Problems');
    expect(nav.router.push).toHaveBeenCalledWith('/problems');
  });

  it('assigns a new problem and starts the investigation', async () => {
    const api = setup();
    await open();
    click('Assign');
    fireEvent.click(await screen.findByRole('button', { name: /bob@acme.test/ }));
    await waitFor(() => expect(api.last('POST', '/v1/problems/p1/assign')?.body).toEqual({ assigneeId: 'u2' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /bob@acme.test/ })).not.toBeInTheDocument());
    click('Start Investigation');
    await waitFor(() => expect(api.last('PUT', '/v1/problems/p1/status')?.body).toEqual({ status: 'investigating' }));
  });

  it('reports failures from assigning, status changes and linking', async () => {
    setup({ status: 'assigned' }, {
      'PUT /v1/problems/p1/status': fail(400, 'Status refused'),
      'POST /v1/issues/i2/problem': fail(400, 'Link refused'),
    });
    await open();
    click('Start Investigation');
    expect(await screen.findByText('Status refused')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Link Issue' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: /ISS-2/ }));
    expect(await screen.findByText('Link refused')).toBeInTheDocument();
  });

  it('reports a refused assignment', async () => {
    setup({}, { 'POST /v1/problems/p1/assign': fail(403, 'Not allowed to assign') });
    await open();
    click('Assign');
    fireEvent.click(await screen.findByRole('button', { name: /bob@acme.test/ }));
    expect(await screen.findByText('Not allowed to assign')).toBeInTheDocument();
  });

  it.each([
    ['root_cause_identified', 'Mark Resolved', 'resolved'],
    ['known_error', 'Mark Resolved', 'resolved'],
    ['resolved', 'Close', 'closed'],
    ['resolved', 'Reopen', 'investigating'],
  ])('moves a %s problem with %s', async (status, button, next) => {
    const api = setup({ status });
    await open();
    click(button);
    await waitFor(() => expect(api.last('PUT', '/v1/problems/p1/status')?.body).toEqual({ status: next }));
  });

  it('converts to a known error and shows the refusal when it fails', async () => {
    const api = setup({ status: 'root_cause_identified', is_known_error: true }, {
      'POST /v1/problems/p1/convert-to-known-error': fail(400, 'Root cause missing'),
    });
    await open();
    expect(screen.getByText('KEDB')).toBeInTheDocument();
    click('Convert to Known Error');
    expect(await screen.findByText('Root cause missing')).toBeInTheDocument();
    expect(api.sent('POST', '/v1/problems/p1/convert-to-known-error')).toHaveLength(1);
  });

  it('adds internal and public comments and lists existing ones with their age', async () => {
    const api = setup({}, {
      'GET /v1/problems/p1/comments': { data: [
        { id: 'c1', content: 'Fresh note', user_name: 'Ada', is_internal: true, created_at: ago(5) },
        { id: 'c2', content: 'Hours old', user_name: null, is_internal: false, created_at: ago(180) },
        { id: 'c3', content: 'Days old', user_name: 'Bob', is_internal: false, created_at: ago(3 * 24 * 60) },
      ] },
    });
    await open();
    expect(await screen.findByText('Fresh note')).toBeInTheDocument();
    expect(screen.getByText('Unknown User')).toBeInTheDocument();
    expect(screen.getByText('5m ago')).toBeInTheDocument();
    expect(screen.getByText('3h ago')).toBeInTheDocument();
    expect(screen.getByText('3d ago')).toBeInTheDocument();
    type(screen.getByPlaceholderText('Add a comment...'), 'Looking now');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Internal note' }));
    click('Send');
    await waitFor(() =>
      expect(api.last('POST', '/v1/problems/p1/comments')?.body).toEqual({ content: 'Looking now', isInternal: true }),
    );
    await waitFor(() => expect(screen.getByPlaceholderText('Add a comment...')).toHaveValue(''));
  });

  it('keeps the draft when a comment is refused and hides the form from readers', async () => {
    setup({}, { 'POST /v1/problems/p1/comments': fail(500, 'Comment store down') });
    await open();
    type(screen.getByPlaceholderText('Add a comment...'), 'Draft');
    click('Send');
    expect(await screen.findByText('Comment store down')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Add a comment...')).toHaveValue('Draft');
  });

  it('hides the comment form without update permission', async () => {
    signIn(['requester']);
    setup();
    await open();
    expect(screen.queryByPlaceholderText('Add a comment...')).not.toBeInTheDocument();
    expect(await screen.findByText('No comments yet')).toBeInTheDocument();
  });

  it('lists linked issues and unlinks one', async () => {
    const api = setup({}, {
      'GET /v1/problems/p1/issues': { data: [{ id: 'l1', issue_id: 'i9', issue_number: 'ISS-9', issue_title: 'Slow page', relationship_type: 'caused_by' }] },
      'DELETE /v1/issues/i9/problem': fail(500, 'Unlink refused'),
    });
    await open();
    fireEvent.click(await screen.findByRole('button', { name: 'Linked Issues (1)' }));
    const link = screen.getByRole('link', { name: 'ISS-9' });
    expect(link).toHaveAttribute('href', '/issues/i9');
    const row = link.closest('div.flex.items-center.justify-between') as HTMLElement;
    fireEvent.click(within(row).getByRole('button'));
    expect(await screen.findByText('Unlink refused')).toBeInTheDocument();
    expect(api.sent('DELETE', '/v1/issues/i9/problem')).toHaveLength(1);
  });

  it('shows history, the worklog tab and empty lists', async () => {
    setup({}, {
      'GET /v1/problems/p1/history': { data: [
        { id: 'h1', from_status: 'new', to_status: 'investigating', reason: 'Started work', changed_by_name: 'Ada', changed_at: ago(10) },
        { id: 'h2', from_status: null, to_status: 'new', changed_by_name: null, changed_at: ago(20) },
      ] },
    });
    await open();
    click('History');
    expect(await screen.findByText(/Started work/)).toBeInTheDocument();
    expect(screen.getByText(/by System/)).toBeInTheDocument();
    click('Work log');
    expect(screen.getByRole('button', { name: 'Work log' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Linked Issues (0)' }));
    expect(screen.getByRole('button', { name: 'Linked Issues (0)' })).toBeInTheDocument();
    click('Comments');
    expect(screen.getByText('No comments yet')).toBeInTheDocument();
  });

  it('links a published knowledge article', async () => {
    const api = setup({}, {
      'GET /v1/kb/problem/p1': { data: [{ id: 'k1', title: 'Old runbook', summary: 'Restart it', type: 'troubleshooting' }, { id: 'k3', title: 'Guide', type: 'how_to' }, { id: 'k4', title: 'Known', type: 'known_error' }, { id: 'k5', title: 'Ref', type: 'reference' }] },
      'GET /v1/kb': { data: [{ id: 'k2', title: 'Pool tuning', type: 'how_to' }] },
    });
    await open();
    fireEvent.click(await screen.findByRole('button', { name: 'KB Articles (4)' }));
    expect(screen.getByRole('link', { name: /Old runbook/ })).toHaveAttribute('href', '/knowledge-base/k1');
    click('Link Article');
    const select = (await screen.findByRole('option', { name: /Choose an article/ })).closest('select')!;
    await screen.findByRole('option', { name: /Pool tuning/ });
    type(select, 'k2');
    fireEvent.click(screen.getAllByRole('button', { name: 'Link Article' }).at(-1)!);
    await waitFor(() => expect(api.last('POST', '/v1/kb/k2/link')?.body).toMatchObject({ problemId: 'p1' }));
    await waitFor(() => expect(screen.queryByRole('option', { name: /Choose an article/ })).not.toBeInTheDocument());
  });

  it('saves a root cause and marks an investigating problem as identified', async () => {
    const api = setup({ status: 'investigating' });
    await open();
    click('Document Root Cause');
    type(screen.getByPlaceholderText('Describe the root cause of this problem...'), 'Leaked handles');
    click('Save Root Cause');
    await waitFor(() =>
      expect(api.last('PUT', '/v1/problems/p1')?.body).toMatchObject({ rootCause: 'Leaked handles', expectedFields: { rootCause: null } }),
    );
    await waitFor(() =>
      expect(api.last('PUT', '/v1/problems/p1/status')?.body).toEqual({ status: 'root_cause_identified' }),
    );
  });

  it('saves a workaround, and shows stored analysis text', async () => {
    const api = setup({ root_cause: 'Known leak', workaround: 'Restart', resolution: 'Patched' });
    await open();
    expect(screen.getByText('Known leak')).toBeInTheDocument();
    expect(screen.getByText('Patched')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' }).at(-1)!);
    type(screen.getByPlaceholderText(/workaround/i), 'Restart twice');
    click('Save Workaround');
    await waitFor(() => expect(api.last('PUT', '/v1/problems/p1')?.body).toMatchObject({ workaround: 'Restart twice' }));
  });

  it('asks which root cause to keep after a concurrent edit', async () => {
    let reads = 0;
    setup({}, {
      'GET /v1/problems/p1': () => problem(reads++ ? { root_cause: 'Theirs' } : {}),
      'PUT /v1/problems/p1': fail(409, 'Conflict'),
    });
    await open();
    fireEvent.click(screen.getAllByRole('button', { name: 'Add' })[0]);
    type(screen.getByPlaceholderText('Describe the root cause of this problem...'), 'Mine');
    click('Save Root Cause');
    fireEvent.click(await screen.findByRole('button', { name: 'Keep my edit' }));
    expect(screen.getByPlaceholderText('Describe the root cause of this problem...')).toHaveValue('Mine');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByPlaceholderText('Describe the root cause of this problem...')).not.toBeInTheDocument();
  });

  it('shows why a workaround could not be saved', async () => {
    setup({}, { 'PUT /v1/problems/p1': fail(500, 'Write failed') });
    await open();
    fireEvent.click(screen.getAllByRole('button', { name: 'Add' })[1]);
    type(screen.getByPlaceholderText(/workaround/i), 'x');
    click('Save Workaround');
    expect(await screen.findByRole('alert')).toHaveTextContent('Write failed');
    click('Cancel');
  });

  it('saves only the changed fields from edit mode', async () => {
    const api = setup();
    await open();
    click('Edit');
    await screen.findByRole('option', { name: 'DBA' });
    type(screen.getByPlaceholderText('Problem title'), 'Pool exhaustion at noon');
    type(screen.getByPlaceholderText('Describe the problem...'), 'More detail');
    const [priority, impact, urgency, assignee, group, application] = screen.getAllByRole('combobox');
    type(priority, 'critical');
    type(impact, '');
    type(urgency, 'immediate');
    type(assignee, 'u2');
    type(group, '');
    type(application, '');
    click('Save');
    await waitFor(() =>
      expect(api.last('PUT', '/v1/problems/p1')?.body).toMatchObject({
        title: 'Pool exhaustion at noon',
        priority: 'critical',
        impact: null,
        assignedTo: 'u2',
        assignedGroup: null,
        expectedFields: { title: 'Pool exhaustion', priority: 'high' },
      }),
    );
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeInTheDocument();
  });

  it('leaves edit mode without a request when nothing changed, and on cancel', async () => {
    const api = setup();
    await open();
    click('Edit');
    click('Save');
    click('Edit');
    click('Cancel');
    expect(api.sent('PUT', '/v1/problems/p1')).toHaveLength(0);
    expect(screen.queryByPlaceholderText('Problem title')).not.toBeInTheDocument();
  });

  it('lets the editor resolve conflicting fields after a concurrent edit', async () => {
    let reads = 0;
    setup({}, {
      'GET /v1/problems/p1': () => problem(reads++ ? { title: 'Theirs', description: 'Their text' } : {}),
      'PUT /v1/problems/p1': fail(409, 'Conflict'),
    });
    await open();
    click('Edit');
    type(screen.getByPlaceholderText('Problem title'), 'Mine');
    type(screen.getByPlaceholderText('Describe the problem...'), 'My text');
    click('Save');
    await screen.findByText('Choose which changes to save');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    click('Keep my title');
    click('Use latest description');
    expect(screen.getByPlaceholderText('Problem title')).toHaveValue('Mine');
    expect(screen.getByPlaceholderText('Describe the problem...')).toHaveValue('Their text');
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it.each([
    ['a plain failure', fail(500, 'Server broke'), problem(), 'Server broke'],
    ['a conflict that changed nothing edited', fail(409), problem(), 'The problem changed. Review the current fields and save your edit.'],
    ['a conflict it cannot reload', fail(409), fail(500), 'Could not load the latest problem. Your draft is here. Try saving again.'],
  ])('explains %s while editing', async (_name, saveResult, reload, message) => {
    let reads = 0;
    setup({}, {
      'GET /v1/problems/p1': () => (reads++ ? reload : problem()),
      'PUT /v1/problems/p1': saveResult,
    });
    await open();
    click('Edit');
    type(screen.getByPlaceholderText('Problem title'), 'Mine');
    click('Save');
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Problem title')).toHaveValue('Mine');
  });

  it('records five whys, fishbone causes and a summary', async () => {
    const api = setup({ rca_data: { fiveWhys: [{ why: 'Why down?', answer: 'Pool' }], fishbone: { people: ['Oncall gap'] }, summary: 'Old' } });
    await open();
    click('RCA Tools');
    expect(screen.getByDisplayValue('Why down?')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save 5 Whys' })).toBeDisabled();
    type(screen.getByPlaceholderText('Why did this problem occur?'), 'Why slow?');
    type(screen.getAllByPlaceholderText('Enter the answer to this Why question...')[0], 'Leak');
    click('Save 5 Whys');
    await waitFor(() =>
      expect(api.last('PUT', '/v1/problems/p1')?.body.rcaPatch.fiveWhys).toEqual([{ why: 'Why slow?', answer: 'Leak' }]),
    );
    expect(await screen.findByText('5 Whys analysis saved')).toBeInTheDocument();

    const inputs = screen.getAllByPlaceholderText('Add cause...');
    type(inputs[1], 'No review');
    fireEvent.keyDown(inputs[1], { key: 'Enter' });
    type(inputs[2], 'Old disk');
    fireEvent.click(within(inputs[2].closest('.flex') as HTMLElement).getByRole('button'));
    expect(screen.getByText('No review')).toBeInTheDocument();
    const gap = screen.getByText('Oncall gap').closest('div')!;
    fireEvent.click(within(gap as HTMLElement).getByRole('button'));
    expect(screen.queryByText('Oncall gap')).not.toBeInTheDocument();
    click('Save Fishbone');
    await waitFor(() =>
      expect(api.last('PUT', '/v1/problems/p1')?.body.rcaPatch.fishbone).toMatchObject({ people: [], process: ['No review'], equipment: ['Old disk'] }),
    );
    expect(await screen.findByText('Fishbone diagram saved')).toBeInTheDocument();

    type(screen.getByDisplayValue('Old'), 'New summary');
    click('Save All RCA Data');
    expect(await screen.findByText('All RCA data saved successfully')).toBeInTheDocument();
    expect(api.last('PUT', '/v1/problems/p1')?.body.rcaPatch.summary).toBe('New summary');
  });

  it('asks which analysis to keep after a concurrent change', async () => {
    let reads = 0;
    setup({ rca_data: { summary: 'Old' } }, {
      'GET /v1/problems/p1': () => problem({ rca_data: { summary: reads++ ? 'Theirs' : 'Old' } }),
      'PUT /v1/problems/p1': fail(409),
    });
    await open();
    click('RCA Tools');
    type(screen.getByDisplayValue('Old'), 'Mine');
    click('Save All RCA Data');
    click(((await screen.findByRole('button', { name: 'Keep my analysis' })).textContent) as string);
    expect(screen.getByDisplayValue('Mine')).toBeInTheDocument();
    click('Save All RCA Data');
    expect(await screen.findByText('The problem changed. Save the analysis again using the latest record.')).toBeInTheDocument();
  });

  it('can discard the draft analysis for the latest one', async () => {
    let reads = 0;
    setup({ rca_data: { summary: 'Old' } }, {
      'GET /v1/problems/p1': () => problem({ rca_data: { summary: reads++ ? 'Theirs' : 'Old' } }),
      'PUT /v1/problems/p1': fail(409),
    });
    await open();
    click('RCA Tools');
    type(screen.getByDisplayValue('Old'), 'Mine');
    click('Save All RCA Data');
    fireEvent.click(await screen.findByRole('button', { name: 'Use latest analysis' }));
    expect(screen.getByDisplayValue('Theirs')).toBeInTheDocument();
  });

  it.each([
    ['a server error', fail(500, 'RCA failed'), problem(), 'RCA failed'],
    ['a conflict it cannot reload', fail(409), fail(500), 'Could not load the latest analysis. Your draft is here. Try saving again.'],
  ])('keeps the analysis draft after %s', async (_name, saveResult, reload, message) => {
    let reads = 0;
    setup({}, {
      'GET /v1/problems/p1': () => (reads++ ? reload : problem()),
      'PUT /v1/problems/p1': saveResult,
    });
    await open();
    click('RCA Tools');
    type(screen.getByPlaceholderText('Why did this problem occur?'), 'Mine');
    click('Save 5 Whys');
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByDisplayValue('Mine')).toBeInTheDocument();
  });
});
