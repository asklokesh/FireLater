import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { button, fakeBackend, garbled, refuse, renderPage, signIn } from './fake-backend';
import MakerCheckerPage from '@/app/(dashboard)/admin/maker-checker/page';

const OPS = '/v1/maker-checker/operations';
const op = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id, operation_type: 'delete', entity_type: 'role', entity_id: `ent-${id}`, justification: `Why ${id}`,
  maker_id: 'someone', maker_email: 'maker@x.test', status, created_at: '2026-03-01T12:00:00Z', ...extra,
});
const all = [
  op('p', 'pending', { expires_at: '2026-03-05T12:00:00Z' }),
  op('own', 'pending', { maker_id: 'user-1', justification: undefined }),
  op('ok', 'approved', { decided_at: '2026-03-02T12:00:00Z', checker_email: 'checker@x.test', checker_comment: 'looks right' }),
  op('no', 'rejected', { decided_at: '2026-03-02T12:00:00Z', checker_email: 'checker@x.test' }),
  op('old', 'expired'),
];

function backend(extra: Record<string, unknown> = {}) {
  return fakeBackend({
    'GET /v1/maker-checker/operations': (c: { params?: { status?: string } }) => ({
      operations: c.params?.status ? all.filter((o) => o.status === c.params!.status) : all,
    }),
    'POST /v1/maker-checker/operations/p/approve': {},
    'POST /v1/maker-checker/operations/p/reject': {},
    ...extra,
  });
}
const approve = () => {
  fireEvent.click(button('Approve'));
  fireEvent.click(button('Confirm Approve'));
};
const reject = (reason: string) => {
  fireEvent.click(button('Reject'));
  fireEvent.change(screen.getByPlaceholderText(/Explain why/), { target: { value: reason } });
  fireEvent.click(button('Confirm Reject'));
};

describe('Maker-checker approvals', () => {
  beforeEach(() => signIn());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('asks for pending operations and offers a decision only on other people’s', async () => {
    const server = backend();
    renderPage(<MakerCheckerPage />);
    expect(await screen.findByText('Why p')).toBeInTheDocument();
    expect(server.sent('GET', OPS)[0].params).toEqual({ status: 'pending' });
    expect(screen.getByText('Entity ID: ent-own')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Approve' })).toHaveLength(1);
    expect(screen.getByText('Never')).toBeInTheDocument();
    expect(screen.getAllByText('0 of 1')).toHaveLength(2);
  });

  it('filters by outcome and shows who decided', async () => {
    const server = backend();
    renderPage(<MakerCheckerPage />);
    await screen.findByText('Why p');
    fireEvent.click(button('Approved'));
    expect(await screen.findByText('looks right')).toBeInTheDocument();
    expect(screen.getByText('1 of 1')).toBeInTheDocument();
    expect(screen.getByText(/checker@x.test/)).toBeInTheDocument();
    fireEvent.click(button('All'));
    expect(await screen.findByText('Why old')).toBeInTheDocument();
    expect(server.sent('GET', OPS).at(-1)!.params).toEqual({});
  });

  it.each([
    ['pending', 'No pending requests awaiting approval'],
    ['rejected', 'No rejected requests at this time'],
    ['all', 'No all requests at this time'],
  ])('describes an empty %s list', async (tab, message) => {
    backend({ 'GET /v1/maker-checker/operations': { operations: [] } });
    renderPage(<MakerCheckerPage />);
    await screen.findByText('No pending approvals');
    if (tab !== 'pending') fireEvent.click(button(tab[0].toUpperCase() + tab.slice(1)));
    expect(await screen.findByText(message)).toBeInTheDocument();
  });

  it('approves with the typed comment and clears the confirmation after three seconds', async () => {
    const server = backend();
    renderPage(<MakerCheckerPage />);
    await screen.findByText('Why p');
    fireEvent.click(button('Approve'));
    fireEvent.click(button('Cancel'));
    expect(screen.queryByPlaceholderText('Add a comment...')).not.toBeInTheDocument();
    fireEvent.click(button('Approve'));
    fireEvent.change(screen.getByPlaceholderText('Add a comment...'), { target: { value: 'fine' } });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(button('Confirm Approve'));
    expect(await screen.findByText('Request approved successfully')).toBeInTheDocument();
    expect(server.sent('POST', `${OPS}/p/approve`)[0].body).toEqual({ comment: 'fine' });
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(screen.queryByText('Request approved successfully')).not.toBeInTheDocument();
  });

  it('requires a reason to reject', async () => {
    const server = backend();
    renderPage(<MakerCheckerPage />);
    await screen.findByText('Why p');
    fireEvent.click(button('Reject'));
    expect(button('Confirm Reject')).toBeDisabled();
    fireEvent.click(button('Cancel'));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    reject('too risky');
    expect(await screen.findByText('Request rejected successfully')).toBeInTheDocument();
    expect(server.sent('POST', `${OPS}/p/reject`)[0].body).toEqual({ comment: 'too risky' });
    await waitFor(() => expect(server.sent('GET', OPS)).toHaveLength(2));
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(screen.queryByText('Request rejected successfully')).not.toBeInTheDocument();
  });

  it('reports refusals and lets them be dismissed', async () => {
    backend({
      'POST /v1/maker-checker/operations/p/approve': refuse('Approval window closed'),
      'POST /v1/maker-checker/operations/p/reject': refuse('Already rejected'),
    });
    renderPage(<MakerCheckerPage />);
    await screen.findByText('Why p');
    approve();
    expect(await screen.findByText('Approval window closed')).toBeInTheDocument();
    fireEvent.click(button('Dismiss'));
    expect(screen.queryByText('Approval window closed')).not.toBeInTheDocument();
    reject('x');
    expect(await screen.findByText('Already rejected')).toBeInTheDocument();
  });

  it('uses its own wording when failures carry no message', async () => {
    const server = backend({
      'POST /v1/maker-checker/operations/p/approve': garbled(),
      'POST /v1/maker-checker/operations/p/reject': garbled(),
    });
    const view = renderPage(<MakerCheckerPage />);
    await screen.findByText('Why p');
    approve();
    expect(await screen.findByText('Failed to approve request')).toBeInTheDocument();
    reject('x');
    expect(await screen.findByText('Failed to reject request')).toBeInTheDocument();
    view.unmount();
    server.routes['GET /v1/maker-checker/operations'] = garbled();
    renderPage(<MakerCheckerPage />);
    expect(await screen.findByText('Failed to load requests')).toBeInTheDocument();
  });

  it('shows the server message when the list is refused', async () => {
    backend({ 'GET /v1/maker-checker/operations': refuse('Approvers only') });
    renderPage(<MakerCheckerPage />);
    expect(await screen.findByText('Approvers only')).toBeInTheDocument();
  });
});
