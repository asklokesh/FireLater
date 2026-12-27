import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { button, fakeBackend, field, garbled, refuse, renderPage } from './fake-backend';
import ComplianceReportsPage from '@/app/(dashboard)/admin/compliance-reports/page';

// These fixtures and request assertions follow what the page does today. The API disagrees: it wants
// datetimes for from/to, answers { report }, { schedules } and { runs }, and updates with PUT { isActive }.
// Fixing the page means updating them.
const report = {
  reportType: 'change_success_rate',
  generatedAt: '2026-03-02T10:00:00Z',
  params: { from: '2026-02-01', to: '2026-03-01' },
  summary: { totalChanges: 12, successRate: '92%' },
  data: [{ change: 'CHG-1', outcome: 'successful' }],
};
const schedules = [
  { id: 's1', report_type: 'unauthorized_changes', name: 'Weekly unauthorised', cadence: 'weekly', recipients: ['a@x.test', 'b@x.test'], is_active: true, last_run_at: '2026-03-01T08:00:00Z' },
  { id: 's2', report_type: 'sla_breach_evidence', name: 'Quarterly SLA', cadence: 'quarterly', recipients: ['c@x.test'], is_active: false, last_run_at: null },
];
const runs = [
  { id: 'r1', report_type: 'change_success_rate', status: 'success', generated_at: '2026-03-01T08:00:00Z', duration_ms: 420 },
  { id: 'r2', report_type: 'emergency_change_usage', status: 'failed', generated_at: '2026-03-01T09:00:00Z' },
  { id: 'r3', report_type: 'sod_violation_attempts', status: 'pending', generated_at: '2026-03-01T10:00:00Z' },
];
const SCHEDULES = '/v1/compliance-reports/schedules';

function backend(extra: Record<string, unknown> = {}) {
  return fakeBackend({
    'POST /v1/compliance-reports/generate': report,
    'GET /v1/compliance-reports/export/change_success_rate': new Blob(['a,b']),
    'GET /v1/compliance-reports/schedules': { data: schedules },
    'GET /v1/compliance-reports/runs': { data: runs },
    'POST /v1/compliance-reports/schedules': {},
    'PATCH /v1/compliance-reports/schedules/s1': {},
    'PATCH /v1/compliance-reports/schedules/s2': {},
    ...extra,
  });
}
const tab = (name: string) => fireEvent.click(button(name));
const generate = () => fireEvent.submit(field('Report Type').closest('form')!);

describe('Compliance reports', () => {
  afterEach(() => vi.restoreAllMocks());

  it('generates a report for the chosen type and period and shows its summary and rows', async () => {
    const server = backend();
    renderPage(<ComplianceReportsPage />);
    fireEvent.change(field('Report Type'), { target: { value: 'unauthorized_changes' } });
    fireEvent.change(field('From Date'), { target: { value: '2026-02-01' } });
    fireEvent.change(field('To Date'), { target: { value: '2026-03-01' } });
    generate();
    expect(await screen.findByText('Report Generated')).toBeInTheDocument();
    expect(server.sent('POST', '/v1/compliance-reports/generate')[0].body).toEqual({
      reportType: 'unauthorized_changes', from: '2026-02-01', to: '2026-03-01',
    });
    expect(screen.getByText('successRate:').nextElementSibling).toHaveTextContent('92%');
    expect(screen.getByRole('cell', { name: 'CHG-1' })).toBeInTheDocument();
  });

  it('omits the table when the report has no rows', async () => {
    backend({ 'POST /v1/compliance-reports/generate': { ...report, data: [] } });
    renderPage(<ComplianceReportsPage />);
    generate();
    await screen.findByText('Report Generated');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('downloads the generated report as CSV for the same period', async () => {
    const server = backend();
    window.URL.createObjectURL = vi.fn(() => 'blob:report');
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    renderPage(<ComplianceReportsPage />);
    generate();
    fireEvent.click(await screen.findByRole('button', { name: /Export CSV/ }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(server.sent('GET', '/v1/compliance-reports/export/change_success_rate')[0].params).toEqual({
      from: '2026-02-01', to: '2026-03-01', format: 'csv',
    });
  });

  it('lists schedules with cadence, recipients and last run', async () => {
    backend();
    renderPage(<ComplianceReportsPage />);
    tab('Schedules');
    expect(await screen.findByText('Weekly unauthorised')).toBeInTheDocument();
    expect(screen.getByText('a@x.test, b@x.test')).toBeInTheDocument();
    expect(screen.getByText('Quarterly')).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /Quarterly SLA/ })).toHaveTextContent('-');
  });

  it('pauses and resumes schedules, then reloads them', async () => {
    const server = backend();
    renderPage(<ComplianceReportsPage />);
    tab('Schedules');
    fireEvent.click(await screen.findByRole('button', { name: 'Active' }));
    await waitFor(() => expect(server.sent('GET', SCHEDULES)).toHaveLength(2));
    expect(server.sent('PATCH', `${SCHEDULES}/s1`)[0].body).toEqual({ is_active: false });
    fireEvent.click(await screen.findByRole('button', { name: 'Inactive' }));
    await waitFor(() => expect(server.sent('PATCH', `${SCHEDULES}/s2`)).toHaveLength(1));
    expect(server.sent('PATCH', `${SCHEDULES}/s2`)[0].body).toEqual({ is_active: true });
  });

  it('creates a schedule with trimmed recipients', async () => {
    const server = backend({ 'GET /v1/compliance-reports/schedules': { data: [] } });
    renderPage(<ComplianceReportsPage />);
    tab('Schedules');
    expect(await screen.findByText('No schedules created yet')).toBeInTheDocument();
    fireEvent.click(button(/Add Schedule/));
    fireEvent.click(button('Cancel'));
    expect(screen.queryByText('Create Schedule')).not.toBeInTheDocument();
    fireEvent.click(button(/Add Schedule/));
    fireEvent.change(field('Name'), { target: { value: 'Monthly access' } });
    fireEvent.change(field('Report Type'), { target: { value: 'access_recertification_status' } });
    fireEvent.change(field('Cadence'), { target: { value: 'monthly' } });
    fireEvent.change(field(/Recipients/), { target: { value: ' a@x.test , b@x.test' } });
    fireEvent.submit(field('Name').closest('form')!);
    await waitFor(() => expect(screen.queryByText('Create Schedule')).not.toBeInTheDocument());
    expect(server.sent('POST', SCHEDULES)[0].body).toEqual({
      reportType: 'access_recertification_status', name: 'Monthly access', cadence: 'monthly',
      recipients: ['a@x.test', 'b@x.test'],
    });
  });

  it('shows run history with durations and outcomes', async () => {
    backend();
    renderPage(<ComplianceReportsPage />);
    tab('Run History');
    expect(await screen.findByText('420ms')).toBeInTheDocument();
    for (const status of ['Success', 'Failed', 'Pending']) expect(screen.getByText(status)).toBeInTheDocument();
    tab('Generate Report');
    expect(screen.getByText('From Date')).toBeInTheDocument();
  });

  it('shows empty history and schedules when the server returns none', async () => {
    backend({ 'GET /v1/compliance-reports/runs': {}, 'GET /v1/compliance-reports/schedules': {} });
    renderPage(<ComplianceReportsPage />);
    tab('Run History');
    expect(await screen.findByText('No report runs yet')).toBeInTheDocument();
    tab('Schedules');
    expect(await screen.findByText('No schedules created yet')).toBeInTheDocument();
  });

  it('reports refusals from generate, create, toggle and export', async () => {
    backend({
      'POST /v1/compliance-reports/schedules': refuse('Too many recipients'),
      'PATCH /v1/compliance-reports/schedules/s1': refuse('Schedule locked'),
      'GET /v1/compliance-reports/export/change_success_rate': refuse('Export not allowed'),
    });
    renderPage(<ComplianceReportsPage />);
    generate();
    fireEvent.click(await screen.findByRole('button', { name: /Export CSV/ }));
    expect(await screen.findByText('Export not allowed')).toBeInTheDocument();
    fireEvent.click(button('Dismiss'));
    expect(screen.queryByText('Export not allowed')).not.toBeInTheDocument();
    tab('Schedules');
    fireEvent.click(await screen.findByRole('button', { name: 'Active' }));
    expect(await screen.findByText('Schedule locked')).toBeInTheDocument();
    fireEvent.click(button(/Add Schedule/));
    fireEvent.submit(field('Name').closest('form')!);
    expect(await screen.findByText('Too many recipients')).toBeInTheDocument();
  });

  it('reports failed loads and a failed generation', async () => {
    backend({
      'POST /v1/compliance-reports/generate': refuse('Range too wide'),
      'GET /v1/compliance-reports/schedules': refuse('Schedules unavailable'),
      'GET /v1/compliance-reports/runs': refuse('History unavailable'),
    });
    renderPage(<ComplianceReportsPage />);
    generate();
    expect(await screen.findByText('Range too wide')).toBeInTheDocument();
    tab('Schedules');
    expect(await screen.findByText('Schedules unavailable')).toBeInTheDocument();
    tab('Run History');
    expect(await screen.findByText('History unavailable')).toBeInTheDocument();
  });

  it('uses its own wording when failures carry no message', async () => {
    const server = backend({
      'POST /v1/compliance-reports/generate': garbled(),
      'POST /v1/compliance-reports/schedules': garbled(),
      'PATCH /v1/compliance-reports/schedules/s1': garbled(),
    });
    renderPage(<ComplianceReportsPage />);
    generate();
    expect(await screen.findByText('Failed to generate report')).toBeInTheDocument();
    tab('Schedules');
    fireEvent.click(await screen.findByRole('button', { name: 'Active' }));
    expect(await screen.findByText('Failed to update schedule')).toBeInTheDocument();
    fireEvent.click(button(/Add Schedule/));
    fireEvent.submit(field('Name').closest('form')!);
    expect(await screen.findByText('Failed to create schedule')).toBeInTheDocument();

    server.routes['POST /v1/compliance-reports/generate'] = report;
    server.routes['GET /v1/compliance-reports/export/change_success_rate'] = garbled();
    server.routes['GET /v1/compliance-reports/schedules'] = garbled();
    server.routes['GET /v1/compliance-reports/runs'] = garbled();
    fireEvent.click(button('Cancel'));
    tab('Generate Report');
    generate();
    fireEvent.click(await screen.findByRole('button', { name: /Export CSV/ }));
    expect(await screen.findByText('Failed to export CSV')).toBeInTheDocument();
    tab('Schedules');
    expect(await screen.findByText('Failed to load schedules')).toBeInTheDocument();
    tab('Run History');
    expect(await screen.findByText('Failed to load run history')).toBeInTheDocument();
  });
});
