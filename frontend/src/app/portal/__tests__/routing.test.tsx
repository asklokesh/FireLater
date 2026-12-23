import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const replace = vi.fn();
let pathname = '/problems';
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
  usePathname: () => pathname,
}));
vi.mock('@/components/layout/sidebar', () => ({ Sidebar: () => <nav aria-label="Main">Problems</nav> }));
vi.mock('@/components/layout/header', () => ({ Header: () => <header>Create</header> }));
vi.mock('@/components/assistant/workspace-assistant', () => ({ default: () => null }));

let session: { ready: boolean; isAuthenticated: boolean; user: { name: string; roles: string[] } };
vi.mock('@/hooks/useRequireSession', () => ({ useRequireSession: () => session }));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => vi.fn() }));
vi.mock('@/components/layout/notifications-menu', () => ({ NotificationsMenu: () => <button>Notifications</button> }));

import DashboardLayout from '@/app/(dashboard)/layout';
import PortalLayout from '@/app/portal/layout';
import { destinationAfterSignIn } from '@/lib/cab-invitation-return';
import { homeFor } from '@/lib/portal';

const signedIn = (...roles: string[]) => ({ ready: true, isAuthenticated: true, user: { name: 'Erin', roles } });

describe('requester routing', () => {
  beforeEach(() => {
    replace.mockClear();
    pathname = '/problems';
  });

  it('sends only requester-only accounts to the portal after sign-in', () => {
    expect(destinationAfterSignIn(homeFor({ roles: ['requester'] }))).toBe('/portal');
    for (const roles of [['admin'], ['agent'], ['manager'], ['requester', 'agent'], ['auditor'], []]) {
      expect(homeFor({ roles }), roles.join()).toBe('/dashboard');
    }
  });

  it('moves a requester off a workspace page without rendering it', () => {
    session = signedIn('requester');
    render(<DashboardLayout>Problem list</DashboardLayout>);
    expect(replace).toHaveBeenCalledWith('/portal');
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.queryByText('Problem list')).not.toBeInTheDocument();
  });

  it('opens a CAB invitation for a requester without the workspace around it', () => {
    session = signedIn('requester');
    pathname = '/my-work/cab/00000000-0000-0000-0000-000000000001';
    render(<DashboardLayout>Invitation</DashboardLayout>);
    expect(replace).not.toHaveBeenCalled();
    expect(screen.getByText('Invitation')).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('leaves the workspace as it was for staff', () => {
    session = signedIn('agent');
    render(<DashboardLayout>Problem list</DashboardLayout>);
    expect(replace).not.toHaveBeenCalled();
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
    expect(screen.getByText('Problem list')).toBeInTheDocument();
  });

  it('gives a requester portal navigation only', () => {
    session = signedIn('requester');
    pathname = '/portal';
    render(<PortalLayout>Home content</PortalLayout>);
    expect(screen.getByRole('button', { name: 'Notifications' })).toBeInTheDocument();
    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '#portal-main', '/portal', '/portal', '/portal/items', '/portal/report', '/portal/request',
    ]);
  });
});
