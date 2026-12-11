import { describe, it, expect, vi } from 'vitest';
import { redirect } from 'next/navigation';
import NewRequestPage from '../page';

vi.mock('next/navigation', () => ({ redirect: vi.fn() }));

describe('NewRequestPage', () => {
  it('sends the header "New Request" link to the service catalog', () => {
    NewRequestPage();

    expect(redirect).toHaveBeenCalledWith('/catalog');
  });
});
