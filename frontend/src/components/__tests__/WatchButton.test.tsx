import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('@/lib/api', () => ({ watchApi: { get: vi.fn(), set: vi.fn() } }));

import { watchApi } from '@/lib/api';
import { WatchButton } from '../WatchButton';

describe('WatchButton', () => {
  beforeEach(() => vi.clearAllMocks());

  it('watches and unwatches the ticket', async () => {
    vi.mocked(watchApi.get).mockResolvedValue({ watching: false, watcherCount: 0 });
    vi.mocked(watchApi.set)
      .mockResolvedValueOnce({ watching: true, watcherCount: 1 })
      .mockResolvedValueOnce({ watching: false, watcherCount: 0 });
    render(<WatchButton resource="issues" id="i1" />);

    fireEvent.click(await screen.findByRole('button', { name: /^Watch/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Unwatch \(1\)/ }));

    await screen.findByRole('button', { name: /^Watch \(0\)/ });
    expect(vi.mocked(watchApi.set).mock.calls).toEqual([['issues', 'i1', true], ['issues', 'i1', false]]);
  });

  it('offers nothing when the state cannot be read', async () => {
    vi.mocked(watchApi.get).mockRejectedValue(new Error('403'));
    render(<WatchButton resource="requests" id="r1" />);
    await waitFor(() => expect(watchApi.get).toHaveBeenCalled());
    expect(screen.queryByRole('button')).toBeNull();
  });
});
