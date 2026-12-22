import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, within } from '@/test/utils';
import { Sidebar, routeTitle } from '../sidebar';

const session = vi.hoisted(() => ({ roles: ['admin'], path: '/issues/123', logout: vi.fn() }));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: { name: 'Avery Woods', email: 'avery@example.test', tenantSlug: 'north-star', roles: session.roles }, logout: session.logout }) }));
vi.mock('next/navigation', () => ({ usePathname: () => session.path }));
beforeEach(() => { session.roles = ['admin']; session.path = '/issues/123'; session.logout.mockReset(); });
function mount() {
  const { container } = render(<Sidebar />);
  return within(container.querySelector('.workspace-desktop-sidebar') as HTMLElement);
}
describe('Workspace navigation', () => {
  it('links to queues and identifies the current section on detail pages', () => {
    const navigation = mount();
    expect(navigation.getByRole('link', { name: 'Issues', exact: true })).toHaveAttribute('aria-current', 'page');
    expect(navigation.getByRole('link', { name: 'Overview', exact: true })).not.toHaveAttribute('aria-current');
    expect(navigation.getByRole('link', { name: 'Requests', exact: true })).toHaveAttribute('href', '/requests');
    expect(routeTitle('/admin/audit-logs')).toBe('Audit logs');
    expect(routeTitle('/changes/calendar')).toBe('Change calendar');
  });
  it('exposes administrative tools to administrators', () => {
    session.path = '/admin/roles';
    const navigation = mount();
    expect(navigation.getByRole('link', { name: 'Roles', exact: true })).toHaveAttribute('aria-current', 'page');
    expect(navigation.getByRole('link', { name: 'Users', exact: true })).toHaveAttribute('href', '/admin/users');
  });
  it('hides administration for a standard user and signs out', () => {
    session.roles = ['user'];
    const navigation = mount();
    expect(navigation.queryByText('Administration')).toBeNull();
    expect(navigation.getByText('Avery Woods')).toBeVisible();
    fireEvent.click(navigation.getByRole('button', { name: 'Sign out' }));
    expect(session.logout).toHaveBeenCalledOnce();
  });
});
