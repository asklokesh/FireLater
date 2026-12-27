import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { button, fakeBackend, field, garbled, refuse, renderPage } from './fake-backend';
import GroupsPage from '@/app/(dashboard)/admin/groups/page';

const GROUPS = '/v1/groups';
const group = (id: string, type: string, extra: Record<string, unknown> = {}) => ({
  id, name: `Group ${id}`, type, description: null, email: null, manager_id: null, parent_id: null, ...extra,
});
const groups = [
  group('g1', 'team', { description: 'Front line', email: 'front@x.test', manager_name: 'Ada', member_count: 2 }),
  group('g2', 'department'),
  group('g3', 'unknown'),
];
const members = [
  { id: 'm1', user_id: 'u1', role: 'lead', name: 'Uma', email: 'uma@x.test' },
  { id: 'm2', user_id: 'u2', role: 'member', name: '', email: 'vic@x.test' },
];
const users = [
  { id: 'u1', name: 'Uma', email: 'uma@x.test' },
  { id: 'u3', name: 'Wes', email: 'wes@x.test' },
];

function backend(extra: Record<string, unknown> = {}) {
  return fakeBackend({
    'GET /v1/groups': { data: groups, pagination: { total: 45 } },
    'GET /v1/users': { data: users },
    'POST /v1/groups': {},
    'DELETE /v1/groups/g1': {},
    'GET /v1/groups/g1/members': { data: members },
    'POST /v1/groups/g1/members': {},
    'DELETE /v1/groups/g1/members/u1': {},
    ...extra,
  });
}
const lastList = (server: ReturnType<typeof backend>) => server.sent('GET', GROUPS).at(-1)!.params;
const stat = (label: string) => screen.getAllByText(label, { selector: 'p' })[0].nextElementSibling!.textContent;
const rowMenu = (name: string) => {
  const cells = within(screen.getByText(name).closest('tr')!).getAllByRole('button');
  fireEvent.click(cells.at(-1)!);
};
const openMembers = () => fireEvent.click(button(/2 members/));

describe('Groups', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('lists groups with their type, manager and totals', async () => {
    backend();
    renderPage(<GroupsPage />);
    expect(await screen.findByText('Group g1')).toBeInTheDocument();
    expect(screen.getByText('front@x.test')).toBeInTheDocument();
    expect(screen.getByText('Ada')).toBeInTheDocument();
    expect(stat('Total Groups')).toBe('45');
    expect(stat('Teams')).toBe('1');
    expect(stat('Departments')).toBe('1');
    expect(screen.getByText('Showing 3 of 45 groups')).toBeInTheDocument();
  });

  it('searches, filters by type and pages on the server', async () => {
    const server = backend();
    renderPage(<GroupsPage />);
    await screen.findByText('Group g1');
    expect(button('Previous')).toBeDisabled();
    fireEvent.click(button('Next'));
    await waitFor(() => expect(lastList(server)).toEqual({ page: 2, limit: 20 }));
    fireEvent.click(button('Previous'));
    await waitFor(() => expect(lastList(server)).toEqual({ page: 1, limit: 20 }));
    fireEvent.change(screen.getByPlaceholderText('Search by name...'), { target: { value: 'front' } });
    fireEvent.click(button(/Filters/));
    fireEvent.change(field('Type'), { target: { value: 'team' } });
    await waitFor(() => expect(lastList(server)).toEqual({ page: 1, limit: 20, search: 'front', type: 'team' }));
    fireEvent.click(button(/Filters/));
    expect(screen.queryByText('All Types')).not.toBeInTheDocument();
  });

  it('creates a group from the empty state', async () => {
    const server = backend({ 'GET /v1/groups': {} });
    renderPage(<GroupsPage />);
    expect(await screen.findByText('No groups found')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: /Add Group/ })[1]);
    fireEvent.click(button('Cancel'));
    fireEvent.click(screen.getAllByRole('button', { name: /Add Group/ })[0]);
    fireEvent.click(screen.getByRole('heading', { name: 'Create Group' }).nextElementSibling!);
    expect(screen.queryByRole('heading', { name: 'Create Group' })).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: /Add Group/ })[0]);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'DBAs' } });
    fireEvent.change(field('Description'), { target: { value: 'databases' } });
    fireEvent.change(field('Type'), { target: { value: 'distribution' } });
    fireEvent.change(screen.getByLabelText('Email (optional)'), { target: { value: 'dba@x.test' } });
    fireEvent.change(field('Manager (optional)'), { target: { value: 'u1' } });
    fireEvent.submit(button('Create Group').closest('form')!);
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Create Group' })).not.toBeInTheDocument());
    expect(server.sent('POST', GROUPS)[0].body).toEqual({
      name: 'DBAs', description: 'databases', type: 'distribution', email: 'dba@x.test', managerId: 'u1',
    });
  });

  it('shows why a group could not be created', async () => {
    const server = backend({ 'POST /v1/groups': refuse('Name already exists') });
    renderPage(<GroupsPage />);
    await screen.findByText('Group g1');
    fireEvent.click(button(/Add Group/));
    fireEvent.submit(button('Create Group').closest('form')!);
    expect(await screen.findByText('Name already exists')).toBeInTheDocument();
    expect(server.sent('POST', GROUPS)[0].body).toEqual({ name: '', type: 'team' });
    server.routes['POST /v1/groups'] = garbled();
    fireEvent.submit(button(/Create Group/).closest('form')!);
    expect(await screen.findByText('Failed to create group')).toBeInTheDocument();
  });

  it('manages members: add, list and remove with confirmation', async () => {
    const server = backend();
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    renderPage(<GroupsPage />);
    await screen.findByText('Group g1');
    openMembers();
    expect(await screen.findByText('vic@x.test')).toBeInTheDocument();
    expect(screen.getByText('Lead', { selector: 'span' })).toBeInTheDocument();
    expect(screen.getByText('?')).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Uma (uma@x.test)' })).not.toBeInTheDocument();
    const form = field('Add Member').closest('form')!;
    fireEvent.submit(form);
    expect(server.sent('POST', `${GROUPS}/g1/members`)).toHaveLength(0);
    fireEvent.change(field('Add Member'), { target: { value: 'u3' } });
    fireEvent.change(field('Role'), { target: { value: 'lead' } });
    fireEvent.submit(form);
    await waitFor(() => expect(server.sent('GET', `${GROUPS}/g1/members`)).toHaveLength(2));
    expect(server.sent('POST', `${GROUPS}/g1/members`)[0].body).toEqual({ userId: 'u3', role: 'lead' });

    const removeFirst = async () => {
      const email = await screen.findByText('uma@x.test');
      fireEvent.click(within(email.parentElement!.parentElement!.parentElement!).getByRole('button'));
    };
    await removeFirst();
    expect(server.sent('DELETE', `${GROUPS}/g1/members/u1`)).toHaveLength(0);
    confirm.mockReturnValue(true);
    await removeFirst();
    await waitFor(() => expect(server.sent('DELETE', `${GROUPS}/g1/members/u1`)).toHaveLength(1));
    fireEvent.click(button('Close'));
    expect(screen.queryByText('Manage group members')).not.toBeInTheDocument();
  });

  it('opens members from the row menu and describes an empty group', async () => {
    backend({ 'GET /v1/groups/g1/members': {} });
    renderPage(<GroupsPage />);
    await screen.findByText('Group g1');
    rowMenu('Group g1');
    fireEvent.click(button(/Manage Members/));
    expect(await screen.findByText('No members in this group yet')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Manage group members').parentElement!.nextElementSibling!);
    expect(screen.queryByText('Manage group members')).not.toBeInTheDocument();
  });

  it('closes the row menu, and deletes only after confirmation', async () => {
    const server = backend();
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    renderPage(<GroupsPage />);
    await screen.findByText('Group g1');
    rowMenu('Group g1');
    fireEvent.click(button(/Edit Group/));
    expect(screen.queryByRole('button', { name: /Delete Group/ })).not.toBeInTheDocument();
    rowMenu('Group g1');
    rowMenu('Group g1');
    rowMenu('Group g1');
    fireEvent.click(button(/Delete Group/));
    expect(server.sent('DELETE', `${GROUPS}/g1`)).toHaveLength(0);
    confirm.mockReturnValue(true);
    fireEvent.click(button(/Delete Group/));
    await waitFor(() => expect(server.sent('DELETE', `${GROUPS}/g1`)).toHaveLength(1));
  });

  it('logs failures it cannot show on screen', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('confirm', () => true);
    backend({
      'GET /v1/users': refuse('users down'),
      'DELETE /v1/groups/g1': refuse('in use'),
      'GET /v1/groups/g1/members': { data: members },
      'POST /v1/groups/g1/members': refuse('already a member'),
      'DELETE /v1/groups/g1/members/u1': refuse('last lead'),
    });
    renderPage(<GroupsPage />);
    await screen.findByText('Group g1');
    await waitFor(() => expect(log).toHaveBeenCalledWith('Failed to load users:', expect.anything()));
    rowMenu('Group g1');
    fireEvent.click(button(/Delete Group/));
    await waitFor(() => expect(log).toHaveBeenCalledWith('Failed to delete group:', expect.anything()));
    openMembers();
    const email = await screen.findByText('uma@x.test');
    fireEvent.click(within(email.parentElement!.parentElement!.parentElement!).getByRole('button'));
    await waitFor(() => expect(log).toHaveBeenCalledWith('Failed to remove member:', expect.anything()));
  });

  it('logs a failed group list, member list and member add', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const server = backend({ 'GET /v1/groups/g1/members': refuse('no access') });
    const view = renderPage(<GroupsPage />);
    await screen.findByText('Group g1');
    openMembers();
    await waitFor(() => expect(log).toHaveBeenCalledWith('Failed to load members:', expect.anything()));
    server.routes['POST /v1/groups/g1/members'] = refuse('already a member');
    await screen.findByRole('option', { name: 'Wes (wes@x.test)' });
    fireEvent.change(field('Add Member'), { target: { value: 'u3' } });
    fireEvent.submit(field('Add Member').closest('form')!);
    await waitFor(() => expect(log).toHaveBeenCalledWith('Failed to add member:', expect.anything()));
    view.unmount();
    server.routes['GET /v1/groups'] = refuse('down');
    renderPage(<GroupsPage />);
    await waitFor(() => expect(log).toHaveBeenCalledWith('Failed to load groups:', expect.anything()));
  });
});
