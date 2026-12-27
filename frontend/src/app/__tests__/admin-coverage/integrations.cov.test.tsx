import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { button, fakeBackend, field, refuse, renderPage } from './fake-backend';
import IntegrationsPage from '@/app/(dashboard)/admin/integrations/page';

const KEYS = '/v1/integrations/api-keys';
const HOOKS = '/v1/integrations/webhooks';
const INTS = '/v1/integrations';
const apiKey = (id: string, extra: Record<string, unknown>) => ({
  id, name: `Key ${id}`, description: null, key_prefix: `fl_${id}`, is_active: true,
  usage_count: 5, rate_limit: 1000, last_used_at: null, ...extra,
});
const webhook = (id: string, extra: Record<string, unknown>) => ({
  id, name: `Hook ${id}`, url: `https://x.test/${id}`, is_active: true, events: ['issue.created'],
  success_count: 4, failure_count: 1, last_triggered_at: null, ...extra,
});
const integration = (id: string, extra: Record<string, unknown>) => ({
  id, name: `Int ${id}`, type: 'slack', connection_status: 'connected', is_active: true,
  description: null, sync_enabled: false, sync_interval: 60, last_sync_at: null, ...extra,
});

function backend(extra: Record<string, unknown> = {}) {
  return fakeBackend({
    [`GET ${KEYS}`]: { data: [apiKey('1', { description: 'CI', last_used_at: '2026-02-01T12:00:00Z' }), apiKey('2', { is_active: false })] },
    [`POST ${KEYS}`]: { key: 'fl_secret_value', data: { key_prefix: 'fl_sec' } },
    [`PATCH ${KEYS}/1`]: {},
    [`PATCH ${KEYS}/2`]: {},
    [`DELETE ${KEYS}/1`]: {},
    [`GET ${HOOKS}/events`]: { data: ['issue.created', 'issue.resolved'] },
    [`GET ${HOOKS}`]: { data: [webhook('1', { last_triggered_at: '2026-02-01T12:00:00Z' }), webhook('2', { is_active: false })] },
    [`POST ${HOOKS}`]: {},
    [`PATCH ${HOOKS}/1`]: {},
    [`PATCH ${HOOKS}/2`]: {},
    [`DELETE ${HOOKS}/1`]: {},
    [`POST ${HOOKS}/1/test`]: {},
    [`GET ${HOOKS}/1/deliveries`]: { data: [
      { id: 'd1', event: 'issue.created', status: 'success', response_status: 200, created_at: '2026-02-01T12:00:00Z' },
      { id: 'd2', event: 'issue.resolved', status: 'failed', error_message: 'connect ECONNREFUSED', created_at: '2026-02-01T12:00:00Z' },
      { id: 'd3', event: 'issue.updated', status: 'pending', created_at: '2026-02-01T12:00:00Z' },
    ] },
    [`GET ${INTS}/types`]: { data: [{ id: 'slack', name: 'Slack' }, { id: 'jira', name: 'Jira' }] },
    [`GET ${INTS}`]: { data: [
      integration('1', { description: 'Alerts', sync_enabled: true, last_sync_at: '2026-02-01T12:00:00Z' }),
      integration('2', { type: 'custom', connection_status: 'failed', is_active: false }),
      integration('3', { connection_status: 'pending' }),
    ] },
    [`POST ${INTS}`]: {},
    [`PATCH ${INTS}/1`]: {},
    [`PATCH ${INTS}/2`]: {},
    [`DELETE ${INTS}/1`]: {},
    [`POST ${INTS}/1/test`]: { data: { success: true } },
    ...extra,
  });
}
const row = (text: string) => within(screen.getByText(text).closest('tr')!);
const card = (text: string) => within(screen.getByText(text).closest('div.border') as HTMLElement);
const create = () => button('Create');
const dialog = (title: string) => screen.getByRole('heading', { name: title }).parentElement!;
const inDialog = (title: string, label: string) =>
  within(dialog(title)).getByText(label, { selector: 'label' }).parentElement!.querySelector('input,select,textarea')!;

describe('Integrations', () => {
  const confirm = vi.fn(() => true);
  const alert = vi.fn();
  beforeEach(() => {
    confirm.mockReturnValue(true);
    vi.stubGlobal('confirm', confirm);
    vi.stubGlobal('alert', alert);
  });
  afterEach(() => {
    alert.mockReset();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('lists API keys, including inactive ones, with their usage', async () => {
    const server = backend();
    renderPage(<IntegrationsPage />);
    expect(screen.getByText('Loading API keys...')).toBeInTheDocument();
    expect(await screen.findByText('Key 1')).toBeInTheDocument();
    expect(server.sent('GET', KEYS)[0].params).toEqual({ includeInactive: true });
    expect(row('Key 1').getByText('CI')).toBeInTheDocument();
    expect(row('Key 2').getByText('Never')).toBeInTheDocument();
    expect(row('Key 2').getByText('Inactive')).toBeInTheDocument();
  });

  it('creates a key, shows it once and copies it', async () => {
    const server = backend({ [`GET ${KEYS}`]: { data: [] } });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    renderPage(<IntegrationsPage />);
    expect(await screen.findByText('No API keys created yet')).toBeInTheDocument();
    fireEvent.click(button(/Create API Key/));
    fireEvent.click(button('Cancel'));
    fireEvent.click(button(/Create API Key/));
    expect(create()).toBeDisabled();
    fireEvent.change(inDialog('Create API Key', 'Name'), { target: { value: 'Prod' } });
    fireEvent.change(inDialog('Create API Key', 'Description'), { target: { value: 'for prod' } });
    fireEvent.change(inDialog('Create API Key', 'Rate Limit (requests/hour)'), { target: { value: '' } });
    fireEvent.change(inDialog('Create API Key', 'Expires At (optional)'), { target: { value: '2027-01-01T00:00' } });
    fireEvent.click(create());
    expect(await screen.findByText('fl_secret_value')).toBeInTheDocument();
    expect(server.sent('POST', KEYS)[0].body).toEqual({
      name: 'Prod', description: 'for prod', rateLimit: 1000, expiresAt: '2027-01-01T00:00',
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(screen.getByText('fl_secret_value').nextElementSibling!);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('fl_secret_value'));
    await act(() => vi.advanceTimersByTimeAsync(2000));
    fireEvent.click(button('Done'));
    expect(screen.queryByText('fl_secret_value')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Create API Key' })).not.toBeInTheDocument();
  });

  it('activates, deactivates and deletes keys after confirmation', async () => {
    const server = backend();
    renderPage(<IntegrationsPage />);
    await screen.findByText('Key 1');
    fireEvent.click(row('Key 1').getByTitle('Deactivate'));
    fireEvent.click(row('Key 2').getByTitle('Activate'));
    await waitFor(() => expect(server.sent('PATCH', `${KEYS}/2`)).toHaveLength(1));
    expect(server.sent('PATCH', `${KEYS}/1`)[0].body).toEqual({ isActive: false });
    expect(server.sent('PATCH', `${KEYS}/2`)[0].body).toEqual({ isActive: true });
    confirm.mockReturnValueOnce(false);
    fireEvent.click(row('Key 1').getByTitle('Delete'));
    expect(server.sent('DELETE', `${KEYS}/1`)).toHaveLength(0);
    fireEvent.click(row('Key 1').getByTitle('Delete'));
    await waitFor(() => expect(server.sent('DELETE', `${KEYS}/1`)).toHaveLength(1));
  });

  it('keeps the key dialog open when creation is refused', async () => {
    const server = backend({ [`POST ${KEYS}`]: refuse('Limit reached') });
    renderPage(<IntegrationsPage />);
    await screen.findByText('Key 1');
    fireEvent.click(button(/Create API Key/));
    fireEvent.change(inDialog('Create API Key', 'Name'), { target: { value: 'Prod' } });
    fireEvent.click(create());
    await waitFor(() => expect(server.sent('POST', KEYS)).toHaveLength(1));
    expect(server.sent('POST', KEYS)[0].body).toEqual({ name: 'Prod', rateLimit: 1000 });
    expect(await screen.findByRole('button', { name: 'Create' })).toBeEnabled();
  });

  it('lists webhooks with their delivery counts and history', async () => {
    backend();
    renderPage(<IntegrationsPage />);
    fireEvent.click(button(/^Webhooks$/));
    expect(await screen.findByText('Hook 1')).toBeInTheDocument();
    expect(screen.getByText(/Last:/)).toBeInTheDocument();
    expect(screen.getAllByText('4 delivered')).toHaveLength(2);
    fireEvent.click(screen.getAllByTitle('View deliveries')[0]);
    expect(await screen.findByText('Response: 200')).toBeInTheDocument();
    expect(screen.getByText('connect ECONNREFUSED')).toBeInTheDocument();
    expect(screen.getByText('pending')).toBeInTheDocument();
    fireEvent.click(button('×'));
    expect(screen.queryByText('Webhook Deliveries')).not.toBeInTheDocument();
  });

  it('says when a webhook has never delivered', async () => {
    backend({ [`GET ${HOOKS}/1/deliveries`]: { data: [] } });
    renderPage(<IntegrationsPage />);
    fireEvent.click(button(/^Webhooks$/));
    fireEvent.click((await screen.findAllByTitle('View deliveries'))[0]);
    expect(screen.getByText('Loading deliveries...')).toBeInTheDocument();
    expect(await screen.findByText('No deliveries yet')).toBeInTheDocument();
  });

  it('creates a webhook for the selected events', async () => {
    const server = backend({ [`GET ${HOOKS}`]: { data: [] } });
    renderPage(<IntegrationsPage />);
    fireEvent.click(button(/^Webhooks$/));
    expect(await screen.findByText('No webhooks configured yet')).toBeInTheDocument();
    fireEvent.click(button(/Create Webhook/));
    fireEvent.click(button('Cancel'));
    fireEvent.click(button(/Create Webhook/));
    const set = (label: string, value: string) =>
      fireEvent.change(inDialog('Create Webhook', label), { target: { value } });
    set('Name', 'Ops');
    set('URL', 'https://ops.test/hook');
    expect(create()).toBeDisabled();
    fireEvent.click(await screen.findByLabelText('issue.created'));
    fireEvent.click(screen.getByLabelText('issue.resolved'));
    fireEvent.click(screen.getByLabelText('issue.created'));
    set('Secret (optional)', 's3cret');
    set('Retry Count', '5');
    set('Timeout (seconds)', '10');
    fireEvent.click(create());
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Create Webhook' })).not.toBeInTheDocument());
    expect(server.sent('POST', HOOKS)[0].body).toEqual({
      name: 'Ops', url: 'https://ops.test/hook', secret: 's3cret', events: ['issue.resolved'],
      retryCount: 5, timeout: 10,
    });
  });

  it('falls back to the default retry and timeout and survives a refusal', async () => {
    const server = backend({ [`POST ${HOOKS}`]: refuse('Private address') });
    renderPage(<IntegrationsPage />);
    fireEvent.click(button(/^Webhooks$/));
    fireEvent.click(await screen.findByRole('button', { name: /Create Webhook/ }));
    const set = (label: string, value: string) =>
      fireEvent.change(inDialog('Create Webhook', label), { target: { value } });
    set('Name', 'Ops');
    set('URL', 'http://10.0.0.1');
    set('Retry Count', '');
    set('Timeout (seconds)', '');
    fireEvent.click(await screen.findByLabelText('issue.created'));
    fireEvent.click(create());
    await waitFor(() => expect(server.sent('POST', HOOKS)).toHaveLength(1));
    expect(server.sent('POST', HOOKS)[0].body).toMatchObject({ retryCount: 3, timeout: 30 });
    expect(screen.getByRole('heading', { name: 'Create Webhook' })).toBeInTheDocument();
  });

  it('tests, toggles and deletes webhooks', async () => {
    const server = backend();
    renderPage(<IntegrationsPage />);
    fireEvent.click(button(/^Webhooks$/));
    await screen.findByText('Hook 1');
    fireEvent.click(screen.getAllByTitle('Send test')[0]);
    await waitFor(() => expect(alert).toHaveBeenCalledWith('Test webhook sent successfully!'));
    server.routes[`POST ${HOOKS}/1/test`] = refuse('timeout');
    fireEvent.click(screen.getAllByTitle('Send test')[0]);
    await waitFor(() => expect(alert).toHaveBeenCalledWith('Failed to send test webhook'));
    fireEvent.click(screen.getByTitle('Deactivate'));
    fireEvent.click(screen.getByTitle('Activate'));
    await waitFor(() => expect(server.sent('PATCH', `${HOOKS}/2`)).toHaveLength(1));
    expect(server.sent('PATCH', `${HOOKS}/1`)[0].body).toEqual({ isActive: false });
    confirm.mockReturnValueOnce(false);
    fireEvent.click(screen.getAllByTitle('Delete')[0]);
    expect(server.sent('DELETE', `${HOOKS}/1`)).toHaveLength(0);
    fireEvent.click(screen.getAllByTitle('Delete')[0]);
    await waitFor(() => expect(server.sent('DELETE', `${HOOKS}/1`)).toHaveLength(1));
  });

  it('lists integrations with their connection state and sync settings', async () => {
    backend();
    renderPage(<IntegrationsPage />);
    fireEvent.click(button(/^Integrations$/));
    expect(screen.getByText('Loading integrations...')).toBeInTheDocument();
    expect(await screen.findByText('Int 1')).toBeInTheDocument();
    expect(card('Int 1').getByText('Every 60min')).toBeInTheDocument();
    expect(card('Int 1').getByText(/Last sync:/)).toBeInTheDocument();
    expect(await screen.findAllByText('Slack')).toHaveLength(2);
    expect(card('Int 2').getByText('custom')).toBeInTheDocument();
    expect(screen.getByText('failed')).toBeInTheDocument();
    expect(screen.getByText('pending')).toBeInTheDocument();
  });

  it('adds an integration with scheduled sync', async () => {
    const server = backend({ [`GET ${INTS}`]: { data: [] } });
    renderPage(<IntegrationsPage />);
    fireEvent.click(button(/^Integrations$/));
    expect(await screen.findByText('No integrations configured yet')).toBeInTheDocument();
    fireEvent.click(button(/Add Integration/));
    fireEvent.click(button('Cancel'));
    fireEvent.click(button(/Add Integration/));
    expect(create()).toBeDisabled();
    await screen.findByRole('option', { name: 'Jira' });
    fireEvent.change(field('Integration Type'), { target: { value: 'jira' } });
    fireEvent.change(inDialog('Add Integration', 'Name'), { target: { value: 'Tracker' } });
    fireEvent.change(inDialog('Add Integration', 'Description'), { target: { value: 'sync' } });
    fireEvent.click(screen.getByLabelText('Enable automatic sync'));
    fireEvent.change(field('Sync Interval (min)'), { target: { value: '' } });
    fireEvent.change(field('Direction'), { target: { value: 'inbound' } });
    fireEvent.click(create());
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Add Integration' })).not.toBeInTheDocument());
    expect(server.sent('POST', INTS)[0].body).toEqual({
      name: 'Tracker', type: 'jira', description: 'sync', syncEnabled: true, syncInterval: 60, syncDirection: 'inbound',
    });
  });

  it('keeps the dialog when an integration is refused', async () => {
    const server = backend({ [`POST ${INTS}`]: refuse('Already connected') });
    renderPage(<IntegrationsPage />);
    fireEvent.click(button(/^Integrations$/));
    fireEvent.click(await screen.findByRole('button', { name: /Add Integration/ }));
    await screen.findByRole('option', { name: 'Jira' });
    fireEvent.change(field('Integration Type'), { target: { value: 'slack' } });
    fireEvent.change(inDialog('Add Integration', 'Name'), { target: { value: 'Again' } });
    fireEvent.click(create());
    await waitFor(() => expect(server.sent('POST', INTS)).toHaveLength(1));
    expect(screen.getByRole('heading', { name: 'Add Integration' })).toBeInTheDocument();
  });

  it('tests, toggles and deletes integrations', async () => {
    const server = backend();
    renderPage(<IntegrationsPage />);
    fireEvent.click(button(/^Integrations$/));
    await screen.findByText('Int 1');
    const testFirst = () => fireEvent.click(screen.getAllByRole('button', { name: 'Test Connection' })[0]);
    testFirst();
    await waitFor(() => expect(alert).toHaveBeenLastCalledWith('Connection successful!'));
    server.routes[`POST ${INTS}/1/test`] = { data: { success: false } };
    testFirst();
    await waitFor(() => expect(alert).toHaveBeenLastCalledWith('Connection failed'));
    server.routes[`POST ${INTS}/1/test`] = refuse('boom');
    testFirst();
    await waitFor(() => expect(alert).toHaveBeenLastCalledWith('Failed to test connection'));
    fireEvent.click(card('Int 1').getByTitle('Deactivate'));
    fireEvent.click(card('Int 2').getByTitle('Activate'));
    await waitFor(() => expect(server.sent('PATCH', `${INTS}/2`)).toHaveLength(1));
    expect(server.sent('PATCH', `${INTS}/2`)[0].body).toEqual({ isActive: true });
    confirm.mockReturnValueOnce(false);
    fireEvent.click(card('Int 1').getByTitle('Delete'));
    expect(server.sent('DELETE', `${INTS}/1`)).toHaveLength(0);
    fireEvent.click(card('Int 1').getByTitle('Delete'));
    await waitFor(() => expect(server.sent('DELETE', `${INTS}/1`)).toHaveLength(1));
  });
});
