import { fail, fakeApi, never, renderPage, signIn } from '@/test/page-api';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import ScheduleReportPage from '@/app/(dashboard)/reports/[id]/schedule/[[...scheduleId]]/page';
import NewCloudAccountPage from '@/app/(dashboard)/cloud/accounts/new/page';
import CloudAccountPage from '@/app/(dashboard)/cloud/accounts/[id]/page';
import CabInvitationPage from '@/app/(dashboard)/my-work/cab/[id]/page';
import SignInCompletePage from '@/app/(auth)/login/sso/complete/page';

const nav = vi.hoisted(() => ({
  router: { push: vi.fn(), replace: vi.fn(), back: vi.fn() },
  params: {} as Record<string, unknown>,
  search: new URLSearchParams(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  useParams: () => nav.params,
  usePathname: () => '/',
  useSearchParams: () => nav.search,
}));

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const type = (element: Element, value: string) => fireEvent.change(element, { target: { value } });
const submit = (element: Element) => fireEvent.submit(element.closest('form')!);

beforeEach(() => {
  signIn();
  nav.router.push.mockClear();
  nav.router.replace.mockClear();
  nav.search = new URLSearchParams();
});

describe('report schedule', () => {
  const template = { 'GET /v1/reports/templates/t1': { template: { id: 't1', name: 'Open issues' }, name: 'Open issues' } };

  it('shows loading and unavailable states', async () => {
    nav.params = { id: 't1' };
    fakeApi({ 'GET /v1/reports/templates/t1': never });
    const loading = renderPage(<ScheduleReportPage />);
    expect(screen.getByText('Loading report…')).toBeInTheDocument();
    loading.unmount();
    fakeApi({ 'GET /v1/reports/templates/t1': fail(404) });
    const missing = renderPage(<ScheduleReportPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Report or schedule unavailable.');
    missing.unmount();
    nav.params = { id: 't1', scheduleId: ['s1'] };
    fakeApi({ ...template, 'GET /v1/reports/schedules/s1': { schedule: { template_id: 'other' } } });
    renderPage(<ScheduleReportPage />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('creates an emailed, custom-cron schedule', async () => {
    nav.params = { id: 't1' };
    const api = fakeApi(template);
    renderPage(<ScheduleReportPage />);
    await screen.findByRole('heading', { name: /Schedule a report/ });
    type(screen.getByLabelText('Schedule name'), ' Morning ');
    type(screen.getByLabelText('Frequency'), 'custom');
    type(screen.getByLabelText('Cron expression'), '0 9 * * 1');
    type(screen.getByLabelText('Time zone'), 'Europe/Paris');
    type(screen.getByLabelText('Delivery method'), 'email');
    type(screen.getByLabelText('Email recipients'), 'a@x.test, b@x.test');
    type(screen.getByLabelText('Format'), 'pdf');
    submit(screen.getByLabelText('Schedule name'));
    await waitFor(() => expect(nav.router.push).toHaveBeenCalledWith('/reports?tab=scheduled'));
    expect(api.last('POST', '/v1/reports/schedules')?.body).toMatchObject({
      name: 'Morning',
      templateId: 't1',
      cronExpression: '0 9 * * 1',
      recipients: ['a@x.test', 'b@x.test'],
      outputFormat: 'pdf',
    });
  });

  it.each([
    ['slack', 'Slack channel', '#ops', { slackChannel: '#ops' }],
    ['webhook', 'Webhook URL', 'https://hooks.example.test/x', { webhookUrl: 'https://hooks.example.test/x' }],
  ])('sends a %s destination', async (method, label, value, expected) => {
    nav.params = { id: 't1' };
    const api = fakeApi(template);
    renderPage(<ScheduleReportPage />);
    await screen.findByLabelText('Schedule name');
    type(screen.getByLabelText('Schedule name'), 'N');
    type(screen.getByLabelText('Delivery method'), method);
    type(screen.getByLabelText(label), value);
    submit(screen.getByLabelText('Schedule name'));
    await waitFor(() => expect(api.last('POST', '/v1/reports/schedules')?.body).toMatchObject(expected));
  });

  it('edits an existing schedule and shows a failed save', async () => {
    nav.params = { id: 't1', scheduleId: ['s1'] };
    const api = fakeApi({
      ...template,
      'GET /v1/reports/schedules/s1': { schedule: {
        template_id: 't1', name: 'Weekly', schedule_type: 'weekly', timezone: 'UTC', delivery_method: 'email',
        output_format: 'csv', recipients: ['a@x.test', 'b@x.test'],
      } },
      'PUT /v1/reports/schedules/s1': fail(500, 'x'),
    });
    renderPage(<ScheduleReportPage />);
    await screen.findByRole('heading', { name: /Edit report schedule/ });
    expect((screen.getByLabelText('Email recipients') as HTMLInputElement).value.replace(/\s/g, '')).toBe('a@x.test,b@x.test');
    submit(screen.getByLabelText('Schedule name'));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(api.sent('PUT', '/v1/reports/schedules/s1')).toHaveLength(1);
  });
});

describe('new cloud account', () => {
  it('registers an account without credentials', async () => {
    const api = fakeApi({ 'POST /v1/cloud/accounts': { account: { id: 'ca1' } } });
    renderPage(<NewCloudAccountPage />);
    type(screen.getByLabelText('Display name'), ' Prod ');
    type(screen.getByLabelText('AWS account ID'), '1234');
    submit(screen.getByLabelText('Display name'));
    await waitFor(() => expect(nav.router.push).toHaveBeenCalledWith('/cloud/accounts/ca1'));
    expect(api.last('POST', '/v1/cloud/accounts')?.body).toMatchObject({
      name: 'Prod', provider: 'aws', accountId: '1234', credentialType: 'access_key', syncEnabled: false,
    });
  });

  it.each([
    ['aws', 'AWS account ID', { 'Access key ID': 'AK', 'Secret access key': 'sk' }, { accessKeyId: 'AK', region: 'us-east-1' }],
    ['azure', 'Subscription ID', { 'Directory (tenant) ID': 't', 'Application (client) ID': 'c', 'Client secret': 's' }, { subscriptionId: 'acc', tenantId: 't' }],
    ['gcp', 'Project ID', { 'Service account email': 'a@b.test', 'Service account private key': 'KEY' }, { projectId: 'acc', clientEmail: 'a@b.test' }],
  ])('sends %s credentials and shows a refusal', async (provider, idLabel, fields, expected) => {
    const api = fakeApi({ 'POST /v1/cloud/accounts': fail(400, 'bad') });
    renderPage(<NewCloudAccountPage />);
    type(screen.getByLabelText('Cloud provider'), provider);
    type(screen.getByLabelText('Display name'), 'P');
    type(screen.getByLabelText(idLabel), 'acc');
    fireEvent.click(screen.getByLabelText('Add connection credentials'));
    for (const [label, value] of Object.entries(fields)) type(screen.getByLabelText(label), value as string);
    fireEvent.click(screen.getByLabelText('Enable scheduled sync'));
    submit(screen.getByLabelText('Display name'));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    const body = api.last('POST', '/v1/cloud/accounts')?.body;
    expect(body.credentials).toMatchObject(expected);
    expect(body.syncEnabled).toBe(true);
  });
});

describe('cloud account', () => {
  const account = (over: Record<string, unknown> = {}) => ({ account: {
    id: 'ca1', name: 'Prod', account_id: '1234', provider: 'aws', status: 'active',
    has_credentials: true, sync_enabled: false, sync_interval: 3600, last_sync_at: '2026-01-01T00:00:00Z', ...over,
  } });
  beforeEach(() => { nav.params = { id: 'ca1' }; });

  it('shows loading and unavailable states', async () => {
    fakeApi({ 'GET /v1/cloud/accounts/ca1': never });
    const loading = renderPage(<CloudAccountPage />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading cloud account');
    loading.unmount();
    fakeApi({ 'GET /v1/cloud/accounts/ca1': fail(404) });
    const missing = renderPage(<CloudAccountPage />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    missing.unmount();
    fakeApi({ 'GET /v1/cloud/accounts/ca1': {} });
    renderPage(<CloudAccountPage />);
    expect(await screen.findByText('Cloud account unavailable.')).toBeInTheDocument();
  });

  it('tests the connection, replaces credentials and saves sync settings', async () => {
    const api = fakeApi({
      'GET /v1/cloud/accounts/ca1': account(),
      'POST /v1/cloud/accounts/ca1/test': { success: true, message: 'Connected' },
    });
    renderPage(<CloudAccountPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test connection' }));
    expect(await screen.findByText('Connected')).toBeInTheDocument();
    click('Replace credentials');
    type(screen.getByLabelText('Access key ID'), 'AK');
    type(screen.getByLabelText('Secret access key'), 'SK');
    submit(screen.getByLabelText('Access key ID'));
    expect(await screen.findByText('Credentials saved.')).toBeInTheDocument();
    expect(api.last('PUT', '/v1/cloud/accounts/ca1')?.body.credentials.accessKeyId).toBe('AK');
    fireEvent.click(screen.getByLabelText('Enable scheduled sync'));
    type(screen.getByLabelText('Sync interval (minutes)'), '30');
    submit(screen.getByLabelText('Sync interval (minutes)'));
    expect(await screen.findByText('Sync settings saved.')).toBeInTheDocument();
    expect(api.last('PUT', '/v1/cloud/accounts/ca1')?.body).toEqual({ syncEnabled: true, syncInterval: 1800 });
  });

  it('reports failures and can cancel adding credentials', async () => {
    fakeApi({
      'GET /v1/cloud/accounts/ca1': account({ provider: 'other', last_sync_at: undefined, has_credentials: false }),
      'PUT /v1/cloud/accounts/ca1': fail(400, 'no'),
    });
    renderPage(<CloudAccountPage />);
    expect(await screen.findByRole('button', { name: 'Test connection' })).toBeDisabled();
    click('Add credentials');
    click('Cancel');
    submit(screen.getByLabelText('Sync interval (minutes)'));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('shows a failed connection test and a refused key', async () => {
    fakeApi({
      'GET /v1/cloud/accounts/ca1': account({ provider: 'gcp' }),
      'POST /v1/cloud/accounts/ca1/test': fail(502),
      'PUT /v1/cloud/accounts/ca1': fail(400),
    });
    renderPage(<CloudAccountPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test connection' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    click('Replace credentials');
    submit(screen.getByLabelText('Service account email'));
    await waitFor(() => expect(screen.getAllByRole('alert').length).toBe(2));
  });
});

describe('CAB invitation', () => {
  const invite = (over: Record<string, unknown> = {}) => ({
    id: 'm1', title: 'Weekly CAB', number: 'CAB-1', startsAt: '2026-02-01T15:00:00Z', endsAt: '2026-02-01T16:00:00Z',
    status: 'scheduled', location: 'Room 1', meetingLink: 'https://meet.example.test/x', attendance: 'pending', ...over,
  });
  beforeEach(() => { nav.params = { id: 'm1' }; });

  it('shows the invitation and records a response', async () => {
    const api = fakeApi({ 'GET /v1/changes/cab-invitations/m1': invite() });
    renderPage(<CabInvitationPage />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading invitation');
    expect(await screen.findByRole('link', { name: 'Join meeting' })).toHaveAttribute('href', 'https://meet.example.test/x');
    click('Accept invitation');
    await waitFor(() => expect(api.last('PUT', '/v1/changes/cab-meetings/m1/attendees/me')?.body).toEqual({ status: 'accepted' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Decline' })).toBeEnabled());
    api.set('PUT /v1/changes/cab-meetings/m1/attendees/me', fail(500));
    click('Decline');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not update attendance');
  });

  it.each(['javascript:alert(1)', 'https://user:pw@meet.example.test', 'not a url'])(
    'does not offer the unsafe link %s', async (meetingLink) => {
      fakeApi({ 'GET /v1/changes/cab-invitations/m1': invite({ meetingLink, status: 'mystery', attendance: undefined, endsAt: undefined, location: undefined }) });
      renderPage(<CabInvitationPage />);
      expect(await screen.findByText('mystery')).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Join meeting' })).not.toBeInTheDocument();
    },
  );

  it('reports an unavailable invitation', async () => {
    fakeApi({ 'GET /v1/changes/cab-invitations/m1': fail(404) });
    renderPage(<CabInvitationPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('unavailable');
  });
});

describe('enterprise sign-in completion', () => {
  it('shows a declined sign-in', () => {
    nav.search = new URLSearchParams('error=1');
    fakeApi();
    renderPage(<SignInCompletePage />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Return to sign in' })).toHaveAttribute('href', '/login');
  });

  it('shows an expired session, then completes on the next attempt', async () => {
    const api = fakeApi({ 'POST /v1/sso/session': fail(401) });
    const expired = renderPage(<SignInCompletePage />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expired.unmount();
    api.set('POST /v1/sso/session', { accessToken: 'tok', tenantSlug: 'acme', user: { id: 'u', roles: ['requester'] } });
    renderPage(<SignInCompletePage />);
    await waitFor(() => expect(nav.router.replace).toHaveBeenCalledWith('/portal'));
  });
});
