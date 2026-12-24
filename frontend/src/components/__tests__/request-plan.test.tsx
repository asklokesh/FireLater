import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RequestProgressTimeline } from '@/components/requests/request-progress';
import CatalogBuilderPage from '@/app/(dashboard)/catalog/[id]/builder/page';
import MyTasksPage from '@/app/(dashboard)/my-tasks/page';

const api = vi.hoisted(() => ({
  getPlan: vi.fn(), savePlan: vi.fn(), groups: vi.fn(), users: vi.fn(),
  getMyTasks: vi.fn(), taskAssignees: vi.fn(), assignTask: vi.fn(), startTask: vi.fn(), completeTask: vi.fn(),
}));
vi.mock('@/lib/api', () => ({
  catalogApi: { getPlan: api.getPlan, savePlan: api.savePlan },
  groupsApi: { list: api.groups },
  usersApi: { list: api.users },
  requestsApi: api,
  getErrorMessage: (error: Error) => error.message,
}));
vi.mock('@/stores/auth', () => ({
  useAuthStore: (select: (state: unknown) => unknown) => select({ user: { id: 'me' } }),
  usePermission: () => true,
}));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'item-1' }) }));

const inQuery = (node: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);

describe('catalog request plan screens', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.groups.mockResolvedValue({ data: [{ id: 'g1', name: 'IT' }] });
    api.users.mockResolvedValue({ data: [{ id: 'u1', name: 'Olive Owner' }] });
  });

  it('shows the requester completed, current, upcoming and skipped steps', () => {
    const step = (stepNumber: number, name: string, state: 'completed' | 'current' | 'upcoming' | 'skipped') => ({
      stepNumber, name, state, mode: 'any' as const, approver: name, fallback: false,
      skipReason: state === 'skipped' ? 'Condition not met: cost greater than 1000' : null, approvals: [],
    });
    render(<RequestProgressTimeline progress={{
      steps: [step(1, 'Manager', 'completed'), step(2, 'Owner', 'current'), step(3, 'Security', 'upcoming'), step(4, 'Finance', 'skipped')],
      tasks: [{ task_key: 'a', name: 'Prepare laptop', state: 'upcoming', status: 'planned', required: true,
        group_name: 'IT', assigned_to_name: null, due_date: null }],
    }} />);
    const [manager, owner, security, finance] = within(screen.getByRole('list', { name: 'Approval steps' })).getAllByRole('listitem');
    expect(manager).toHaveTextContent('1. Manager · Completed');
    expect(owner).toHaveTextContent('2. Owner · Current');
    expect(owner).toHaveAttribute('aria-current', 'step');
    expect(security).toHaveTextContent('3. Security · Upcoming');
    expect(finance).toHaveTextContent('Condition not met: cost greater than 1000');
    expect(screen.getByRole('list', { name: 'Fulfillment tasks' })).toHaveTextContent('Prepare laptop · Upcoming');
  });

  it('builds approval steps and tasks and saves them', async () => {
    api.getPlan.mockResolvedValue({ id: 'item-1', name: 'Laptop', approval_required: false, approval_group_id: null,
      fallback_group_id: null, form_schema: { fields: [{ name: 'env', label: 'Environment' }] }, approval_steps: [], tasks: [] });
    api.savePlan.mockResolvedValue({});
    inQuery(<CatalogBuilderPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add approval step' }));
    fireEvent.change(screen.getByLabelText('Step name'), { target: { value: 'Manager' } });
    fireEvent.change(screen.getByLabelText('Ask only when'), { target: { value: 'cost' } });
    fireEvent.change(screen.getByLabelText('Comparison'), { target: { value: 'greater_than' } });
    fireEvent.change(screen.getByLabelText('Value'), { target: { value: '1000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
    fireEvent.change(screen.getByLabelText('Task name'), { target: { value: 'Prepare laptop' } });
    fireEvent.change(screen.getByLabelText('Task group'), { target: { value: 'g1' } });
    fireEvent.change(screen.getByLabelText('Due after (days)'), { target: { value: '2' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Save approvals and tasks' }).closest('form')!);

    await screen.findByRole('status');
    expect(api.savePlan).toHaveBeenCalledWith('item-1', {
      approvalRequired: true,
      fallbackGroupId: null,
      approvalSteps: [{ name: 'Manager', approverType: 'manager', mode: 'any', approverUserId: null, approverGroupId: null,
        condition: { source: 'cost', operator: 'greater_than', value: 1000 } }],
      tasks: [expect.objectContaining({ name: 'Prepare laptop', groupId: 'g1', dueOffsetDays: 2, required: true, dependsOn: [] })],
    });
  });

  it('lets a fulfiller take and complete their task', async () => {
    api.getMyTasks.mockResolvedValue({ data: [{ id: 't1', request_id: 'r1', request_number: 'REQ-00001', name: 'Prepare laptop',
      catalog_item_name: 'Laptop', requested_for_name: 'Rita', group_name: 'IT', status: 'open', assigned_to: null,
      assigned_to_name: null, due_date: null }] });
    api.completeTask.mockResolvedValue({});
    api.assignTask.mockResolvedValue({});
    inQuery(<MyTasksPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Assign to me' }));
    await waitFor(() => expect(api.assignTask).toHaveBeenCalledWith('t1', 'me'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Complete' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Complete' }));
    await waitFor(() => expect(api.completeTask).toHaveBeenCalledWith('t1'));
    expect(screen.getByRole('link', { name: 'REQ-00001' })).toHaveAttribute('href', '/requests/r1');
  });
});
