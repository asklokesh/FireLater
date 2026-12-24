import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { button, fakeBackend, refuse, renderPage } from './fake-backend';
import { WorkflowRuleEditor } from '@/app/(dashboard)/admin/workflows/rule-editor';
import { completeAction, type DraftAction, type FieldMeta } from '@/app/(dashboard)/admin/workflows/rule-inputs';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const fields: FieldMeta[] = [
  { field: 'title', label: 'Title', type: 'text', writable: true },
  { field: 'priority', label: 'Priority', type: 'enum', options: ['low', 'high'], writable: true },
  { field: 'status', label: 'Status', type: 'enum', options: ['new', 'closed'], destinations: ['closed', 'cancelled', 'failed'], writable: true },
  { field: 'assignee_id', label: 'Assignee', type: 'user', writable: true, nullable: true },
  { field: 'category_id', label: 'Category', type: 'uuid', writable: true, key: 'category' },
  { field: 'created_at', label: 'Created', type: 'date' },
] as FieldMeta[];
const actionTypes = [
  'set_field', 'assign_to_user', 'assign_to_group', 'change_status', 'change_priority',
  'add_comment', 'send_notification', 'escalate', 'call_webhook',
].map((action_type) => ({ action_type, label: action_type.replace(/_/g, ' ') }));

function backend(extra: Record<string, unknown> = {}) {
  const routes: Record<string, unknown> = {
    'GET /v1/users': { data: [{ id: U1, name: 'Ada', email: 'ada@x.test' }, { id: U2, name: 'Bo' }] },
    'GET /v1/groups': { data: [{ id: U2, name: 'Ops' }] },
  };
  for (const entity of ['issue', 'problem', 'change', 'request']) {
    routes[`GET /v1/workflows/fields/${entity}`] = { data: fields };
    routes[`GET /v1/workflows/actions/${entity}`] = { data: actionTypes };
  }
  return fakeBackend({ ...routes, ...extra });
}
function open(rule: Record<string, unknown> | null = null, props: { isLoading?: boolean; onSave?: () => Promise<void> } = {}) {
  const onSave = vi.fn(props.onSave ?? (() => Promise.resolve()));
  const onClose = vi.fn();
  const view = renderPage(
    <WorkflowRuleEditor rule={rule as never} onClose={onClose} onSave={onSave} isLoading={props.isLoading ?? false} />,
  );
  return { onSave, onClose, view };
}
const ready = () => waitFor(() => expect(button(/Add Action/)).toBeEnabled());
const group = (legend: string) => within(screen.getByText(legend).closest('fieldset')!);
const choose = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const name = () => choose(screen.getByPlaceholderText(/Auto-assign/), '  Rule  ');
const addAction = (type: string, index = 1) => {
  fireEvent.click(button(/Add Action/));
  const action = group(`Action ${index}`);
  choose(action.getByLabelText('Action type'), type);
  return action;
};
const submit = (label = 'Create Rule') => fireEvent.submit(button(label).closest('form')!);
const saved = async (onSave: ReturnType<typeof vi.fn>) => {
  submit();
  await waitFor(() => expect(onSave).toHaveBeenCalled());
  return onSave.mock.calls[0][0];
};

describe('Workflow rule editor', () => {
  afterEach(() => vi.restoreAllMocks());

  it('cannot be saved without a name and an action, and offers only supported actions', async () => {
    backend();
    const { onSave } = open();
    await ready();
    expect(button('Create Rule')).toBeDisabled();
    expect(screen.getByText(/matches all issue records/)).toBeInTheDocument();
    submit();
    expect(onSave).not.toHaveBeenCalled();
    const action = addAction('');
    expect(action.queryByRole('option', { name: 'call webhook' })).not.toBeInTheDocument();
    expect(action.getByRole('option', { name: 'set field' })).toBeInTheDocument();
  });

  it('saves a new rule with trimmed text, settings and a priority change', async () => {
    backend();
    const { onSave } = open();
    await ready();
    name();
    choose(screen.getByPlaceholderText('Brief description...'), ' why ');
    choose(screen.getByLabelText(/Entity Type/), 'problem');
    await ready();
    choose(screen.getByLabelText(/Trigger/), 'on_update');
    const action = addAction('change_priority');
    choose(action.getByLabelText('Destination priority'), 'high');
    choose(screen.getByLabelText('Execution order'), '7');
    fireEvent.click(screen.getByLabelText(/Enable/));
    fireEvent.click(screen.getByLabelText(/processing subsequent/));
    expect(await saved(onSave)).toEqual({
      name: 'Rule', description: 'why', entityType: 'problem', triggerType: 'on_update', isActive: false,
      executionOrder: 7, stopOnMatch: true, conditions: [],
      actions: [{ action_type: 'change_priority', parameters: { priority: 'high' }, order: 0 }],
    });
  });

  it('builds conditions with choices, lists and emptiness checks', async () => {
    backend();
    const { onSave } = open();
    await ready();
    name();
    addAction('add_comment');
    choose(screen.getByLabelText('Comment text'), 'Looking');
    fireEvent.click(screen.getByLabelText(/Internal note/));
    fireEvent.click(button(/Add Condition/));
    const first = group('Condition 1');
    expect(first.getByRole('option', { name: 'Contains' })).toBeInTheDocument();
    choose(first.getByLabelText('Comparison value'), 'printer');
    fireEvent.click(button(/Add Condition/));
    const second = group('Condition 2');
    choose(second.getByLabelText('Combine with previous condition'), 'OR');
    choose(second.getByLabelText('Condition field'), 'priority');
    expect(second.queryByRole('option', { name: 'Contains' })).not.toBeInTheDocument();
    choose(second.getByLabelText('Comparison'), 'in_list');
    expect(button('Create Rule')).toBeDisabled();
    const list = second.getByLabelText('Matching values') as HTMLSelectElement;
    for (const option of Array.from(list.options)) option.selected = true;
    fireEvent.change(list);
    fireEvent.click(button(/Add Condition/));
    const third = group('Condition 3');
    choose(third.getByLabelText('Comparison'), 'not_in_list');
    choose(third.getByLabelText(/Matching values/), 'a\n\n b ');
    fireEvent.click(button(/Add Condition/));
    choose(group('Condition 4').getByLabelText('Comparison'), 'is_empty');
    expect(group('Condition 4').queryByLabelText('Comparison value')).not.toBeInTheDocument();
    const data = await saved(onSave);
    expect(data.conditions).toEqual([
      { field: 'title', operator: 'equals', value: 'printer', logical_operator: 'AND' },
      { field: 'priority', operator: 'in_list', value: ['low', 'high'], logical_operator: 'OR' },
      { field: 'title', operator: 'not_in_list', value: ['a', 'b'], logical_operator: 'AND' },
      { field: 'title', operator: 'is_empty', value: '', logical_operator: 'AND' },
    ]);
    expect(data.actions[0].parameters).toEqual({ content: 'Looking', isInternal: true });
    fireEvent.click(button('Remove condition 4'));
    expect(screen.queryByText('Condition 4')).not.toBeInTheDocument();
  });

  it('requires a reason when a change is failed or a request cancelled', async () => {
    backend();
    const { onSave } = open();
    await ready();
    name();
    choose(screen.getByLabelText(/Entity Type/), 'change');
    await ready();
    const action = addAction('change_status');
    choose(action.getByLabelText('Destination status'), 'failed');
    expect(button('Create Rule')).toBeDisabled();
    choose(action.getByLabelText(/Transition reason \(required\)/), 'broke');
    expect((await saved(onSave)).actions[0].parameters).toEqual({ status: 'failed', reason: 'broke' });
  });

  it('sets fields, clearing nullable ones and checking identifiers', async () => {
    backend();
    const { onSave } = open();
    await ready();
    name();
    const action = addAction('set_field');
    const fieldPicker = () => action.getByLabelText('Field to update');
    expect(action.queryByRole('option', { name: 'Created' })).not.toBeInTheDocument();
    choose(fieldPicker(), 'category_id');
    choose(action.getByLabelText('New value'), 'not-a-uuid');
    expect(button('Create Rule')).toBeDisabled();
    choose(action.getByLabelText('New value'), U1);
    expect(button('Create Rule')).toBeEnabled();
    choose(fieldPicker(), 'status');
    choose(action.getByLabelText('New value'), 'closed');
    expect(action.getByLabelText('Transition reason')).toBeInTheDocument();
    choose(fieldPicker(), 'assignee_id');
    fireEvent.click(action.getByLabelText(/Clear this field/));
    expect(action.queryByLabelText('New value')).not.toBeInTheDocument();
    fireEvent.click(action.getByLabelText(/Clear this field/));
    fireEvent.click(action.getByLabelText(/Clear this field/));
    expect((await saved(onSave)).actions[0].parameters).toEqual({ field: 'assignee_id', value: null });
  });

  it('assigns to people and groups found by search, then reorders and removes actions', async () => {
    const server = backend();
    const { onSave } = open();
    await ready();
    name();
    const first = addAction('assign_to_user');
    await first.findByRole('option', { name: 'Ada · ada@x.test' });
    choose(first.getByLabelText('Search users'), 'ad');
    await waitFor(() => expect(server.sent('GET', '/v1/users').at(-1)!.params).toEqual({ limit: 50, search: 'ad', status: 'active' }));
    await first.findByRole('option', { name: 'Ada · ada@x.test' });
    choose(first.getByLabelText('Assignee'), U1);
    const second = addAction('assign_to_group', 2);
    await second.findByRole('option', { name: 'Ops' });
    choose(second.getByLabelText('Assignment group'), U2);
    fireEvent.click(button('Move action 2 up'));
    fireEvent.click(button('Move action 1 down'));
    fireEvent.click(button('Move action 2 up'));
    const data = await saved(onSave);
    expect(data.actions.map((a: DraftAction) => a.action_type)).toEqual(['assign_to_group', 'assign_to_user']);
    fireEvent.click(button(/Remove action 2/));
    expect(screen.queryByText('Action 2')).not.toBeInTheDocument();
  });

  it('notifies a list of recipients and escalates to a level', async () => {
    backend();
    const { onSave } = open();
    await ready();
    name();
    const notify = addAction('send_notification');
    choose(notify.getByLabelText('Notification message'), 'Heads up');
    fireEvent.click(notify.getByRole('button', { name: 'Add recipient' }));
    fireEvent.click(notify.getByRole('button', { name: 'Add recipient' }));
    await notify.findAllByRole('option', { name: 'Bo' });
    choose(notify.getByLabelText('Recipient 1'), U1);
    choose(notify.getByLabelText('Recipient 2'), U1);
    expect(button('Create Rule')).toBeDisabled();
    choose(notify.getByLabelText('Recipient 2'), U2);
    fireEvent.click(notify.getByRole('button', { name: 'Remove recipient 2' }));
    const escalate = addAction('escalate', 2);
    choose(escalate.getByLabelText(/Escalation level/), '3');
    choose(escalate.getByLabelText(/Escalation level/), '');
    choose(escalate.getByLabelText(/Escalation level/), '2');
    const data = await saved(onSave);
    expect(data.actions[0].parameters).toEqual({ message: 'Heads up', recipientIds: [U1] });
    expect(data.actions[1].parameters).toEqual({ escalationLevel: 2 });
  });

  it('falls back to typing an identifier when the directory cannot be read', async () => {
    backend({ 'GET /v1/users': refuse('no') });
    open();
    await ready();
    const action = addAction('assign_to_user');
    const input = await action.findByLabelText('Assignee ID');
    choose(input, U1);
    expect(input).toHaveValue(U1);
  });

  it('edits an existing rule, keeping its record type and trigger, and shows why saving failed', async () => {
    backend();
    const rule = {
      name: 'Old', description: 'd', entity_type: 'request', trigger_type: 'on_assignment', is_active: false,
      execution_order: 5, stop_on_match: true,
      conditions: [{ field: 'status', operator: 'contains', value: 'new' }],
      actions: [
        { action_type: 'escalate', parameters: {}, order: 1 },
        { action_type: 'assign_to_user', parameters: { userId: U1 }, order: 0 },
      ],
    };
    const { onSave } = open(rule, { onSave: () => Promise.reject(new Error('Name already used')) });
    await waitFor(() => expect(button('Update Rule')).toBeEnabled());
    expect(screen.getByText('Edit Workflow Rule')).toBeInTheDocument();
    expect(screen.getByLabelText(/Entity Type/)).toBeDisabled();
    expect(screen.getByLabelText(/Trigger/)).toBeDisabled();
    submit('Update Rule');
    expect(await screen.findByText(/Name already used|unexpected error/i)).toBeInTheDocument();
    expect(onSave.mock.calls[0]).toBeDefined();
  });

  it('will not save a legacy trigger or an action that is no longer offered', async () => {
    backend();
    const rule = {
      name: 'Legacy', entity_type: 'issue', trigger_type: 'on_schedule', is_active: true, execution_order: 1,
      stop_on_match: false, conditions: [], actions: [{ action_type: 'call_webhook', parameters: {}, order: 0 }],
    };
    open(rule);
    await ready();
    expect(screen.getByRole('option', { name: /Legacy On schedule trigger/ })).toBeInTheDocument();
    expect(screen.getByText(/replace this legacy trigger/)).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Call webhook (unavailable)' })).toBeInTheDocument();
    expect(button('Update Rule')).toBeDisabled();
  });

  it('lets the options be reloaded after a failure', async () => {
    const server = backend({ 'GET /v1/workflows/fields/issue': refuse('down') });
    open();
    expect(await screen.findByText(/Workflow options could not be loaded/)).toBeInTheDocument();
    expect(button(/Add Condition/)).toBeDisabled();
    server.routes['GET /v1/workflows/fields/issue'] = { data: fields };
    fireEvent.click(button('Retry'));
    await waitFor(() => expect(button(/Add Condition/)).toBeEnabled());
  });

  it('closes from Cancel or Escape, but not while saving', () => {
    backend();
    const idle = open();
    const dialog = screen.getByRole('dialog', { hidden: true });
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    fireEvent.click(button('Cancel'));
    expect(idle.onClose).toHaveBeenCalledTimes(2);
    idle.view.unmount();
    const busy = open(null, { isLoading: true });
    fireEvent(screen.getByRole('dialog', { hidden: true }), new Event('cancel', { cancelable: true }));
    expect(button('Cancel')).toBeDisabled();
    expect(button('Saving…')).toBeDisabled();
    expect(busy.onClose).not.toHaveBeenCalled();
  });
});

describe('completeAction', () => {
  const action = (action_type: string, parameters: Record<string, unknown>) =>
    ({ action_type, parameters, order: 0 }) as DraftAction;

  it('judges each kind of action by the parameters it needs', () => {
    const ok = (a: DraftAction, entity: 'issue' | 'request' = 'issue') => completeAction(a, fields, entity);
    expect(ok(action('change_priority', { priority: 'low' }))).toBe(true);
    expect(ok(action('change_priority', { priority: 'urgent' }))).toBe(false);
    expect(ok(action('change_status', { status: 'cancelled' }), 'request')).toBe(false);
    expect(ok(action('set_field', { field: 'status', value: 'cancelled' }), 'request')).toBe(false);
    expect(ok(action('set_field', { field: 'category', value: U1 }))).toBe(true);
    expect(ok(action('set_field', { field: 'title', value: null }))).toBe(false);
    expect(ok(action('set_field', { field: 'title', value: ' ' }))).toBe(false);
    expect(ok(action('set_field', { field: 'nope', value: 'x' }))).toBe(false);
    expect(ok(action('assign_to_group', { groupId: 'x' }))).toBe(false);
    expect(ok(action('assign_to_user', { userId: U1 }))).toBe(true);
    expect(ok(action('send_notification', { message: 'm', recipientIds: [] }))).toBe(false);
    expect(ok(action('add_comment', {}))).toBe(false);
    expect(ok(action('escalate', {}))).toBe(true);
    expect(ok(action('escalate', { escalationLevel: 0 }))).toBe(false);
    expect(ok(action('', {}))).toBe(false);
  });
});
