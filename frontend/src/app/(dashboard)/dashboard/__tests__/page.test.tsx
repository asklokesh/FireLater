import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@/test/utils';
import DashboardPage from '../page';

const queries = vi.hoisted(() => ({
  useDashboard: vi.fn(), useRecentActivity: vi.fn(), useUpcomingChanges: vi.fn(),
  useIssueTrends: vi.fn(), useIssuesByPriority: vi.fn(),
}));
vi.mock('@/hooks/useApi', () => queries);
const ready = (data: unknown) => ({ data, isLoading: false, isError: false });

beforeEach(() => {
  vi.clearAllMocks();
  queries.useDashboard.mockReturnValue(ready({
    issues: { open: '10', critical_open: '2' }, changes: { scheduled: '4', in_progress: '1' },
    requests: { pending: '7', total: '13' }, health: { avg_score: '89.0' }, applications: { total: '3' },
  }));
  queries.useRecentActivity.mockReturnValue(ready({ activity: [
    { id: 'abc', type: 'issue', reference_id: 'INC-01', title: 'Email delivery delays', status: 'new', created_at: '2026-01-10' },
    { id: 'xyz', type: 'request', reference_id: 'REQ-01', title: 'New laptop', status: 'submitted', created_at: '2026-01-10' },
  ] }));
  queries.useUpcomingChanges.mockReturnValue(ready({ changes: [
    { id: 'change-1', reference_id: 'CHG-91', title: 'Upgrade proxy', risk_level: 'low', scheduled_start: '2026-01-11' },
  ] }));
  queries.useIssueTrends.mockReturnValue(ready({ trends: [] }));
  queries.useIssuesByPriority.mockReturnValue(ready({ data: [{ priority: 'high', count: '2' }, { priority: 'low', count: '8' }] }));
});

describe('Operations overview', () => {
  it('shows current numeric values and opens the matching queue', () => {
    render(<DashboardPage />);
    expect(screen.getByRole('heading', { name: 'Operations overview' })).toBeVisible();
    const changes = screen.getByRole('link', { name: /Active changes/ });
    expect(changes).toHaveAttribute('href', '/changes');
    expect(within(changes).getByText('5')).toBeVisible();
    expect(screen.getByRole('link', { name: /Open issues/ })).toHaveTextContent('2 critical');
    expect(screen.getByRole('link', { name: /Active requests/ })).toHaveAttribute('href', '/requests');
    expect(screen.getByRole('link', { name: /Application health/ })).toHaveTextContent('89%');
    expect(screen.getByText('80%')).toBeVisible();
  });
  it('preserves a genuine zero score', () => {
    queries.useDashboard.mockReturnValue(ready({ health: { avg_score: 0 } }));
    render(<DashboardPage />);
    expect(screen.getByRole('link', { name: /Application health/ })).toHaveTextContent('0%');
  });
  it('changes trend period, pauses polling and can resume', () => {
    render(<DashboardPage />);
    fireEvent.change(screen.getByLabelText('Issue volume period'), { target: { value: '30' } });
    expect(queries.useIssueTrends).toHaveBeenLastCalledWith(30, { refetchInterval: 30000 });
    fireEvent.click(screen.getByRole('button', { name: 'Live' }));
    expect(queries.useDashboard).toHaveBeenLastCalledWith({ refetchInterval: false });
    fireEvent.click(screen.getByRole('button', { name: 'Paused' }));
    expect(queries.useDashboard).toHaveBeenLastCalledWith({ refetchInterval: 30000 });
  });
  it('links directly to work records and filters the feed', () => {
    render(<DashboardPage />);
    expect(screen.getByRole('link', { name: /Email delivery delays/ })).toHaveAttribute('href', '/issues/abc');
    expect(screen.getByRole('link', { name: /Upgrade proxy/ })).toHaveAttribute('href', '/changes/change-1');
    fireEvent.change(screen.getByLabelText('Filter activity type'), { target: { value: 'request' } });
    expect(screen.queryByText('Email delivery delays')).toBeNull();
    expect(screen.getByRole('link', { name: /New laptop/ })).toHaveAttribute('href', '/requests/xyz');
    fireEvent.change(screen.getByLabelText('Filter activity type'), { target: { value: 'change' } });
    expect(screen.getByText('No recent activity for this selection.')).toBeVisible();
  });
  it('exposes loading, empty and retry states for separate datasets', () => {
    queries.useDashboard.mockReturnValue({ isError: true });
    queries.useRecentActivity.mockReturnValue({ isLoading: true });
    queries.useUpcomingChanges.mockReturnValue(ready({ changes: [] }));
    render(<DashboardPage />);
    expect(within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' })).toBeVisible();
    expect(screen.getByText('Loading activity…')).toBeVisible();
    expect(screen.getByText('No changes scheduled this week.')).toBeVisible();
    expect(screen.getByText('No issue activity in this period.')).toBeVisible();
  });
  it('opens the persistent assistant', () => {
    const open = vi.fn(); window.addEventListener('firelater:open-assistant', open, { once: true });
    render(<DashboardPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Ask assistant' }));
    expect(open).toHaveBeenCalledOnce();
  });
});
