import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/auth';
import {
  DashboardViewControls,
  defaultPanels,
  defaultSources,
  useDashboardViews,
  type DashboardView,
} from '../dashboard/dashboard-views';

vi.hoisted(() => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
});

const mine: DashboardView = {
  id: 'v1',
  name: 'Mine',
  widgets: ['volume', 'activity'],
  days: 14,
  shared: false,
  sources: defaultSources,
  owned: true,
};
const theirs: DashboardView = { ...mine, id: 'v2', name: 'Team', owned: false, sources: undefined };

const signIn = (permissions: string[], roles: string[] = []) =>
  useAuthStore.setState({
    isAuthenticated: true,
    user: { id: 'me', email: 'me@acme.test', name: 'Me', tenantSlug: 'acme', roles, permissions },
  });

function Harness() {
  const views = useDashboardViews();
  const [id, setId] = useState('v1');
  return (
    <>
      <output aria-label="selected">{id}</output>
      <DashboardViewControls views={views.data ?? []} view={views.data?.find((v) => v.id === id)} select={setId} />
    </>
  );
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>,
  );
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
});
beforeEach(() => signIn(['dashboards:read', 'dashboards:manage']));
afterEach(() => vi.restoreAllMocks());

describe('dashboard views', () => {
  it('is hidden for someone who can neither pick nor manage a view', () => {
    signIn([]);
    const get = vi.spyOn(api, 'get');
    const { container } = mount();
    expect(container.querySelector('.dashboard-view-controls')).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });

  it('lets a reader switch views without offering to edit them', async () => {
    signIn(['dashboards:read']);
    vi.spyOn(api, 'get').mockResolvedValue({ data: { views: [mine, theirs] } });
    mount();
    await screen.findByLabelText('Dashboard view');
    change('Dashboard view', 'v2');
    expect(screen.getByLabelText('selected')).toHaveTextContent('v2');
    expect(screen.queryByRole('button', { name: 'New view' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit view' })).toBeNull();
  });

  it('creates a shared view with reordered panels and chosen sources', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: { views: [] } });
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { view: { ...mine, id: 'v9', name: 'Ops' } } });
    mount();
    click('New view');
    expect(screen.getByRole('button', { name: 'Save view' })).toBeDisabled();
    change('View name', '  Ops  ');
    expect(screen.getByRole('button', { name: 'Move Work volume up' })).toBeDisabled();
    click('Move Work volume down');
    click('Move Change schedule up');
    fireEvent.click(screen.getByLabelText('Change schedule'));
    fireEvent.click(screen.getByLabelText('Change schedule'));
    change('Volume data source', 'changes');
    change('Recent activity data source', 'request');
    change('Default volume period', '30');
    fireEvent.click(screen.getByLabelText('Share with workspace'));
    expect(screen.getByText(/can open this view using its address/)).toBeInTheDocument();
    click('Save view');
    await waitFor(() => expect(screen.getByLabelText('selected')).toHaveTextContent('v9'));
    expect(post).toHaveBeenCalledWith('/v1/reports/views', {
      name: 'Ops',
      widgets: ['priorities', 'volume', 'activity', 'changes'],
      days: 30,
      shared: true,
      sources: { volume: 'changes', activity: 'request' },
    });
  });

  it('cannot save a view with no panels, and Escape closes the dialog', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: { views: [] } });
    mount();
    click('New view');
    change('View name', 'Empty');
    for (const name of ['Work volume', 'Priority distribution', 'Recent activity', 'Change schedule']) {
      fireEvent.click(screen.getByLabelText(name));
    }
    expect(defaultPanels).toHaveLength(4);
    expect(screen.getByRole('button', { name: 'Save view' })).toBeDisabled();
    expect(screen.queryByLabelText('Volume data source')).toBeNull();
    fireEvent(screen.getByRole('dialog', { hidden: true }), new Event('cancel', { cancelable: true }));
    expect(screen.queryByLabelText('View name')).toBeNull();
  });

  it('updates an owned view and reports a failed save', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: { views: [mine] } });
    const put = vi.spyOn(api, 'put').mockRejectedValueOnce(new Error('down'));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit view' }));
    change('View name', 'Renamed');
    click('Save view');
    expect(await screen.findByRole('alert', { hidden: true })).toHaveTextContent('could not be saved');
    put.mockResolvedValue({ data: { view: { ...mine, name: 'Renamed' } } });
    click('Save view');
    await waitFor(() => expect(screen.queryByLabelText('View name')).toBeNull());
    expect(put).toHaveBeenLastCalledWith('/v1/reports/views/v1', expect.objectContaining({ name: 'Renamed' }));
  });

  it('deletes only after confirmation', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: { views: [mine] } });
    const del = vi.spyOn(api, 'delete').mockResolvedValue({});
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit view' }));
    click('Delete view');
    click('Keep view');
    click('Cancel');
    expect(del).not.toHaveBeenCalled();
    click('Edit view');
    click('Delete view');
    click('Confirm delete');
    await waitFor(() => expect(del).toHaveBeenCalledWith('/v1/reports/views/v1'));
    await waitFor(() => expect(screen.getByLabelText('selected')).toHaveTextContent(''));
  });
});
