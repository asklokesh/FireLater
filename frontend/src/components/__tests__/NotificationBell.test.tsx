import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('@/lib/api', () => ({
  notificationsApi: { list: vi.fn(), getUnreadCount: vi.fn(), markRead: vi.fn(), markAllRead: vi.fn() },
}));
vi.mock('next/link', () => ({
  default: ({ children, href, onClick }: { children: React.ReactNode; href: string; onClick?: () => void }) => (
    <a href={href} onClick={onClick}>{children}</a>
  ),
}));

import { notificationsApi } from '@/lib/api';
import { NotificationBell } from '../layout/NotificationBell';

const unread = {
  id: 'n1', title: '[ISS-00001] Issue Assigned', body: 'You have been assigned', entity_type: 'issue',
  entity_id: 'i1', read_at: null, created_at: '2026-12-22T00:00:00Z',
};

describe('NotificationBell', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(notificationsApi.list).mockResolvedValue({ data: [unread] });
    vi.mocked(notificationsApi.getUnreadCount).mockResolvedValue({ count: 1 });
    vi.mocked(notificationsApi.markRead).mockResolvedValue({});
  });

  it('shows the user their notifications and marks one read when opened', async () => {
    render(<NotificationBell />);
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    const link = screen.getByRole('link', { name: /Issue Assigned/ });
    expect(link).toHaveAttribute('href', '/issues/i1');
    fireEvent.click(link);
    await waitFor(() => expect(notificationsApi.markRead).toHaveBeenCalledWith('n1'));
  });

  it('says when there is nothing', async () => {
    vi.mocked(notificationsApi.list).mockResolvedValue({ data: [] });
    vi.mocked(notificationsApi.getUnreadCount).mockResolvedValue({ count: 0 });
    render(<NotificationBell />);
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
    expect(await screen.findByText('No new notifications')).toBeInTheDocument();
    expect(screen.queryByTestId('unread-dot')).toBeNull();
  });
});
