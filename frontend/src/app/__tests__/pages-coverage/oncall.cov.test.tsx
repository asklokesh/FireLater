import { fail, fakeApi, never, renderPage, signIn } from '@/test/page-api';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import OnCallPage from '@/app/(dashboard)/oncall/page';
import NewSchedulePage from '@/app/(dashboard)/oncall/schedules/new/page';
import NewApplicationPage from '@/app/(dashboard)/applications/new/page';

const nav = vi.hoisted(() => ({ router: { push: vi.fn(), replace: vi.fn(), back: vi.fn() } }));
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  useParams: () => ({}),
  usePathname: () => '/oncall',
  useSearchParams: () => new URLSearchParams(),
}));

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const type = (element: Element, value: string) => fireEvent.change(element, { target: { value } });
const later = (hours: number) => new Date(Date.now() + hours * 3600_000).toISOString();
const swap = (over: Record<string, unknown> = {}) => ({
  id: 'w1', swap_number: 'SWP-1', schedule_name: 'Primary', requester_name: 'Ada', status: 'pending',
  original_start: '2026-02-01T09:00:00Z', original_end: '2026-02-02T09:00:00Z', created_at: '2026-01-01T00:00:00Z', ...over,
});

const data = {
  'GET /v1/oncall/schedules': { data: [
    { id: 's1', name: 'Primary', description: 'Main', escalation_policy: { name: 'Standard' } },
    { id: 's2', name: 'Secondary', rotation_end: later(5) },
    { id: 's3', name: 'Third', rotation_end: later(0.5) },
  ] },
  'GET /v1/oncall/who-is-on-call': { data: [
    { schedule_id: 's1', schedule_name: 'Primary', user_id: 'u1', user_name: 'Uma', user_email: 'uma@acme.test', phone: '555', end_time: later(50) },
  ] },
  'GET /v1/issues': { data: [
    { id: 'i1', number: 'ISS-1', title: 'Outage', priority: 'critical', assigned_to: { name: 'Ada' }, created_at: '2026-01-01T00:00:00Z' },
    { id: 'i2', number: 'ISS-2', title: 'Slow', priority: 'high', created_at: '2026-01-01T00:00:00Z' },
    { id: 'i3', number: 'ISS-3', title: 'Typo', priority: 'low' },
  ] },
  'GET /v1/users': { data: [{ id: 'u2', name: 'Vic' }] },
};

beforeEach(() => {
  signIn();
  nav.router.push.mockClear();
});

describe('on-call page', () => {
  it('shows schedules with who is on call, then incidents and shifts', async () => {
    fakeApi(data);
    renderPage(<OnCallPage />);
    expect(await screen.findByRole('link', { name: /Primary/ })).toHaveAttribute('href', '/oncall/schedules/s1');
    expect(await screen.findByText('2d 1h remaining')).toBeInTheDocument();
    expect(screen.getByText('4h remaining')).toBeInTheDocument();
    expect(screen.getByText('Ending soon')).toBeInTheDocument();
    expect(await screen.findByText('2 Active Incidents')).toBeInTheDocument();
    click(/^Incidents/);
    expect(screen.getAllByText(/Slow/).length).toBeGreaterThan(0);
    click('Who is On-Call');
    expect((await screen.findAllByText(/Uma/)).length).toBeGreaterThan(0);
  });

  it('shows loading, empty and error states', async () => {
    fakeApi({ 'GET /v1/oncall/schedules': never, 'GET /v1/issues': never });
    const loading = renderPage(<OnCallPage />);
    expect(screen.getByText('Loading schedules...')).toBeInTheDocument();
    click(/^Incidents/);
    expect(screen.getByText('Loading incidents...')).toBeInTheDocument();
    loading.unmount();

    fakeApi();
    const empty = renderPage(<OnCallPage />);
    expect(await screen.findByText('No schedules found')).toBeInTheDocument();
    click(/^Incidents/);
    expect(screen.getByText(/no active incidents/i)).toBeInTheDocument();
    click('Who is On-Call');
    empty.unmount();

    fakeApi({ 'GET /v1/oncall/schedules': fail(500) });
    renderPage(<OnCallPage />);
    expect(await screen.findByText('Error loading on-call data')).toBeInTheDocument();
  });

  it('requests a swap after validating it', async () => {
    const api = fakeApi(data);
    const { container } = renderPage(<OnCallPage />);
    await screen.findByRole('link', { name: /Primary/ });
    click('Shift Swaps');
    fireEvent.click((await screen.findAllByRole('button', { name: 'Request Swap' })).at(-1)!);
    const submit = () => click('Submit Request');
    submit();
    expect(screen.getByText('Please select a schedule')).toBeInTheDocument();
    expect(screen.getByText('Start date/time is required')).toBeInTheDocument();
    expect(screen.getByText('End date/time is required')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Offer to a specific person'));
    submit();
    expect(screen.getByText('Please select a user')).toBeInTheDocument();
    const dates = [...container.querySelectorAll('input[type="datetime-local"]')];
    const schedule = screen.getByRole('option', { name: 'Select a schedule' }).closest('select')!;
    type(schedule, 's1');
    type(dates[0], '2026-02-02T09:00');
    type(dates[1], '2026-02-01T09:00');
    submit();
    expect(screen.getByText('End must be after start')).toBeInTheDocument();
    type(dates[1], '2026-02-03T09:00');
    await screen.findByRole('option', { name: 'Vic' });
    type(screen.getByRole('option', { name: 'Vic' }).closest('select')!, 'u2');
    type(screen.getByPlaceholderText('Why do you need to swap this shift?'), 'Travel');
    type(dates[2], '2026-02-01T00:00');
    submit();
    await waitFor(() =>
      expect(api.last('POST', '/v1/oncall/shift-swaps')?.body).toMatchObject({ scheduleId: 's1', offeredToUserId: 'u2', reason: 'Travel' }),
    );
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Submit Request' })).not.toBeInTheDocument());
    fireEvent.click(screen.getAllByRole('button', { name: 'Request Swap' })[0]);
    click('Cancel');
  });

  it('cancels my own swap from the list and the detail dialog', async () => {
    const api = fakeApi({
      ...data,
      'GET /v1/oncall/shift-swaps/my-requests': { data: [
        swap({ offered_to_name: 'Vic' }),
        swap({ id: 'w2', swap_number: 'SWP-2', status: 'accepted', accepter_name: 'Vic', responded_at: '2026-01-02T00:00:00Z', expires_at: '2026-01-30T00:00:00Z', reason: 'Trip' }),
        swap({ id: 'w3', swap_number: 'SWP-3', status: 'rejected', responded_at: '2026-01-02T00:00:00Z' }),
      ] },
    });
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    window.confirm = confirm;
    globalThis.confirm = confirm;
    renderPage(<OnCallPage />);
    await screen.findByRole('link', { name: /Primary/ });
    click('Shift Swaps');
    await screen.findByText('SWP-1');
    const buttons = (number: string) =>
      within(screen.getByText(number).closest('.px-6') as HTMLElement).getAllByRole('button');
    fireEvent.click(buttons('SWP-1')[0]);
    expect(api.sent('POST', '/v1/oncall/shift-swaps/w1/cancel')).toHaveLength(0);
    fireEvent.click(buttons('SWP-1')[0]);
    await waitFor(() => expect(api.sent('POST', '/v1/oncall/shift-swaps/w1/cancel')).toHaveLength(1));

    fireEvent.click(buttons('SWP-2')[0]);
    expect(screen.getByRole('heading', { name: 'Swap Request SWP-2' })).toBeInTheDocument();
    click('Close');
    fireEvent.click(buttons('SWP-3')[0]);
    click('Close');
    fireEvent.click(buttons('SWP-1')[1]);
    click('Cancel Request');
    await waitFor(() => expect(api.sent('POST', '/v1/oncall/shift-swaps/w1/cancel')).toHaveLength(2));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Swap Request SWP-1' })).not.toBeInTheDocument());
  });

  it('accepts and rejects swaps offered to me', async () => {
    const api = fakeApi({
      ...data,
      'GET /v1/oncall/shift-swaps/available': { data: [swap({ reason: 'Holiday', expires_at: '2026-01-30T00:00:00Z' })] },
    });
    renderPage(<OnCallPage />);
    await screen.findByRole('link', { name: /Primary/ });
    click('Shift Swaps');
    fireEvent.click(await screen.findByRole('button', { name: /Available Swaps/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(api.sent('POST', '/v1/oncall/shift-swaps/w1/accept')).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reject' })).toBeEnabled());
    click('Reject');
    await waitFor(() => expect(api.sent('POST', '/v1/oncall/shift-swaps/w1/reject')).toHaveLength(1));
    const openDetail = () => {
      const row = screen.getByText('SWP-1').closest('.px-6') as HTMLElement;
      fireEvent.click(within(row).getAllByRole('button').at(-1)!);
    };
    openDetail();
    const dialog = () => screen.getByRole('heading', { name: 'Swap Request SWP-1' }).closest('.relative') as HTMLElement;
    const press = (name: string) => fireEvent.click(within(dialog()).getByRole('button', { name }));
    press('Accept');
    press('Back');
    press('Accept');
    type(within(dialog()).getByPlaceholderText('Add a message...'), 'Sure');
    press('Confirm Accept');
    await waitFor(() => expect(api.last('POST', '/v1/oncall/shift-swaps/w1/accept')?.body).toEqual({ message: 'Sure' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Swap Request SWP-1' })).not.toBeInTheDocument());
  });

  it('rejects a swap with a reason from the detail dialog', async () => {
    const api = fakeApi({ ...data, 'GET /v1/oncall/shift-swaps/available': { data: [swap()] } });
    renderPage(<OnCallPage />);
    await screen.findByRole('link', { name: /Primary/ });
    click('Shift Swaps');
    fireEvent.click(await screen.findByRole('button', { name: /Available Swaps/ }));
    const row = (await screen.findByText('SWP-1')).closest('.px-6') as HTMLElement;
    fireEvent.click(within(row).getAllByRole('button').at(-1)!);
    const dialog = () => screen.getByRole('heading', { name: 'Swap Request SWP-1' }).closest('.relative') as HTMLElement;
    const press = (name: string) => fireEvent.click(within(dialog()).getByRole('button', { name }));
    press('Reject');
    press('Back');
    press('Reject');
    type(within(dialog()).getByPlaceholderText('Add a reason...'), 'Busy');
    press('Confirm Reject');
    await waitFor(() => expect(api.last('POST', '/v1/oncall/shift-swaps/w1/reject')?.body).toEqual({ message: 'Busy' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Swap Request SWP-1' })).not.toBeInTheDocument());
  });

  it('shows the empty swap lists', async () => {
    fakeApi(data);
    renderPage(<OnCallPage />);
    await screen.findByRole('link', { name: /Primary/ });
    click('Shift Swaps');
    expect(await screen.findByText('No swap requests')).toBeInTheDocument();
    click(/Available Swaps/);
    expect(await screen.findByText('No available swaps')).toBeInTheDocument();
  });
});

describe('new on-call schedule', () => {
  it('needs the manage permission', () => {
    signIn(['agent']);
    fakeApi();
    renderPage(<NewSchedulePage />);
    expect(screen.getByRole('alert')).toHaveTextContent('permission is required');
  });

  it('creates a schedule and opens it, or shows why not', async () => {
    const api = fakeApi({ 'POST /v1/oncall/schedules': { id: 's9' } });
    renderPage(<NewSchedulePage />);
    type(screen.getByLabelText('Schedule name'), ' Night ');
    type(screen.getByLabelText('Description'), 'After hours');
    type(screen.getByLabelText('Rotation Type'), 'daily');
    fireEvent.submit(screen.getByLabelText('Schedule name').closest('form')!);
    await waitFor(() => expect(nav.router.push).toHaveBeenCalledWith('/oncall/schedules/s9'));
    expect(api.last('POST', '/v1/oncall/schedules')?.body).toMatchObject({ name: 'Night', description: 'After hours' });
    api.set('POST /v1/oncall/schedules', fail(409));
    fireEvent.submit(screen.getByLabelText('Schedule name').closest('form')!);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });
});

describe('new application', () => {
  const field = (label: string) =>
    screen.getByText((_, el) => el?.tagName === 'LABEL' && el.textContent!.startsWith(label)).parentElement!.querySelector('input,select,textarea')!;

  it('validates the names, then creates the application', async () => {
    const api = fakeApi({
      'GET /v1/users': { data: [{ id: 'u1', name: 'Uma', email: 'uma@acme.test' }] },
      'GET /v1/groups': { data: [{ id: 'g1', name: 'Desk' }] },
      'POST /v1/applications': { id: 'ap9' },
    });
    renderPage(<NewApplicationPage />);
    await screen.findByRole('option', { name: 'Desk' });
    const submit = () => fireEvent.submit(screen.getByRole('button', { name: 'Create Application' }).closest('form')!);
    submit();
    expect(screen.getByText('Application name is required')).toBeInTheDocument();
    type(field('Application Name'), 'Portal');
    submit();
    expect(screen.getByText('Short name is required')).toBeInTheDocument();
    type(field('Short Name'), 'por tal!');
    expect(field('Short Name')).toHaveValue('PORTAL');
    type(field('Description'), 'Customer portal');
    type(field('Version'), '2.0');
    type(field('Environment'), 'staging');
    type(field('Criticality'), 'administrative');
    type(screen.getByLabelText('Status'), 'inactive');
    type(field('Application Owner'), 'u1');
    type(field('Support Group'), 'g1');
    type(screen.getByRole('option', { name: 'P1' }).closest('select')!, 'P1');
    type(screen.getByLabelText('Application URL'), 'https://app.example.test');
    type(screen.getByLabelText('Documentation URL'), 'https://docs.example.test');
    submit();
    await waitFor(() => expect(nav.router.push).toHaveBeenCalledWith('/applications/ap9'));
    expect(api.last('POST', '/v1/applications')?.body).toMatchObject({
      name: 'Portal', tier: 'P1', ownerUserId: 'u1', supportGroupId: 'g1', lifecycleStage: 'staging', status: 'inactive',
      metadata: { short_name: 'PORTAL', version: '2.0' },
    });
  });

  it('reports a failed directory read and a refused save', async () => {
    fakeApi({ 'GET /v1/users': fail(403), 'POST /v1/applications': fail(500, 'Name exists') });
    renderPage(<NewApplicationPage />);
    expect(await screen.findByText('Unable to load owners and support groups.')).toBeInTheDocument();
    type(field('Application Name'), 'Portal');
    type(field('Short Name'), 'P');
    fireEvent.submit(screen.getByRole('button', { name: 'Create Application' }).closest('form')!);
    expect(await screen.findByText('Name exists')).toBeInTheDocument();
  });
});
