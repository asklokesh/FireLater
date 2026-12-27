import { fail, fakeApi, never, renderPage, signIn } from '@/test/page-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import CabMeetingsPage from '@/app/(dashboard)/changes/cab/page';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useParams: () => ({}),
  usePathname: () => '/changes/cab',
  useSearchParams: () => new URLSearchParams(),
}));

const meeting = (over: Record<string, unknown> = {}) => ({
  id: 'm1',
  title: 'Weekly CAB',
  description: 'Review changes',
  meeting_date: '2026-02-01T15:00:00Z',
  meeting_end: '2026-02-01T16:00:00Z',
  location: 'Room 1',
  meeting_link: 'https://meet.example.test/x',
  organizer_name: 'Olive',
  attendee_count: 2,
  changes_count: 1,
  status: 'scheduled',
  agenda: null,
  minutes: null,
  ...over,
});

const cabChange = (over: Record<string, unknown> = {}) => ({
  id: 'cc1',
  change_id: 'ch1',
  change_number: 'CHG-7',
  change_title: 'Rotate keys',
  change_risk_level: 'high',
  requester_name: 'Ada',
  ...over,
});

const base = '/v1/changes/cab-meetings/m1';
function setup(over: Record<string, unknown> = {}, routes: Record<string, unknown> = {}) {
  return fakeApi({
    'GET /v1/changes/cab-meetings': { data: [meeting(over)] },
    [`GET ${base}`]: meeting(over),
    'GET /v1/users': { data: [{ id: 'u1', name: 'Uma', email: 'uma@acme.test' }] },
    'GET /v1/changes': { data: [{ id: 'ch2', change_number: 'CHG-8', title: 'Patch hosts', status: 'submitted', cab_required: true }] },
    ...routes,
  });
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const type = (element: HTMLElement, value: string) => fireEvent.change(element, { target: { value } });
const editTab = () => fireEvent.click(screen.getAllByRole('button', { name: 'Edit' }).at(-1)!);
const openDetail = async () => {
  renderPage(<CabMeetingsPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'View' }));
  await screen.findByRole('heading', { name: 'Weekly CAB' });
};

beforeEach(() => {
  signIn();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('CAB meetings', () => {
  it('shows loading, empty and error states', async () => {
    fakeApi({ 'GET /v1/changes/cab-meetings': never });
    const loading = renderPage(<CabMeetingsPage />);
    expect(loading.container.querySelector('.animate-spin')).toBeInTheDocument();
    loading.unmount();

    fakeApi();
    const empty = renderPage(<CabMeetingsPage />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Schedule Meeting' })).at(-1)!);
    expect(screen.getByRole('heading', { name: 'Schedule CAB Meeting' })).toBeInTheDocument();
    click('Cancel');
    empty.unmount();

    fakeApi({ 'GET /v1/changes/cab-meetings': fail(500, 'down') });
    renderPage(<CabMeetingsPage />);
    expect(await screen.findByText(/failed to load/i)).toBeInTheDocument();
  });

  it('filters by status and date range and clears the filters', async () => {
    const api = setup();
    const { container } = renderPage(<CabMeetingsPage />);
    await screen.findByText('Weekly CAB');
    type(screen.getByRole('combobox'), 'completed');
    await waitFor(() => expect(api.last('GET', '/v1/changes/cab-meetings')?.params.status).toBe('completed'));
    click(/filter/i);
    const dates = () => [...container.querySelectorAll('input[type="date"]')] as HTMLInputElement[];
    type(dates()[0], '2026-01-01');
    type(dates()[1], '2026-03-01');
    await waitFor(() =>
      expect(api.last('GET', '/v1/changes/cab-meetings')?.params).toMatchObject({ startDate: '2026-01-01', endDate: '2026-03-01' }),
    );
    click('Clear Filters');
    expect(dates()[0]).toHaveValue('');
    expect(screen.getByRole('combobox')).toHaveValue('all');
  });

  it('schedules a meeting with ISO times', async () => {
    const api = setup();
    renderPage(<CabMeetingsPage />);
    await screen.findByText('Weekly CAB');
    click('Schedule Meeting');
    type(screen.getByPlaceholderText('e.g., Weekly CAB Meeting'), 'Emergency CAB');
    type(screen.getByLabelText('Start date and time'), '2026-03-01T10:00');
    type(screen.getByPlaceholderText('e.g., Conference Room A'), 'Room 2');
    type(screen.getByPlaceholderText('e.g., https://meet.google.com/...'), 'https://meet.example.test/y');
    click('Create Meeting');
    await waitFor(() =>
      expect(api.last('POST', '/v1/changes/cab-meetings')?.body).toMatchObject({
        title: 'Emergency CAB',
        location: 'Room 2',
        meetingDate: new Date('2026-03-01T10:00').toISOString(),
      }),
    );
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Schedule CAB Meeting' })).not.toBeInTheDocument());
  });

  it('keeps the form open when scheduling fails', async () => {
    const api = setup({}, { 'POST /v1/changes/cab-meetings': fail(400) });
    renderPage(<CabMeetingsPage />);
    await screen.findByText('Weekly CAB');
    click('Schedule Meeting');
    type(screen.getByPlaceholderText('e.g., Weekly CAB Meeting'), 'X');
    type(screen.getByLabelText('Start date and time'), '2026-03-01T10:00');
    click('Create Meeting');
    await waitFor(() => expect(api.sent('POST', '/v1/changes/cab-meetings')).toHaveLength(1));
    expect(screen.getByRole('heading', { name: 'Schedule CAB Meeting' })).toBeInTheDocument();
  });

  it('shows details, edits, starts and deletes a scheduled meeting', async () => {
    const api = setup();
    await openDetail();
    expect(screen.getByRole('link', { name: /join meeting/i })).toHaveAttribute('href', 'https://meet.example.test/x');
    click('Start');
    await waitFor(() => expect(api.sent('POST', `${base}/start`)).toHaveLength(1));
    click('Edit');
    type(screen.getByDisplayValue('Weekly CAB'), 'Weekly CAB v2');
    type(screen.getByDisplayValue('Review changes'), 'Updated');
    type(screen.getByLabelText('Start date and time'), '2026-02-02T09:00');
    type(screen.getByDisplayValue('Room 1'), 'Room 9');
    type(screen.getByDisplayValue('https://meet.example.test/x'), '');
    click('Save');
    await waitFor(() => expect(api.last('PUT', base)?.body).toMatchObject({ title: 'Weekly CAB v2', location: 'Room 9' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    click('Cancel');

    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    window.confirm = confirm;
    click('Delete Meeting');
    expect(api.sent('DELETE', base)).toHaveLength(0);
    click('Delete Meeting');
    await waitFor(() => expect(api.sent('DELETE', base)).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Delete Meeting' })).not.toBeInTheDocument());
  });

  it('survives failing meeting actions', async () => {
    const api = setup({ status: 'in_progress' }, {
      [`POST ${base}/complete`]: fail(500),
      [`PUT ${base}`]: fail(500),
      [`DELETE ${base}`]: fail(500),
    });
    window.confirm = vi.fn().mockReturnValue(true);
    await openDetail();
    click('Complete');
    await waitFor(() => expect(api.sent('POST', `${base}/complete`)).toHaveLength(1));
    click('Edit');
    click('Save');
    await waitFor(() => expect(api.sent('PUT', base)).toHaveLength(1));
    click('Cancel');
    click('Delete Meeting');
    await waitFor(() => expect(api.sent('DELETE', base)).toHaveLength(1));
    expect(screen.getByRole('button', { name: 'Delete Meeting' })).toBeInTheDocument();
    click('Close');
    expect(screen.queryByRole('button', { name: 'Delete Meeting' })).not.toBeInTheDocument();
  });

  it('adds and removes attendees', async () => {
    const api = setup({}, {
      [`GET ${base}/attendees`]: { data: [
        { id: 'a1', user_id: 'u9', user_name: 'Nia', user_email: 'nia@acme.test', role: 'chair', status: 'accepted' },
      ] },
    });
    await openDetail();
    click(/Attendees/);
    expect(await screen.findByText('nia@acme.test')).toBeInTheDocument();
    click('Add Attendee');
    await screen.findByRole('option', { name: /Uma/ });
    type(screen.getByLabelText('Attendee'), 'u1');
    type(screen.getAllByRole('combobox').at(-1)!, 'guest');
    click(/^Add$/);
    await waitFor(() => expect(api.last('POST', `${base}/attendees`)?.body).toEqual({ userId: 'u1', role: 'guest' }));
    click('Add Attendee');
    click('Cancel');
    click('Remove Nia');
    await waitFor(() => expect(api.sent('DELETE', `${base}/attendees/u9`)).toHaveLength(1));
  });

  it('logs attendee failures without closing the form', async () => {
    const api = setup({}, {
      [`GET ${base}/attendees`]: { data: [{ id: 'a1', user_id: 'u9', user_name: 'Nia', role: 'member' }] },
      [`POST ${base}/attendees`]: fail(500),
      [`DELETE ${base}/attendees/u9`]: fail(500),
    });
    await openDetail();
    click(/Attendees/);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Nia' }));
    click('Add Attendee');
    await screen.findByRole('option', { name: /Uma/ });
    type(screen.getByLabelText('Attendee'), 'u1');
    click(/^Add$/);
    await waitFor(() => expect(api.sent('POST', `${base}/attendees`)).toHaveLength(1));
    expect(screen.getByLabelText('Attendee')).toBeInTheDocument();
  });

  it('manages the agenda and its changes', async () => {
    const api = setup({ agenda: '1. Keys' }, { [`GET ${base}/changes`]: { data: [cabChange()] } });
    await openDetail();
    click(/Agenda/);
    expect(screen.getByText('1. Keys')).toBeInTheDocument();
    expect(await screen.findByText('Rotate keys')).toBeInTheDocument();
    click('Generate');
    await waitFor(() => expect(api.sent('POST', `${base}/generate-agenda`)).toHaveLength(1));
    editTab();
    type(screen.getByPlaceholderText('Enter meeting agenda...'), '1. Keys\n2. Hosts');
    click('Save');
    await waitFor(() => expect(api.last('PUT', `${base}/agenda`)?.body).toEqual({ agenda: '1. Keys\n2. Hosts' }));
    await screen.findByRole('button', { name: 'Generate' });
    editTab();
    click('Cancel');
    click('Add Change');
    await screen.findByRole('option', { name: /CHG-8/ });
    type(screen.getByRole('option', { name: /Select a change/ }).closest('select')!, 'ch2');
    click(/^Add$/);
    await waitFor(() => expect(api.last('POST', `${base}/changes`)?.body).toMatchObject({ changeId: 'ch2' }));
    click('Add Change');
    click('Cancel');
    const remove = screen.getByText('Rotate keys').closest('.flex.items-center.justify-between')!.querySelector('button')!;
    fireEvent.click(remove);
    await waitFor(() => expect(api.sent('DELETE', `${base}/changes/ch1`)).toHaveLength(1));
  });

  it('logs agenda failures', async () => {
    const api = setup({}, {
      [`GET ${base}/changes`]: { data: [cabChange()] },
      [`POST ${base}/generate-agenda`]: fail(500),
      [`PUT ${base}/agenda`]: fail(500),
      [`POST ${base}/changes`]: fail(500),
      [`DELETE ${base}/changes/ch1`]: fail(500),
    });
    await openDetail();
    click(/Agenda/);
    expect(screen.getByText(/No agenda generated yet/)).toBeInTheDocument();
    await screen.findByText('Rotate keys');
    fireEvent.click(screen.getByText('Rotate keys').closest('.flex.items-center.justify-between')!.querySelector('button')!);
    click('Generate');
    await waitFor(() => expect(api.sent('POST', `${base}/generate-agenda`)).toHaveLength(1));
    editTab();
    click('Save');
    await waitFor(() => expect(api.sent('PUT', `${base}/agenda`)).toHaveLength(1));
    click('Cancel');
    click('Add Change');
    await screen.findByRole('option', { name: /CHG-8/ });
    type(screen.getByRole('option', { name: /Select a change/ }).closest('select')!, 'ch2');
    click(/^Add$/);
    await waitFor(() => expect(api.sent('POST', `${base}/changes`)).toHaveLength(1));
    expect(api.sent('DELETE', `${base}/changes/ch1`)).toHaveLength(1);
  });

  it.each([
    ['Approve', 'approved'],
    ['Reject', 'rejected'],
    ['Defer', 'deferred'],
  ])('records a %s decision during the meeting', async (button, decision) => {
    const api = setup({ status: 'in_progress' }, { [`GET ${base}/changes`]: { data: [cabChange()] } });
    await openDetail();
    click(/Decisions/);
    fireEvent.click(await screen.findByRole('button', { name: 'Record Decision' }));
    click(button);
    type(screen.getByPlaceholderText('Add notes about the decision...'), 'Agreed');
    click('Save Decision');
    await waitFor(() => expect(api.last('POST', `${base}/decisions`)?.body).toMatchObject({ changeId: 'ch1', decision, notes: 'Agreed' }));
  });

  it('shows recorded decisions and waits for the meeting to start', async () => {
    setup({ status: 'scheduled' }, {
      [`GET ${base}/changes`]: { data: [
        cabChange({ decision: 'approved', decided_by_name: 'Olive', decision_notes: 'Ship it' }),
        cabChange({ id: 'cc2', change_number: 'CHG-9', decision: 'rejected' }),
        cabChange({ id: 'cc3', change_number: 'CHG-10', decision: 'deferred', change_risk_level: null }),
        cabChange({ id: 'cc4', change_number: 'CHG-11', requester_name: null }),
      ] },
    });
    await openDetail();
    click(/Decisions/);
    expect(await screen.findByText('by Olive')).toBeInTheDocument();
    expect(screen.getByText('Rejected')).toBeInTheDocument();
    expect(screen.getByText('Deferred')).toBeInTheDocument();
    expect(screen.getByText('Pending')).toBeInTheDocument();
    expect(screen.getByText(/Start the meeting to record decisions/)).toBeInTheDocument();
  });

  it('cancels and survives a failed decision', async () => {
    const api = setup({ status: 'in_progress' }, {
      [`GET ${base}/changes`]: { data: [cabChange()] },
      [`POST ${base}/decisions`]: fail(500),
    });
    await openDetail();
    click(/Decisions/);
    fireEvent.click(await screen.findByRole('button', { name: 'Record Decision' }));
    click('Cancel');
    click('Record Decision');
    click('Approve');
    click('Save Decision');
    await waitFor(() => expect(api.sent('POST', `${base}/decisions`)).toHaveLength(1));
    expect(screen.getByRole('button', { name: 'Save Decision' })).toBeInTheDocument();
  });

  it('adds, completes, reopens and removes action items', async () => {
    const api = setup({}, {
      [`GET ${base}/action-items`]: { data: [
        { id: 'i1', description: 'Write runbook', status: 'open', assignee_name: 'Uma', due_date: '2026-03-01' },
        { id: 'i2', description: 'Notify users', status: 'completed' },
      ] },
    });
    await openDetail();
    click(/Action Items/);
    const item = await screen.findByText('Write runbook');
    const buttons = (text: HTMLElement) => text.closest('.flex.items-start')!.querySelectorAll('button');
    fireEvent.click(buttons(item)[0]);
    await waitFor(() => expect(api.last('PUT', `${base}/action-items/i1`)?.body).toEqual({ status: 'completed' }));
    fireEvent.click(buttons(screen.getByText('Notify users'))[0]);
    await waitFor(() => expect(api.last('PUT', `${base}/action-items/i2`)?.body).toEqual({ status: 'open' }));
    fireEvent.click(buttons(item)[1]);
    await waitFor(() => expect(api.sent('DELETE', `${base}/action-items/i1`)).toHaveLength(1));
    click('Add Action Item');
    click('Cancel');
    click('Add Action Item');
    type(screen.getByPlaceholderText('What needs to be done?'), 'Test restore');
    await screen.findByRole('option', { name: /Uma/ });
    type(screen.getByRole('option', { name: 'Unassigned' }).closest('select')!, 'u1');
    type(document.querySelector('input[type="date"]:last-of-type') as HTMLInputElement, '2026-04-01');
    click(/^Add$/);
    await waitFor(() =>
      expect(api.last('POST', `${base}/action-items`)?.body).toMatchObject({ description: 'Test restore', assigneeId: 'u1' }),
    );
    await waitFor(() => expect(screen.queryByPlaceholderText('What needs to be done?')).not.toBeInTheDocument());
  });

  it('logs action item failures', async () => {
    const api = setup({}, {
      [`GET ${base}/action-items`]: { data: [{ id: 'i1', description: 'Write runbook', status: 'open' }] },
      [`PUT ${base}/action-items/i1`]: fail(500),
      [`DELETE ${base}/action-items/i1`]: fail(500),
      [`POST ${base}/action-items`]: fail(500),
    });
    await openDetail();
    click(/Action Items/);
    const row = (await screen.findByText('Write runbook')).closest('.flex.items-start')!;
    row.querySelectorAll('button').forEach((button) => fireEvent.click(button));
    click('Add Action Item');
    type(screen.getByPlaceholderText('What needs to be done?'), 'x');
    click(/^Add$/);
    await waitFor(() => expect(api.sent('POST', `${base}/action-items`)).toHaveLength(1));
    expect(screen.getByPlaceholderText('What needs to be done?')).toHaveValue('x');
  });

  it('saves and distributes minutes', async () => {
    const api = setup({ status: 'completed', minutes: 'Old minutes' });
    await openDetail();
    click(/Minutes/);
    click('Distribute');
    await waitFor(() => expect(api.sent('POST', `${base}/distribute-minutes`)).toHaveLength(1));
    editTab();
    type(screen.getByPlaceholderText('Enter meeting minutes...'), 'New minutes');
    click('Save');
    await waitFor(() => expect(api.last('PUT', `${base}/minutes`)?.body).toEqual({ minutes: 'New minutes' }));
    await screen.findByRole('button', { name: 'Distribute' });
    editTab();
    click('Cancel');
  });

  it('logs minutes failures', async () => {
    const api = setup({ minutes: 'Old' }, { [`PUT ${base}/minutes`]: fail(500), [`POST ${base}/distribute-minutes`]: fail(500) });
    await openDetail();
    click(/Minutes/);
    click('Distribute');
    editTab();
    click('Save');
    await waitFor(() => expect(api.sent('PUT', `${base}/minutes`)).toHaveLength(1));
    expect(screen.getByPlaceholderText('Enter meeting minutes...')).toHaveValue('Old');
  });
});
