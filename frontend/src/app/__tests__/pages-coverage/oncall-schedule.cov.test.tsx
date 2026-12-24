import { fail, fakeApi, never, renderPage, signIn } from '@/test/page-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import ScheduleEditorPage from '@/app/(dashboard)/oncall/schedules/[id]/page';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useParams: () => ({ id: 's1' }),
  usePathname: () => '/oncall/schedules/s1',
  useSearchParams: () => new URLSearchParams(),
}));

const base = '/v1/oncall/schedules/s1';
const now = Date.now();
const iso = (hours: number) => new Date(now + hours * 3600_000).toISOString();
const schedule = (over: Record<string, unknown> = {}) => ({
  id: 's1', name: 'Primary', description: 'Main rota', timezone: 'UTC', rotation_type: 'weekly', rotation_length: 1,
  rotation_enabled: true, handoff_time: '09:00:00', handoff_day: 1, is_active: true, group_id: 'g1', group_name: 'Desk',
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', ...over,
});
const members = [
  { id: 'm1', user_id: 'u1', user_name: 'Uma', user_email: 'uma@acme.test', position: 1 },
  { id: 'm2', user_id: 'u2', user_name: 'Vic', user_email: 'vic@acme.test', position: 2 },
];

function setup(over: Record<string, unknown> = {}, routes: Record<string, unknown> = {}) {
  return fakeApi({
    [`GET ${base}`]: schedule(over),
    [`GET ${base}/rotations`]: { data: members },
    [`GET ${base}/shifts`]: { data: [
      { id: 'sh1', user_name: 'Uma', user_email: 'uma@acme.test', start_time: iso(-1), end_time: iso(2), shift_type: 'override', generated: true },
    ] },
    'GET /v1/users': { data: [{ id: 'u1', name: 'Uma', email: 'uma@acme.test' }, { id: 'u3', name: 'Wes', email: 'wes@acme.test' }] },
    'GET /v1/groups': { data: [{ id: 'g1', name: 'Desk' }, { id: 'g2', name: 'Ops' }] },
    ...routes,
  });
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const type = (element: Element, value: string) => fireEvent.change(element, { target: { value } });
const open = async () => {
  renderPage(<ScheduleEditorPage />);
  await screen.findByRole('heading', { name: /Primary/ });
  await screen.findByText('vic@acme.test');
};
const dialog = () => within(screen.getByRole('dialog'));
const fillShift = (start: string, end: string) => {
  const dates = screen.getByRole('dialog').querySelectorAll('input[type="date"]');
  type(dates[0], start);
  type(dates[1], end);
};

beforeEach(() => {
  signIn();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('on-call schedule editor', () => {
  it('shows loading and a failed read', async () => {
    setup({}, { [`GET ${base}`]: never });
    const loading = renderPage(<ScheduleEditorPage />);
    expect(loading.container.querySelector('.animate-spin')).toBeInTheDocument();
    loading.unmount();
    setup({}, {
      [`GET ${base}`]: fail(404), [`GET ${base}/rotations`]: fail(500), [`GET ${base}/shifts`]: fail(500),
      'GET /v1/users': fail(500), 'GET /v1/groups': fail(500),
    });
    renderPage(<ScheduleEditorPage />);
    expect(await screen.findByRole('button', { name: 'Back to On-Call' })).toBeInTheDocument();
  });

  it('shows who is on call and moves through weeks', async () => {
    const api = setup({ timezone: 'Not/AZone', is_active: false });
    await open();
    expect(screen.getByText('Inactive')).toBeInTheDocument();
    expect(screen.getAllByText('Override').length).toBeGreaterThan(0);
    const before = api.sent('GET', `${base}/shifts`).length;
    click('Next week');
    await waitFor(() => expect(api.sent('GET', `${base}/shifts`).length).toBeGreaterThan(before));
    click('Previous week');
    click('Today');
  });

  it('is read only without the manage permission', async () => {
    signIn(['agent'], []);
    setup({}, { [`GET ${base}/shifts`]: { data: [] } });
    await open();
    expect(screen.getByRole('button', { name: 'Edit Schedule' })).toBeDisabled();
    expect(screen.getByText('No one currently on-call')).toBeInTheDocument();
  });

  it('saves edited settings', async () => {
    const api = setup();
    await open();
    click('Edit Schedule');
    type(screen.getByRole('textbox', { name: 'Schedule name' }), ' Secondary ');
    await screen.findByRole('option', { name: 'Ops' });
    type(screen.getByDisplayValue('Main rota'), 'Backup');
    type(screen.getByRole('option', { name: 'Ops' }).closest('select')!, 'g2');
    fireEvent.click(screen.getAllByRole('checkbox').at(-1)!);
    type(screen.getByLabelText('Rotation Type'), 'daily');
    fireEvent.click(screen.getByRole('checkbox', { name: /Repeat rotation/ }));
    type(screen.getByLabelText(/Rotation length/), '3');
    type(screen.getByLabelText('Handoff Time'), '17:30');
    type(screen.getByLabelText('Timezone'), 'Europe/Paris');
    type(screen.getByLabelText('Rotation Type'), 'bi_weekly');
    type(screen.getByLabelText('Handoff Day'), '3');
    click('Save');
    await waitFor(() =>
      expect(api.last('PUT', base)?.body).toMatchObject({ name: 'Secondary', description: 'Backup', groupId: 'g2', isActive: false }),
    );
    expect(await screen.findByRole('button', { name: 'Edit Schedule' })).toBeInTheDocument();
  });

  it('validates the name and reports a refused save', async () => {
    const api = setup({ description: null, handoff_time: null, rotation_length: null, group_id: null }, { [`PUT ${base}`]: fail(403) });
    await open();
    click('Edit Schedule');
    type(screen.getByRole('textbox', { name: 'Schedule name' }), 'x');
    click('Save');
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a schedule name');
    type(screen.getByRole('textbox', { name: 'Schedule name' }), 'Valid name');
    click('Save');
    await waitFor(() => expect(api.sent('PUT', base)).toHaveLength(1));
    await screen.findByRole('alert');
    click('Cancel');
    expect(screen.getByRole('button', { name: 'Edit Schedule' })).toBeInTheDocument();
  });

  it('adds a rotation member who is not already in it', async () => {
    const api = setup();
    await open();
    click('Add rotation member');
    await dialog().findByRole('option', { name: /Wes/ });
    expect(dialog().queryByRole('option', { name: /Uma/ })).not.toBeInTheDocument();
    type(dialog().getByRole('combobox'), 'u3');
    fireEvent.click(dialog().getByRole('button', { name: /^add/i }));
    await waitFor(() => expect(api.last('POST', `${base}/rotations`)?.body).toEqual({ userId: 'u3' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('accepts a user ID when the directory cannot be read and shows a refusal', async () => {
    signIn(['manager'], ['oncall:manage']);
    setup({}, { [`POST ${base}/rotations`]: fail(409) });
    await open();
    click('Add rotation member');
    type(dialog().getByPlaceholderText('Workspace user ID'), 'u9');
    fireEvent.click(dialog().getByRole('button', { name: /^add/i }));
    expect(await dialog().findByRole('alert')).toBeInTheDocument();
    fireEvent.click(dialog().getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('reorders and removes members', async () => {
    const api = setup();
    window.confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    globalThis.confirm = window.confirm;
    await open();
    click('Move Vic earlier');
    await waitFor(() => expect(api.last('PUT', `${base}/rotations/m2`)?.body).toEqual({ position: 1 }));
    click('Move Uma later');
    await waitFor(() => expect(api.last('PUT', `${base}/rotations/m1`)?.body).toEqual({ position: 2 }));
    click('Remove Uma');
    expect(api.sent('DELETE', `${base}/rotations/m1`)).toHaveLength(0);
    click('Remove Uma');
    await waitFor(() => expect(api.sent('DELETE', `${base}/rotations/m1`)).toHaveLength(1));
    api.set(`DELETE ${base}/rotations/m2`, fail(500));
    api.set(`PUT ${base}/rotations/m2`, fail(500));
    click('Remove Vic');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    click('Move Vic earlier');
    await waitFor(() => expect(api.sent('PUT', `${base}/rotations/m2`)).toHaveLength(2));
  });

  it('creates an override and a shift in the schedule time zone', async () => {
    const api = setup();
    await open();
    click('Add Override');
    await dialog().findByRole('option', { name: /Wes/ });
    type(dialog().getByRole('combobox'), 'u3');
    fillShift('2026-03-02', '2026-03-01');
    fireEvent.click(dialog().getByRole('button', { name: 'Create Override' }));
    expect(dialog().getByRole('alert')).toHaveTextContent('The shift must end after its start.');
    fillShift('2026-03-01', '2026-03-02');
    const times = screen.getByRole('dialog').querySelectorAll('input[type="time"]');
    type(times[0], '10:00');
    type(times[1], '11:00');
    type(dialog().getByPlaceholderText('Reason for override...'), 'Holiday');
    fireEvent.click(dialog().getByRole('button', { name: 'Create Override' }));
    await waitFor(() =>
      expect(api.last('POST', `${base}/override`)?.body).toEqual({
        userId: 'u3', startTime: '2026-03-01T10:00:00Z', endTime: '2026-03-02T11:00:00Z', reason: 'Holiday',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    click('Add shift');
    type(dialog().getByRole('combobox'), 'u3');
    fillShift('2026-03-05', '2026-03-06');
    fireEvent.click(dialog().getByRole('button', { name: 'Schedule shift' }));
    await waitFor(() => expect(api.last('POST', `${base}/shifts`)?.body.shiftType).toBe('primary'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    api.set(`POST ${base}/shifts`, fail(409));
    click('Add shift');
    type(dialog().getByRole('combobox'), 'u3');
    fillShift('2026-03-05', '2026-03-06');
    fireEvent.click(dialog().getByRole('button', { name: 'Schedule shift' }));
    expect(await dialog().findByRole('alert')).toBeInTheDocument();
    fireEvent.click(dialog().getByRole('button', { name: 'Cancel' }));
  });
});
