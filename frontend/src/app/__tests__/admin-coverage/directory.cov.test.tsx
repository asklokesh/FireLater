import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { button, fakeBackend, refuse, renderPage, signIn } from './fake-backend';
import DirectoryPage from '@/app/(dashboard)/admin/directory/page';

const fresh = {
  token_enabled: false, graph_configured: false, tenant_id: null, client_id: null,
  reconciled_at: null, users: 1, groups: 1,
};
const live = {
  token_enabled: true, graph_configured: true, tenant_id: 'tid', client_id: 'cid',
  reconciled_at: '2026-03-01T10:00:00Z', users: 3, groups: 2,
};
const change = (i: number, action = 'create', reason?: string) => ({
  kind: 'user', externalId: `e${i}`, name: `Person ${i}`, action, reason,
});

function backend(settings: unknown, extra: Record<string, unknown> = {}) {
  return fakeBackend({
    'GET /v1/directory': settings,
    'POST /v1/directory/token': { token: 'scim-secret' },
    'DELETE /v1/directory/token': {},
    'PUT /v1/directory/connection': {},
    'DELETE /v1/directory/connection': {},
    'POST /v1/directory/test': {},
    'POST /v1/directory/preview': { id: 'p1', users: 60, groups: 2, changes: Array.from({ length: 51 }, (_, i) => change(i, 'create', i === 0 ? 'new hire' : undefined)) },
    'POST /v1/directory/apply': { applied: 51 },
    ...extra,
  });
}
const loaded = () => screen.findByText('SCIM tenant URL');

describe('Directory provisioning', () => {
  beforeEach(() => signIn());
  afterEach(() => vi.restoreAllMocks());

  it('refuses people without workspace administration and asks the server nothing', () => {
    signIn(['agent']);
    const server = backend(live);
    renderPage(<DirectoryPage />);
    expect(screen.getByText('Workspace administrator access is required.')).toBeInTheDocument();
    expect(server.calls).toHaveLength(0);
  });

  it('shows why the settings could not be loaded', async () => {
    backend(refuse('Directory is switched off'));
    renderPage(<DirectoryPage />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading directory settings');
    expect(await screen.findByRole('alert')).toHaveTextContent('Directory is switched off');
  });

  it('shows the tenant SCIM address and an unconfigured workspace', async () => {
    backend(fresh);
    renderPage(<DirectoryPage />);
    await loaded();
    expect(screen.getByDisplayValue(/\/scim\/v2\/acme$/)).toBeInTheDocument();
    expect(screen.getByText(/Provisioning token inactive/)).toHaveTextContent('1 user · 1 group');
    expect(button('Preview changes')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Revoke token' })).not.toBeInTheDocument();
  });

  it('generates a token, copies it and hides it again', async () => {
    const server = backend(fresh);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    renderPage(<DirectoryPage />);
    await loaded();
    fireEvent.click(button('Generate token'));
    expect(await screen.findByDisplayValue('scim-secret')).toBeInTheDocument();
    expect(server.sent('POST', '/v1/directory/token')).toHaveLength(1);
    fireEvent.focus(screen.getByDisplayValue('scim-secret'));
    fireEvent.focus(screen.getByDisplayValue(/scim\/v2/));
    fireEvent.click(button('Copy token'));
    expect(await screen.findByText('Token copied.')).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith('scim-secret');
    writeText.mockRejectedValue(new Error('denied'));
    fireEvent.click(button('Copy token'));
    expect(await screen.findByText(/copy it manually/)).toBeInTheDocument();
    fireEvent.click(button('Dismiss token'));
    expect(screen.queryByDisplayValue('scim-secret')).not.toBeInTheDocument();
  });

  it('asks for confirmation before rotating, revoking or disconnecting', async () => {
    const server = backend(live);
    renderPage(<DirectoryPage />);
    await loaded();
    expect(screen.getByText(/Provisioning token enabled/)).toHaveTextContent('3 users · 2 groups');
    fireEvent.click(button('Rotate token'));
    expect(server.sent('POST', '/v1/directory/token')).toHaveLength(0);
    fireEvent.click(button('Confirm token rotation'));
    await screen.findByDisplayValue('scim-secret');
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke token' }));
    expect(server.sent('DELETE', '/v1/directory/token')).toHaveLength(0);
    await waitFor(() => expect(button('Confirm revocation')).toBeEnabled());
    fireEvent.click(button('Confirm revocation'));
    expect(await screen.findByText('Provisioning token revoked.')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('scim-secret')).not.toBeInTheDocument();
    await waitFor(() => expect(button('Disconnect Graph')).toBeEnabled());
    fireEvent.click(button('Disconnect Graph'));
    expect(server.sent('DELETE', '/v1/directory/connection')).toHaveLength(0);
    fireEvent.click(button('Confirm disconnect'));
    expect(await screen.findByText('Microsoft Graph disconnected.')).toBeInTheDocument();
  });

  it('saves the Graph connection, omitting an unchanged secret, and tests it', async () => {
    const server = backend(live);
    renderPage(<DirectoryPage />);
    await loaded();
    fireEvent.submit(button('Save connection').closest('form')!);
    expect(await screen.findByText('Microsoft Graph settings saved.')).toBeInTheDocument();
    expect(server.sent('PUT', '/v1/directory/connection')[0].body).toEqual({ tenantId: 'tid', clientId: 'cid' });
    await waitFor(() => expect(button('Test connection')).toBeEnabled());
    fireEvent.click(button('Test connection'));
    expect(await screen.findByText('Microsoft Graph can read users and groups.')).toBeInTheDocument();
  });

  it('pages through a preview and applies it', async () => {
    const server = backend(live);
    renderPage(<DirectoryPage />);
    await loaded();
    expect(screen.getByText(/Last applied/)).toBeInTheDocument();
    fireEvent.click(button('Preview changes'));
    expect(await screen.findByText('51 changes across 60 directory users and 2 groups')).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'create · new hire' })).toBeInTheDocument();
    expect(button('Previous')).toBeDisabled();
    fireEvent.click(button('Next'));
    expect(screen.getByText('Page 2 of 2')).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Person 50' })).toBeInTheDocument();
    expect(button('Next')).toBeDisabled();
    fireEvent.click(button('Previous'));
    await waitFor(() => expect(button('Apply reviewed changes')).toBeEnabled());
    fireEvent.click(button('Apply reviewed changes'));
    expect(await screen.findByText('51 directory changes applied.')).toBeInTheDocument();
    expect(server.sent('POST', '/v1/directory/apply')[0].body).toEqual({ previewId: 'p1' });
  });

  it('will not apply a preview that has a conflict', async () => {
    backend(live, { 'POST /v1/directory/preview': { id: 'p2', users: 1, groups: 0, changes: [change(1, 'conflict', 'name taken')] } });
    renderPage(<DirectoryPage />);
    await loaded();
    fireEvent.click(button('Preview changes'));
    expect(await screen.findByRole('cell', { name: 'conflict · name taken' })).toBeInTheDocument();
    expect(button('Apply reviewed changes')).toBeDisabled();
  });

  it('shows no table for an empty preview and reports refused actions', async () => {
    const server = backend(live, { 'POST /v1/directory/preview': { id: 'p3', users: 1, groups: 0, changes: [] } });
    renderPage(<DirectoryPage />);
    await loaded();
    fireEvent.click(button('Preview changes'));
    expect(await screen.findByText(/^0 changes/)).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    server.routes['POST /v1/directory/test'] = refuse('Consent was withdrawn');
    await waitFor(() => expect(button('Test connection')).toBeEnabled());
    fireEvent.click(button('Test connection'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Consent was withdrawn');
  });
});
