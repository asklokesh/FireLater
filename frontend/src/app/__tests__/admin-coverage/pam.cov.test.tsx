import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { button, fakeBackend, field, garbled, refuse, renderPage, signIn } from './fake-backend';
import PAMPage from '@/app/(dashboard)/admin/pam/page';

const grant = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id, requester_id: `uid-${id}`, requester_email: `${id}@x.test`, privilege_type: 'db_admin',
  reason: `Reason ${id}`, requested_duration_hours: 2, status, expires_at: null,
  created_at: '2026-03-01T12:00:00Z', ...extra,
});
const grants = [
  grant('p', 'pending', { requester_email: null }),
  grant('a', 'active', { expires_at: '2026-03-02T12:00:00Z' }),
  grant('r', 'revoked'),
];
const configs = [
  { id: 'c1', privilege_type: 'db_admin', max_duration_hours: 4, requires_approver: true, auto_approve: false, allowed_roles: ['admin', 'dba'] },
  { id: 'c2', privilege_type: 'read_only', max_duration_hours: 8, requires_approver: false, auto_approve: true, allowed_roles: [] },
];

function backend(extra: Record<string, unknown> = {}) {
  return fakeBackend({
    'GET /v1/pam/grants': grants,
    'GET /v1/pam/config': configs,
    'POST /v1/pam/grants/p/approve': {},
    'POST /v1/pam/grants/p/revoke': {},
    'POST /v1/pam/grants/a/revoke': {},
    'PUT /v1/pam/config/db_admin': {},
    ...extra,
  });
}
const tab = (name: string) => fireEvent.click(button(new RegExp(`^${name}`)));
const rejectButton = () => button(/Reject/);

describe('Privileged access', () => {
  beforeEach(() => signIn());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('opens on pending grants and counts each status', async () => {
    backend();
    renderPage(<PAMPage />);
    expect(await screen.findByText('uid-p')).toBeInTheDocument();
    expect(screen.queryByText('a@x.test')).not.toBeInTheDocument();
    expect(button(/^All Grants/)).toHaveTextContent('3');
    expect(screen.getByText('Total Grants').nextElementSibling).toHaveTextContent('3');
    expect(screen.queryByText('Expires')).not.toBeInTheDocument();
  });

  it('shows active and all grants with their expiry, and an empty tab', async () => {
    backend();
    renderPage(<PAMPage />);
    await screen.findByText('uid-p');
    tab('Active');
    expect(await screen.findByText('a@x.test')).toBeInTheDocument();
    expect(screen.getByText('Expires')).toBeInTheDocument();
    tab('All Grants');
    expect(await screen.findByText('r@x.test')).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /r@x.test/ })).toHaveTextContent('-');
    expect(screen.queryByRole('button', { name: /Approve/ })).not.toBeInTheDocument();
  });

  it('says so when a tab has no grants and no privilege types exist', async () => {
    backend({ 'GET /v1/pam/grants': [], 'GET /v1/pam/config': [] });
    renderPage(<PAMPage />);
    expect(await screen.findByText('No grants found')).toBeInTheDocument();
    tab('Configurations');
    expect(await screen.findByText('No configurations')).toBeInTheDocument();
  });

  it('approves a pending grant as the signed-in user', async () => {
    const server = backend();
    renderPage(<PAMPage />);
    fireEvent.click(await screen.findByRole('button', { name: /Approve/ }));
    await waitFor(() => expect(server.sent('GET', '/v1/pam/grants')).toHaveLength(2));
    expect(server.sent('POST', '/v1/pam/grants/p/approve')[0].body).toEqual({
      approverId: 'user-1', approverEmail: 'ada@example.com',
    });
  });

  it('asks for a reason before rejecting or revoking', async () => {
    const server = backend();
    const prompt = vi.fn<() => string | null>(() => null);
    vi.stubGlobal('prompt', prompt);
    renderPage(<PAMPage />);
    await screen.findByText('uid-p');
    fireEvent.click(rejectButton());
    expect(server.sent('POST', '/v1/pam/grants/p/revoke')).toHaveLength(0);
    prompt.mockReturnValue('not needed');
    fireEvent.click(rejectButton());
    await waitFor(() => expect(server.sent('POST', '/v1/pam/grants/p/revoke')).toHaveLength(1));
    expect(server.sent('POST', '/v1/pam/grants/p/revoke')[0].body).toEqual({ revokedBy: 'user-1', reason: 'not needed' });
    tab('Active');
    await screen.findByText('a@x.test');
    fireEvent.click(button('Revoke'));
    await waitFor(() => expect(server.sent('POST', '/v1/pam/grants/a/revoke')).toHaveLength(1));
  });

  it('edits a privilege type limit and approval rules', async () => {
    const server = backend();
    renderPage(<PAMPage />);
    await screen.findByText('uid-p');
    tab('Configurations');
    expect(await screen.findByText('admin, dba')).toBeInTheDocument();
    const edit = () => fireEvent.click(screen.getAllByRole('button', { name: /Edit/ })[0]);
    edit();
    fireEvent.click(button('Cancel'));
    expect(screen.queryByText('Edit db_admin Configuration')).not.toBeInTheDocument();
    edit();
    fireEvent.click(screen.getByText('Edit db_admin Configuration').nextElementSibling!);
    expect(screen.queryByText('Edit db_admin Configuration')).not.toBeInTheDocument();
    edit();
    fireEvent.change(field('Max Duration (hours)'), { target: { value: '6' } });
    fireEvent.click(screen.getByLabelText('Requires Approval'));
    fireEvent.click(screen.getByLabelText('Auto Approve'));
    fireEvent.submit(field('Max Duration (hours)').closest('form')!);
    await waitFor(() => expect(screen.queryByText('Edit db_admin Configuration')).not.toBeInTheDocument());
    expect(server.sent('PUT', '/v1/pam/config/db_admin')[0].body).toEqual({
      maxDurationHours: 6, requiresApprover: false, autoApprove: true,
    });
  });

  it('reports refusals and lets them be dismissed', async () => {
    backend({
      'POST /v1/pam/grants/p/approve': refuse('You cannot approve your own request'),
      'POST /v1/pam/grants/p/revoke': refuse('Already decided'),
      'PUT /v1/pam/config/db_admin': refuse('Limit too long'),
    });
    vi.stubGlobal('prompt', () => 'x');
    renderPage(<PAMPage />);
    fireEvent.click(await screen.findByRole('button', { name: /Approve/ }));
    expect(await screen.findByText('You cannot approve your own request')).toBeInTheDocument();
    fireEvent.click(button('Dismiss'));
    expect(screen.queryByText('You cannot approve your own request')).not.toBeInTheDocument();
    fireEvent.click(rejectButton());
    expect(await screen.findByText('Already decided')).toBeInTheDocument();
    tab('Configurations');
    fireEvent.click((await screen.findAllByRole('button', { name: /Edit/ }))[0]);
    fireEvent.submit(field('Max Duration (hours)').closest('form')!);
    expect(await screen.findByText('Limit too long')).toBeInTheDocument();
  });

  it('uses its own wording when failures carry no message', async () => {
    const server = backend({
      'POST /v1/pam/grants/p/approve': garbled(),
      'POST /v1/pam/grants/p/revoke': garbled(),
      'PUT /v1/pam/config/db_admin': garbled(),
    });
    vi.stubGlobal('prompt', () => 'x');
    const view = renderPage(<PAMPage />);
    fireEvent.click(await screen.findByRole('button', { name: /Approve/ }));
    expect(await screen.findByText('Failed to approve grant')).toBeInTheDocument();
    fireEvent.click(rejectButton());
    expect(await screen.findByText('Failed to revoke grant')).toBeInTheDocument();
    tab('Configurations');
    fireEvent.click((await screen.findAllByRole('button', { name: /Edit/ }))[0]);
    fireEvent.submit(field('Max Duration (hours)').closest('form')!);
    expect(await screen.findByText('Failed to update config')).toBeInTheDocument();
    view.unmount();
    server.routes['GET /v1/pam/grants'] = garbled();
    renderPage(<PAMPage />);
    expect(await screen.findByText('Failed to load data')).toBeInTheDocument();
  });
});
