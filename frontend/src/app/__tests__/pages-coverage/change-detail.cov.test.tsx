import { fail, fakeApi, never, renderPage, signIn } from '@/test/page-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import ChangeDetailPage from '@/app/(dashboard)/changes/[id]/page';

const nav = vi.hoisted(() => ({ router: { push: vi.fn(), replace: vi.fn(), back: vi.fn() } }));
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  useParams: () => ({ id: 'c1' }),
  usePathname: () => '/changes/c1',
  useSearchParams: () => new URLSearchParams(),
}));

const change = (over: Record<string, unknown> = {}) => ({
  id: 'c1',
  change_number: 'CHG-1',
  title: 'Upgrade API',
  description: 'Move to v2',
  justification: 'Support ends',
  type: 'normal',
  risk_level: 'medium',
  impact: 'moderate',
  status: 'draft',
  revision: 'r1',
  planned_start: '2026-01-15T14:00:00Z',
  planned_end: '2026-01-15T16:00:00Z',
  implementation_plan: 'Deploy',
  rollback_plan: 'Revert',
  test_plan: 'Smoke',
  requester_name: 'Ada',
  created_at: '2026-01-10T10:00:00Z',
  updated_at: '2026-01-10T10:00:00Z',
  ...over,
});
const ago = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();

function setup(over: Record<string, unknown> = {}, routes: Record<string, unknown> = {}) {
  return fakeApi({
    'GET /v1/changes/c1': change(over),
    'GET /v1/users': { data: [{ id: 'u1', name: 'Ida Impl' }] },
    'GET /v1/groups': { data: [{ id: 'g1', name: 'Platform' }] },
    'GET /v1/applications': { data: [{ id: 'a1', name: 'Core API' }] },
    'GET /v1/changes/c1/attachments': { attachments: [] },
    'GET /v1/changes/c1/import-history': { events: [] },
    ...routes,
  });
}
const open = async () => {
  renderPage(<ChangeDetailPage />);
  await screen.findByRole('heading', { name: /CHG-1/ });
};
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const type = (element: HTMLElement, value: string) => fireEvent.change(element, { target: { value } });

beforeEach(() => {
  signIn();
  nav.router.push.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('change detail', () => {
  it('shows a spinner while loading', () => {
    setup({}, { 'GET /v1/changes/c1': never });
    const { container } = renderPage(<ChangeDetailPage />);
    expect(container.querySelector('.animate-spin')).toBeInTheDocument();
  });

  it('offers a way back when the change cannot be read', async () => {
    setup({}, { 'GET /v1/changes/c1': fail(404) });
    renderPage(<ChangeDetailPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Back to Changes' }));
    expect(nav.router.push).toHaveBeenCalledWith('/changes');
  });

  it.each([
    ['draft', 'Submit for Approval', 'POST', '/v1/changes/c1/submit'],
    ['submitted', 'Approve', 'POST', '/v1/changes/c1/approve'],
    ['approved', 'Schedule', 'POST', '/v1/changes/c1/schedule'],
    ['scheduled', 'Start Implementation', 'POST', '/v1/changes/c1/start'],
    ['implementing', 'Complete Successfully', 'POST', '/v1/changes/c1/complete'],
  ])('moves a %s change with %s and reloads it', async (status, button, method, url) => {
    const api = setup({ status });
    await open();
    click(button);
    await waitFor(() => expect(api.sent(method, url)).toHaveLength(1));
    await waitFor(() => expect(api.sent('GET', '/v1/changes/c1').length).toBeGreaterThan(1));
  });

  it.each([
    ['submitted', 'Reject', 'POST', '/v1/changes/c1/reject', { reason: 'Because' }],
    ['implementing', 'Mark as Failed', 'POST', '/v1/changes/c1/fail', { outcomeNotes: 'Because' }],
    ['implementing', 'Rollback', 'POST', '/v1/changes/c1/rollback', { outcomeNotes: 'Because' }],
    ['review', 'Cancel', 'DELETE', '/v1/changes/c1', { reason: 'Because' }],
  ])('asks for a reason before a %s change is %s-ed', async (status, button, method, url, body) => {
    const api = setup({ status });
    const prompt = vi.fn().mockReturnValueOnce(null).mockReturnValue('Because');
    vi.stubGlobal('prompt', prompt);
    window.prompt = prompt;
    await open();
    click(button);
    expect(api.sent(method, url)).toHaveLength(0);
    await waitFor(() => expect(screen.getByRole('button', { name: button })).toBeEnabled());
    click(button);
    await waitFor(() => expect(api.last(method, url)?.body).toEqual(body));
    vi.unstubAllGlobals();
  });

  it('shows why an action failed', async () => {
    setup({ status: 'draft' }, { 'POST /v1/changes/c1/submit': fail(400, 'Plan is required') });
    await open();
    click('Submit for Approval');
    expect(await screen.findByText('Plan is required')).toBeInTheDocument();
  });

  it('shows the facts of a finished change, its votes and outcome', async () => {
    setup({
      status: 'completed',
      type: 'emergency',
      risk_level: 'critical',
      actual_start: '2026-01-15T14:05:00Z',
      actual_end: '2026-01-15T15:00:00Z',
      downtime_minutes: 12,
      implementer_name: 'Ida',
      assigned_group_name: 'Platform',
      application_name: 'Core API',
      application_id: 'a1',
      environment_name: 'prod',
      urgency: 'high',
      cab_required: true,
      cab_date: '2026-01-12T10:00:00Z',
      outcome_notes: 'Went well',
      approvals: [
        { id: 'v1', status: 'approved', approver: { id: 'x', name: 'Cy' }, comments: 'Fine' },
        { id: 'v2', status: 'rejected', approver: { id: 'y', name: 'Di' } },
        { id: 'v3', status: 'pending' },
      ],
    });
    await open();
    expect(screen.getByText('Went well')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Core API' })).toHaveAttribute('href', '/applications/a1');
    expect(screen.getByText(/12 minutes/)).toBeInTheDocument();
    expect(screen.getByText('Critical Risk')).toBeInTheDocument();
    expect(screen.getByText('Unknown')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
  });

  it('waits for a second CAB vote before scheduling, and records a vote only once', async () => {
    signIn(['manager'], ['changes:approve', 'changes:update']);
    setup({ status: 'approved', cab_required: true, approval_count: 1 });
    await open();
    expect(screen.getByRole('button', { name: 'Record CAB approval' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Schedule' })).not.toBeInTheDocument();
  });

  it('disables approval for someone who already voted', async () => {
    setup({ status: 'submitted', approvals: [{ id: 'v1', status: 'approved', approver: { id: 'me', name: 'Me' } }] });
    await open();
    expect(screen.getByRole('button', { name: 'Approval recorded' })).toBeDisabled();
  });

  it('posts comments, including internal notes, and lists earlier ones', async () => {
    const api = setup({}, {
      'GET /v1/changes/c1/comments': { data: [
        { id: 'm1', content: 'Just now', user_name: 'Ada', is_internal: true, created_at: ago(1) },
        { id: 'm2', content: 'Earlier', user_name: null, created_at: ago(120) },
        { id: 'm3', content: 'Long ago', user_name: 'Bo', created_at: ago(5000) },
      ] },
    });
    await open();
    expect(await screen.findByText('Just now')).toBeInTheDocument();
    expect(screen.getByText('3d ago')).toBeInTheDocument();
    type(screen.getByPlaceholderText('Add a comment...'), '  Ready  ');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Internal note' }));
    click('Send');
    await waitFor(() => expect(api.last('POST', '/v1/changes/c1/comments')?.body).toEqual({ content: 'Ready', isInternal: true }));
    await waitFor(() => expect(screen.getByPlaceholderText('Add a comment...')).toHaveValue(''));
  });

  it('keeps the comment when posting fails', async () => {
    setup({}, { 'POST /v1/changes/c1/comments': fail(500, 'No space') });
    await open();
    type(screen.getByPlaceholderText('Add a comment...'), 'Draft');
    click('Send');
    expect(await screen.findByText('No space')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Add a comment...')).toHaveValue('Draft');
  });

  it('sends only edited fields with the revision it read', async () => {
    const api = setup();
    await open();
    click('Edit');
    await screen.findByRole('option', { name: 'Platform' });
    type(screen.getByPlaceholderText('Change title'), 'Upgrade API now');
    type(screen.getByPlaceholderText('Describe the change...'), 'New text');
    type(screen.getByPlaceholderText('Why is this change needed?'), 'Because');
    type(screen.getByPlaceholderText('Steps to implement this change...'), 'Steps');
    type(screen.getByPlaceholderText('Steps to rollback if something goes wrong...'), 'Undo');
    type(screen.getByPlaceholderText('How will this change be tested?'), 'Test');
    type(screen.getByLabelText('Planned start'), '');
    const [kind, risk, impact, implementer, group, application] = screen.getAllByRole('combobox');
    type(kind, 'standard');
    type(risk, 'low');
    type(impact, '');
    type(implementer, 'u1');
    type(group, 'g1');
    type(application, 'a1');
    click('Save');
    await waitFor(() =>
      expect(api.last('PUT', '/v1/changes/c1')?.body).toMatchObject({
        title: 'Upgrade API now',
        type: 'standard',
        riskLevel: 'low',
        impact: null,
        implementerId: 'u1',
        plannedStart: null,
        expectedRevision: 'r1',
      }),
    );
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeInTheDocument();
  });

  it('refuses an end before the start and can cancel editing', async () => {
    const api = setup();
    await open();
    click('Edit');
    type(screen.getByLabelText('Planned end'), '2020-01-01T00:00');
    click('Save');
    expect(await screen.findByText('The planned end must follow the start.')).toBeInTheDocument();
    click('Cancel');
    click('Edit');
    click('Save');
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(api.sent('PUT', '/v1/changes/c1')).toHaveLength(0);
  });

  it('lets the editor choose between conflicting values', async () => {
    let reads = 0;
    setup({}, {
      'GET /v1/changes/c1': () => change(reads++ ? { title: 'Theirs', description: 'Their text', revision: 'r2' } : {}),
      'PUT /v1/changes/c1': fail(409),
    });
    await open();
    click('Edit');
    type(screen.getByPlaceholderText('Change title'), 'Mine');
    type(screen.getByPlaceholderText('Describe the change...'), 'My text');
    click('Save');
    fireEvent.click(await screen.findByRole('button', { name: 'Keep my title' }));
    click('Use latest description');
    expect(screen.getByPlaceholderText('Change title')).toHaveValue('Mine');
    expect(screen.getByPlaceholderText('Describe the change...')).toHaveValue('Their text');
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('retries once with the new revision, then asks the user to save again', async () => {
    const api = setup({}, { 'PUT /v1/changes/c1': fail(409) });
    await open();
    click('Edit');
    type(screen.getByPlaceholderText('Change title'), 'Mine');
    click('Save');
    expect(await screen.findByText('This change was updated again. Save to retry with your draft.')).toBeInTheDocument();
    expect(api.sent('PUT', '/v1/changes/c1')).toHaveLength(2);
  });

  it.each([
    ['the change left the editing stage', fail(409), change({ status: 'implementing' }), 'This change has left the editing stage. Your draft is still available to copy.'],
    ['the server fails', fail(500, 'Write failed'), change(), 'Write failed'],
  ])('keeps the draft when %s', async (_name, result, reload, message) => {
    let reads = 0;
    setup({}, { 'GET /v1/changes/c1': () => (reads++ ? reload : change()), 'PUT /v1/changes/c1': result });
    await open();
    click('Edit');
    type(screen.getByPlaceholderText('Change title'), 'Mine');
    click('Save');
    expect(await screen.findByText(message)).toBeInTheDocument();
  });
});
