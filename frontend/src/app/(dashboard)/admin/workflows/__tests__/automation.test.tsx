import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render as renderBase, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import WorkflowManagementPage from '../page';

const groupId = '12345678-1234-4234-8234-123456789abc';
vi.mock('@/stores/auth', () => ({ usePermission: () => true }));
vi.mock('@/lib/api', () => ({
  usersApi: { list: vi.fn(async () => ({ data: [] })) },
  groupsApi: { list: vi.fn(async () => ({ data: [{ id: groupId, name: 'Service desk' }] })) },
}));
const save = vi.fn().mockResolvedValue({});
let rules: Record<string, unknown>[] = [];
let logs: Record<string, unknown>[] = [];
function idle() {
  return { mutateAsync: vi.fn(), isPending: false };
}
vi.mock('@/hooks/useApi', () => ({
  useWorkflowRules: () => ({ data: { data: rules }, isLoading: false }),
  useWorkflowLogs: () => ({ data: { data: logs }, isLoading: false }),
  useWorkflowFields: () => ({ data: { data: [] } }),
  useWorkflowActions: () => ({
    data: { data: [{ action_type: 'assign_within_group', label: 'Assign Within Group', description: '' }] },
  }),
  useCreateWorkflowRule: () => ({ mutateAsync: save, isPending: false }),
  useUpdateWorkflowRule: () => idle(),
  useDeleteWorkflowRule: () => idle(),
  useToggleWorkflowRule: () => idle(),
}));

const render = (element: ReactElement) =>
  renderBase(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {element}
    </QueryClientProvider>,
  );
const rule = (extra: object) => ({
  id: '1',
  name: 'Route critical incidents',
  entity_type: 'issue',
  trigger_type: 'on_create',
  is_active: false,
  conditions: [],
  actions: [],
  execution_order: 100,
  ...extra,
});

describe('workflow automation screens', () => {
  beforeEach(() => {
    save.mockClear();
    rules = [];
    logs = [];
  });

  it('asks an administrator to review rules paused by an upgrade', () => {
    rules = [rule({ paused_for_review: true })];
    render(<WorkflowManagementPage />);
    expect(screen.getByRole('status')).toHaveTextContent('1 workflow rule was paused by an upgrade');
    expect(screen.getByRole('status')).toHaveTextContent('Route critical incidents');
    expect(screen.getByText('Paused for review')).toBeInTheDocument();
  });

  it('shows no upgrade banner when nothing is paused', () => {
    rules = [rule({})];
    render(<WorkflowManagementPage />);
    expect(screen.queryByText(/paused by an upgrade/)).toBeNull();
  });

  it('saves a scheduled rule that shares tickets among on-call group members', async () => {
    render(<WorkflowManagementPage />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Create Rule', exact: true })[0]);
    const modal = within(await screen.findByRole('dialog'));
    fireEvent.change(modal.getByLabelText(/Rule Name/), { target: { value: 'Share' } });
    fireEvent.change(modal.getByLabelText(/Trigger/), { target: { value: 'scheduled' } });
    fireEvent.click(modal.getByRole('button', { name: 'Add Action' }));
    fireEvent.change(modal.getByLabelText('Action type'), { target: { value: 'assign_within_group' } });
    await modal.findByRole('option', { name: 'Service desk' });
    fireEvent.change(modal.getByLabelText('Group', { exact: true }), { target: { value: groupId } });
    const submit = modal.getByRole('button', { name: 'Create Rule', exact: true });
    expect(submit).toBeDisabled();
    fireEvent.change(modal.getByLabelText('Share by'), { target: { value: 'least_open' } });
    fireEvent.click(modal.getByLabelText('Only members who are on call now'));
    fireEvent.click(submit);
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          triggerType: 'scheduled',
          runOnRuleChanges: false,
          actions: [
            {
              action_type: 'assign_within_group',
              parameters: { groupId, strategy: 'least_open', onCallOnly: true },
              order: 0,
            },
          ],
        }),
      ),
    );
  });

  it('offers chaining only for triggers another rule can set off', async () => {
    render(<WorkflowManagementPage />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Create Rule', exact: true })[0]);
    const modal = within(await screen.findByRole('dialog'));
    expect(modal.queryByLabelText(/changes made by other rules/)).toBeNull();
    fireEvent.change(modal.getByLabelText(/Trigger/), { target: { value: 'on_update' } });
    expect(modal.getByLabelText(/changes made by other rules/)).not.toBeChecked();
  });

  it('shows why a ticket was left with its group in the execution log', () => {
    logs = [
      {
        id: 'l1',
        rule_name: 'Route',
        entity_type: 'issue',
        entity_id: groupId,
        conditions_matched: true,
        execution_time_ms: 3,
        executed_at: new Date().toISOString(),
        actions_executed: [{ note: 'No one assigned: the group has no active members.' }],
      },
    ];
    render(<WorkflowManagementPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Execution Logs' }));
    expect(screen.getByText('No one assigned: the group has no active members.')).toBeInTheDocument();
  });
});
