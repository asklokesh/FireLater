import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@/test/utils';
import { Header } from '../header';
import { workspaceBreadcrumbItems } from '../workspace-breadcrumbs';

const mocks = vi.hoisted(() => ({ push: vi.fn(), list: vi.fn(), count: vi.fn(), read: vi.fn() }));
vi.mock('next/navigation', () => ({ usePathname: () => '/issues/12', useRouter: () => ({ push: mocks.push }) }));
vi.mock('@/lib/api', () => ({ notificationsApi: { list: mocks.list, getUnreadCount: mocks.count, markAllRead: mocks.read } }));
beforeEach(() => {
  mocks.count.mockResolvedValue({ count: 1 }); mocks.list.mockResolvedValue({ data: [{ id: '1', title: 'Needs approval', body: 'Network change' }] });
});
afterEach(() => { vi.clearAllMocks(); });

describe('Workspace header', () => {
  it('identifies the current page and submits a global search', () => {
    render(<Header />);
    expect(screen.getByText('Issues')).toBeVisible();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const field = screen.getByRole('searchbox', { name: 'Search everything' });
    expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: 'VPN + network' } });
    fireEvent.submit(screen.getByRole('search'));
    expect(mocks.push).toHaveBeenCalledWith('/search?q=VPN%20%2B%20network');
  });
  it('links to a real record detail from an editor without inventing section pages', () => {
    const id = '1d7f9240-09ec-42cb-ab73-82a198b5f503';
    expect(workspaceBreadcrumbItems('/issues/' + id + '/edit', 'INC-123')).toEqual([
      {label:'Issues',href:'/issues'}, {label:'INC-123',href:'/issues/'+id}, {label:'Edit',href:'/issues/'+id+'/edit'},
    ]);
    expect(workspaceBreadcrumbItems('/oncall/schedules/' + id, 'Global rotation').map(i => i.href))
      .toEqual(['/oncall', '/oncall/schedules/'+id]);
  });
  it('offers valid creation destinations and closes with Escape', () => {
    render(<Header />);
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(screen.getByRole('link', { name: 'New issue' })).toHaveAttribute('href', '/issues/new');
    expect(screen.getByRole('link', { name: 'New change' })).toHaveAttribute('href', '/changes/new');
    expect(screen.getByRole('link', { name: 'Service request' })).toHaveAttribute('href', '/catalog');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('link', { name: 'New issue' })).toBeNull();
  });
  it('loads user notices and marks them read', async () => {
    render(<Header />);
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
    expect(await screen.findByText('Needs approval')).toBeVisible();
    fireEvent.click(await screen.findByRole('button', { name: 'Mark all notifications read' }));
    await waitFor(() => expect(mocks.read).toHaveBeenCalled());
  });
});
