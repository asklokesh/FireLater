import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { button, fakeBackend, field, garbled, refuse, renderPage } from './fake-backend';
import AuditLogsPage from '@/app/(dashboard)/admin/audit-logs/page';

const SEARCH = '/v1/audit/search';
const entry = (id: string, action: string, extra: Record<string, unknown> = {}) => ({
  id, action, user_email: null, entity_type: null, entity_name: null, entity_id: null,
  created_at: '2026-01-02T03:04:05Z', ...extra,
});
const logs = [
  entry('1', 'create', { user_email: 'ada@x.test', record_hash: 'b'.repeat(64), changed_fields: ['owner'] }),
  entry('2', 'delete'),
  entry('3', 'update', { new_values: { a: 1 } }),
  entry('4', 'view'),
  entry('5', 'login'),
];
const report = '/v1/audit/reports/audit_trail_iso27001';

function backend(extra: Record<string, unknown> = {}) {
  return fakeBackend({
    'GET /v1/audit/search': { logs, total: 120 },
    'GET /v1/audit/export': new Blob(['x']),
    'GET /v1/audit/alerts': { alerts: [
      { id: 'a1', rule_name: 'Burst', severity: 'low', group_key: '', event_count: 3, status: 'acknowledged', created_at: '2026-01-02T03:04:05Z' },
      { id: 'a2', rule_name: 'Spray', severity: 'high', group_key: 'ip', event_count: 9, status: 'open', created_at: '2026-01-02T03:04:05Z' },
    ] },
    'GET /v1/audit/alert-rules': { rules: [
      { id: 'r1', name: 'Quiet rule', threshold: 5, window_minutes: 1, group_by: 'ip', severity: 'low', enabled: false },
    ] },
    'POST /v1/audit/alerts/a2/acknowledge': {},
    'PATCH /v1/audit/alert-rules/r1': {},
    'GET /v1/audit/retention/stats': {
      settings: { retention_days: 90, archive_after_days: 30 },
      storage: { liveCount: 1, archivedCount: 2, legalHoldCount: 3 },
    },
    'PATCH /v1/audit/settings': {},
    'POST /v1/audit/retention/run': {},
    'GET /v1/audit/reports/audit_trail_soc2': { summary: { events: 4 } },
    [`GET ${report}`]: { summary: { events: 7 } },
    'GET /v1/audit/verify': { valid: false, checkedCount: 3, firstBrokenSequence: 2 },
    ...extra,
  });
}
const tab = (name: string) => fireEvent.click(button(name));
const stubDownload = () => {
  window.URL.createObjectURL = vi.fn(() => 'blob:x');
  window.URL.revokeObjectURL = vi.fn();
  return vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
};
const dates = () => Array.from(document.querySelectorAll<HTMLInputElement>('input[type="date"]'));
const setPeriod = () => {
  fireEvent.change(dates()[0], { target: { value: '2026-01-01' } });
  fireEvent.change(dates()[1], { target: { value: '2026-02-01' } });
};

describe('Audit logs', () => {
  afterEach(() => vi.restoreAllMocks());

  it('sends every chosen filter to the search', async () => {
    const server = backend();
    renderPage(<AuditLogsPage />);
    await screen.findByText('ada@x.test');
    fireEvent.change(field(/From/), { target: { value: '2026-01-01' } });
    fireEvent.change(field(/To/), { target: { value: '2026-01-31' } });
    fireEvent.change(field(/Action/), { target: { value: 'delete' } });
    fireEvent.change(field(/Outcome/), { target: { value: 'denied' } });
    fireEvent.change(field('Severity'), { target: { value: 'critical' } });
    fireEvent.change(field('Source'), { target: { value: 'archive' } });
    await waitFor(() => expect(server.sent('GET', SEARCH).at(-1)!.params).toMatchObject({
      action: 'delete', outcome: 'denied', severity: 'critical', source: 'archive', offset: 0,
      startDate: new Date('2026-01-01').toISOString(), endDate: new Date('2026-01-31T23:59:59').toISOString(),
    }));
  });

  it('pages through results and copies a record hash without expanding the row', async () => {
    const server = backend();
    const writeText = vi.fn();
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    renderPage(<AuditLogsPage />);
    await screen.findByText('ada@x.test');
    expect(screen.getAllByText('System')).toHaveLength(4);
    fireEvent.click(screen.getByTitle('Copy hash'));
    expect(writeText).toHaveBeenCalledWith('b'.repeat(64));
    expect(screen.queryByText('Old value')).not.toBeInTheDocument();
    fireEvent.click(button(/Next/));
    await waitFor(() => expect(server.sent('GET', SEARCH).at(-1)!.params).toMatchObject({ offset: 50 }));
    fireEvent.click(await screen.findByRole('button', { name: /Previous/ }));
    await waitFor(() => expect(server.sent('GET', SEARCH).at(-1)!.params).toMatchObject({ offset: 0 }));
  });

  it('expands and collapses rows with or without field changes', async () => {
    backend();
    renderPage(<AuditLogsPage />);
    const row = (action: string) => screen.getByRole('cell', { name: action }).closest('tr')!;
    await screen.findByText('ada@x.test');
    fireEvent.click(row('create'));
    expect(screen.getByRole('cell', { name: 'owner' })).toBeInTheDocument();
    expect(screen.getAllByRole('cell', { name: 'null' })).toHaveLength(2);
    fireEvent.click(row('create'));
    expect(screen.queryByRole('cell', { name: 'owner' })).not.toBeInTheDocument();
    fireEvent.click(row('update'));
    expect(screen.getByText('No field-level changes recorded')).toBeInTheDocument();
  });

  it('shows an empty trail', async () => {
    backend({ 'GET /v1/audit/search': {} });
    renderPage(<AuditLogsPage />);
    expect(await screen.findByText(/No audit/i)).toBeInTheDocument();
  });

  it('downloads an export and reports a refused one', async () => {
    const click = stubDownload();
    const server = backend();
    renderPage(<AuditLogsPage />);
    await screen.findByText('ada@x.test');
    fireEvent.click(button('Export JSON'));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(server.sent('GET', '/v1/audit/export')[0].params).toEqual({ format: 'json' });
    server.routes['GET /v1/audit/export'] = refuse('Too many rows');
    fireEvent.click(button(/Export CSV/));
    expect(await screen.findByText('Too many rows')).toBeInTheDocument();
    server.routes['GET /v1/audit/export'] = garbled();
    fireEvent.click(button(/Export CSV/));
    expect(await screen.findByText('Failed to export audit trail')).toBeInTheDocument();
  });

  it('enables a disabled alert rule and reports refused alert changes', async () => {
    const server = backend();
    renderPage(<AuditLogsPage />);
    tab('Alerts');
    fireEvent.click(await screen.findByRole('button', { name: 'Enable' }));
    await waitFor(() => expect(server.sent('PATCH', '/v1/audit/alert-rules/r1')).toHaveLength(1));
    expect(server.sent('PATCH', '/v1/audit/alert-rules/r1')[0].body).toEqual({ enabled: true });
    expect(screen.getByText(/9 events for ip/)).toBeInTheDocument();
    server.routes['PATCH /v1/audit/alert-rules/r1'] = refuse('Rule is locked');
    fireEvent.click(await screen.findByRole('button', { name: 'Enable' }));
    expect(await screen.findByText('Rule is locked')).toBeInTheDocument();
    server.routes['POST /v1/audit/alerts/a2/acknowledge'] = refuse('Already handled');
    fireEvent.click(button('Acknowledge'));
    expect(await screen.findByText('Already handled')).toBeInTheDocument();
    server.routes['PATCH /v1/audit/alert-rules/r1'] = garbled();
    fireEvent.click(button('Enable'));
    expect(await screen.findByText('Failed to update alert rule')).toBeInTheDocument();
    server.routes['POST /v1/audit/alerts/a2/acknowledge'] = garbled();
    fireEvent.click(button('Acknowledge'));
    expect(await screen.findByText('Failed to acknowledge alert')).toBeInTheDocument();
  });

  it('says when there are no alerts', async () => {
    backend({ 'GET /v1/audit/alerts': {}, 'GET /v1/audit/alert-rules': {} });
    renderPage(<AuditLogsPage />);
    tab('Alerts');
    expect(await screen.findByText(/No (suspicious|alerts|open)/i)).toBeInTheDocument();
  });

  it('saves an archive window and reports refused retention actions', async () => {
    const server = backend();
    renderPage(<AuditLogsPage />);
    tab('Retention');
    const archive = await screen.findByDisplayValue('30');
    fireEvent.change(archive, { target: { value: '45' } });
    fireEvent.click(button('Save policy'));
    expect(await screen.findByText('Retention policy saved')).toBeInTheDocument();
    expect(server.sent('PATCH', '/v1/audit/settings')[0].body).toEqual({ retention_days: 90, archive_after_days: 45 });
    fireEvent.click(button('Run retention now'));
    expect(await screen.findByText('Archived 0, purged 0 records')).toBeInTheDocument();
    server.routes['PATCH /v1/audit/settings'] = refuse('Below the legal minimum');
    fireEvent.click(button('Save policy'));
    expect(await screen.findByText('Below the legal minimum')).toBeInTheDocument();
    server.routes['POST /v1/audit/retention/run'] = garbled();
    await waitFor(() => expect(button('Run retention now')).toBeEnabled());
    fireEvent.click(button('Run retention now'));
    expect(await screen.findByText('Failed to run retention')).toBeInTheDocument();
    server.routes['PATCH /v1/audit/settings'] = garbled();
    await waitFor(() => expect(button('Save policy')).toBeEnabled());
    fireEvent.click(button('Save policy'));
    expect(await screen.findByText('Failed to save retention policy')).toBeInTheDocument();
  });

  it('generates and downloads a compliance report for a period', async () => {
    const click = stubDownload();
    const server = backend();
    renderPage(<AuditLogsPage />);
    tab('Compliance Reports');
    expect(button(/Download CSV/)).toBeDisabled();
    fireEvent.click(button('Generate'));
    expect(screen.getByText('Choose a start and end date for the report')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'audit_trail_iso27001' } });
    setPeriod();
    fireEvent.click(button('Generate'));
    expect(await screen.findByText(/"events": 7/)).toBeInTheDocument();
    fireEvent.click(button(/Download CSV/));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(server.sent('GET', report).map((c) => c.params!.format)).toEqual(['json', 'csv']);
    server.routes[`GET ${report}`] = refuse('No auditor role');
    await waitFor(() => expect(button('Generate')).toBeEnabled());
    fireEvent.click(button('Generate'));
    expect(await screen.findByText('No auditor role')).toBeInTheDocument();
    server.routes[`GET ${report}`] = garbled();
    fireEvent.click(button(/Download CSV/));
    expect(await screen.findByText('Failed to download report')).toBeInTheDocument();
    await waitFor(() => expect(button('Generate')).toBeEnabled());
    fireEvent.click(button('Generate'));
    expect(await screen.findByText('Failed to generate report')).toBeInTheDocument();
  });

  it('reports a broken chain and a verification that could not run', async () => {
    const server = backend();
    renderPage(<AuditLogsPage />);
    tab('Chain Verification');
    fireEvent.click(button('Verify Integrity'));
    expect(await screen.findByText('Chain Integrity Failed')).toBeInTheDocument();
    expect(screen.getByText('Tampering detected at sequence 2.')).toBeInTheDocument();
    server.routes['GET /v1/audit/verify'] = refuse('Verifier busy');
    await waitFor(() => expect(button('Verify Integrity')).toBeEnabled());
    fireEvent.click(button('Verify Integrity'));
    expect(await screen.findByText('Verifier busy')).toBeInTheDocument();
    server.routes['GET /v1/audit/verify'] = garbled();
    await waitFor(() => expect(button('Verify Integrity')).toBeEnabled());
    fireEvent.click(button('Verify Integrity'));
    expect(await screen.findByText('Failed to verify integrity')).toBeInTheDocument();
  });

  it('reports each tab that fails to load', async () => {
    backend({
      'GET /v1/audit/search': refuse('Trail offline'),
      'GET /v1/audit/alerts': garbled(),
      'GET /v1/audit/retention/stats': garbled(),
    });
    renderPage(<AuditLogsPage />);
    expect(await screen.findByText('Trail offline')).toBeInTheDocument();
    tab('Alerts');
    expect(await screen.findByText('Failed to load alerts')).toBeInTheDocument();
    tab('Retention');
    expect(await screen.findByText('Failed to load retention settings')).toBeInTheDocument();
  });
});
