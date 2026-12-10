import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import SLAManagementPage from '../page';
import * as hooks from '@/hooks/useApi';

vi.mock('@/hooks/useApi', () => ({
  useSlaPolicies: vi.fn(),
  useCreateSlaPolicy: vi.fn(),
  useUpdateSlaPolicy: vi.fn(),
  useDeleteSlaPolicy: vi.fn(),
  useCreateSlaTarget: vi.fn(),
  useUpdateSlaTarget: vi.fn(),
  useDeleteSlaTarget: vi.fn(),
  useSlaStats: vi.fn(),
  useSlaCalendars: vi.fn(),
}));

const policy = {
  id: 'policy-1',
  name: 'Standard',
  entity_type: 'issue',
  is_default: true,
  is_active: true,
  calendar_id: 'cal-2',
  pause_statuses: ['pending'],
  warning_percentages: [50, 80],
  targets: [],
};

const calendars = [
  { id: 'cal-1', name: 'London', timezone: 'Europe/London', is_default: true },
  { id: 'cal-2', name: 'New York', timezone: 'America/New_York', is_default: false },
];

describe('SLA policy form: calendar, pause statuses and warnings', () => {
  const create = vi.fn();
  const update = vi.fn();
  const createTarget = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    const mutation = (mutateAsync: ReturnType<typeof vi.fn>) => ({ mutateAsync, isPending: false }) as any;
    vi.mocked(hooks.useSlaPolicies).mockReturnValue({ data: { data: [policy] }, isLoading: false } as any);
    vi.mocked(hooks.useSlaStats).mockReturnValue({ data: undefined, isLoading: false } as any);
    vi.mocked(hooks.useSlaCalendars).mockReturnValue({ data: { data: calendars } } as any);
    vi.mocked(hooks.useCreateSlaPolicy).mockReturnValue(mutation(create));
    vi.mocked(hooks.useUpdateSlaPolicy).mockReturnValue(mutation(update));
    vi.mocked(hooks.useDeleteSlaPolicy).mockReturnValue(mutation(vi.fn()));
    vi.mocked(hooks.useCreateSlaTarget).mockReturnValue(mutation(createTarget));
    vi.mocked(hooks.useUpdateSlaTarget).mockReturnValue(mutation(vi.fn()));
    vi.mocked(hooks.useDeleteSlaTarget).mockReturnValue(mutation(vi.fn()));
  });

  const name = () => screen.getByPlaceholderText('e.g., Standard Issue SLA');
  const submit = () => fireEvent.submit(name().closest('form')!);
  const openCreate = () => {
    render(<SLAManagementPage />);
    fireEvent.click(screen.getByText('Create Policy'));
    fireEvent.change(name(), { target: { value: 'Gold' } });
  };

  it('sends the chosen calendar, pause statuses and warning percentages', async () => {
    openCreate();
    fireEvent.change(screen.getByLabelText('Business Calendar'), { target: { value: 'cal-2' } });
    fireEvent.click(screen.getByLabelText('Pending (waiting on requester)'));
    fireEvent.change(screen.getByLabelText('Warn at (% of target)'), { target: { value: '60, 85' } });
    submit();

    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
      calendarId: 'cal-2', pauseStatuses: ['pending'], warningPercentages: [60, 85],
    })));
  });

  it('starts a new policy on the default calendar with warnings at 75 and 90', () => {
    openCreate();
    expect((screen.getByLabelText('Business Calendar') as HTMLSelectElement).value).toBe('cal-1');
    expect((screen.getByLabelText('Warn at (% of target)') as HTMLInputElement).value).toBe('75, 90');
  });

  it('edits the stored values and can switch back to 24x7', async () => {
    render(<SLAManagementPage />);
    fireEvent.click(screen.getByText('Standard'));
    fireEvent.click(document.querySelector('.lucide-pen, .lucide-edit-2, .lucide-edit2, .lucide-pen-line')!.closest('button')!);

    expect((screen.getByLabelText('Business Calendar') as HTMLSelectElement).value).toBe('cal-2');
    expect((screen.getByLabelText('Pending (waiting on requester)') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Warn at (% of target)') as HTMLInputElement).value).toBe('50, 80');

    fireEvent.change(screen.getByLabelText('Business Calendar'), { target: { value: '' } });
    submit();
    await waitFor(() => expect(update).toHaveBeenCalledWith({
      id: 'policy-1',
      data: expect.objectContaining({ calendarId: null, pauseStatuses: ['pending'], warningPercentages: [50, 80] }),
    }));
  });

  it('refuses a warning percentage outside 1 to 99', () => {
    openCreate();
    fireEvent.change(screen.getByLabelText('Warn at (% of target)'), { target: { value: '75, 100' } });
    expect(screen.getByRole('alert')).toHaveTextContent('1 to 99');
    submit();
    expect(create).not.toHaveBeenCalled();
  });

  it('hides the clock settings for entity types without an SLA clock', async () => {
    openCreate();
    fireEvent.change(screen.getByDisplayValue('Issues'), { target: { value: 'change' } });
    expect(screen.queryByLabelText('Business Calendar')).not.toBeInTheDocument();
    submit();
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][0]).not.toHaveProperty('calendarId');
  });

  it('lets a target opt out of business hours', async () => {
    render(<SLAManagementPage />);
    fireEvent.click(screen.getByText('Standard'));
    fireEvent.click(screen.getByText('Add Target'));
    const box = screen.getByLabelText(/Count business hours only/) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    fireEvent.submit(box.closest('form')!);
    await waitFor(() => expect(createTarget).toHaveBeenCalledWith({
      policyId: 'policy-1', data: expect.objectContaining({ businessHoursOnly: false }),
    }));
  });
});
