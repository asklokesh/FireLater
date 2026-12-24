import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { button, fakeBackend, field, renderPage } from './fake-backend';
import EmailIntegrationPage from '@/app/(dashboard)/admin/email/page';

const CONFIGS = '/v1/email/configs';
const config = (id: string, provider: string, extra: Record<string, unknown> = {}) => ({
  id, name: `Inbox ${id}`, email_address: `${id}@x.test`, provider, is_active: true, default_priority: 'medium',
  auto_reply_enabled: false, spam_filter_enabled: false, ...extra,
});
const configs = [
  config('a', 'sendgrid', {
    auto_reply_enabled: true, spam_filter_enabled: true, auto_reply_template: 'Thanks',
    allowed_domains: ['x.test'], blocked_domains: ['spam.test'], default_application_id: 'app-1',
    default_assigned_group: 'grp-1', default_priority: 'high',
  }),
  config('b', 'smtp', { is_active: false }),
];
const log = (id: string, action: string, extra: Record<string, unknown> = {}) => ({
  id, action, from_email: `${id}@from.test`, from_name: null, subject: `Subject ${id}`,
  success: true, error_message: null, issue_number: null, created_at: '2026-03-01T12:00:00Z', ...extra,
});
const logs = [
  log('l1', 'created_issue', { from_name: 'Ada', issue_number: 'ISS-7' }),
  log('l2', 'mystery', { subject: null, success: false, error_message: 'bounced' }),
];
const webhookUrls = {
  sendgrid: 'https://api.test/sendgrid', mailgun: 'https://api.test/mailgun', generic: 'https://api.test/generic',
  instructions: { sendgrid: 's', mailgun: 'm', generic: 'g' },
};

function backend(extra: Record<string, unknown> = {}) {
  return fakeBackend({
    'GET /v1/email/configs': { data: configs },
    'GET /v1/email/logs': { data: logs },
    'GET /v1/email/webhook-urls': { data: webhookUrls },
    'GET /v1/applications': { data: [{ id: 'app-1', name: 'Payroll' }] },
    'GET /v1/groups': { data: [{ id: 'grp-1', name: 'Ops' }] },
    'POST /v1/email/configs': {},
    'PATCH /v1/email/configs/a': {},
    'PATCH /v1/email/configs/b': {},
    'DELETE /v1/email/configs/a': {},
    ...extra,
  });
}
const submit = (label: string) => fireEvent.submit(button(label).closest('form')!);

describe('Email integration', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('lists configurations with their provider and features', async () => {
    backend();
    renderPage(<EmailIntegrationPage />);
    expect(await screen.findByText('Inbox a')).toBeInTheDocument();
    expect(screen.getByText('Priority: high')).toBeInTheDocument();
    expect(screen.getByText('Auto-reply')).toBeInTheDocument();
    expect(screen.getByText('Spam filter')).toBeInTheDocument();
    expect(screen.getByText('Inactive')).toBeInTheDocument();
  });

  it('toggles and, after confirmation, deletes a configuration', async () => {
    const server = backend();
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    renderPage(<EmailIntegrationPage />);
    await screen.findByText('Inbox a');
    fireEvent.click(screen.getByTitle('Deactivate'));
    fireEvent.click(screen.getByTitle('Activate'));
    await waitFor(() => expect(server.sent('PATCH', `${CONFIGS}/b`)).toHaveLength(1));
    expect(server.sent('PATCH', `${CONFIGS}/a`)[0].body).toEqual({ isActive: false });
    fireEvent.click(screen.getAllByTitle('Delete')[0]);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('"Inbox a"'));
    expect(server.sent('DELETE', `${CONFIGS}/a`)).toHaveLength(0);
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getAllByTitle('Delete')[0]);
    await waitFor(() => expect(server.sent('DELETE', `${CONFIGS}/a`)).toHaveLength(1));
  });

  it('creates a configuration across all four settings tabs', async () => {
    const server = backend({ 'GET /v1/email/configs': { data: [] } });
    renderPage(<EmailIntegrationPage />);
    expect(await screen.findByText('No email configurations')).toBeInTheDocument();
    fireEvent.click(button(/Add Configuration/));
    fireEvent.change(field('Name'), { target: { value: 'Help' } });
    fireEvent.change(field('Email Address'), { target: { value: 'help@x.test' } });
    fireEvent.change(field('Provider'), { target: { value: 'mailgun' } });
    fireEvent.click(button('Defaults'));
    await screen.findByRole('option', { name: 'Payroll' });
    fireEvent.change(field('Default Priority'), { target: { value: 'critical' } });
    fireEvent.change(field('Default Application'), { target: { value: 'app-1' } });
    fireEvent.change(field('Default Assigned Group'), { target: { value: 'grp-1' } });
    fireEvent.click(button('Spam Filter'));
    fireEvent.change(screen.getByPlaceholderText(/company.com/), { target: { value: 'a.test\n\nb.test' } });
    fireEvent.change(screen.getByPlaceholderText(/spam.com/), { target: { value: 'c.test' } });
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.queryByPlaceholderText(/spam.com/)).not.toBeInTheDocument();
    fireEvent.click(button('Auto-Reply'));
    expect(screen.queryByPlaceholderText(/Thank you/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(screen.getByPlaceholderText(/Thank you/), { target: { value: 'Got it' } });
    submit('Create Configuration');
    await waitFor(() => expect(screen.queryByText('New Email Configuration')).not.toBeInTheDocument());
    expect(server.sent('POST', CONFIGS)[0].body).toEqual({
      name: 'Help', emailAddress: 'help@x.test', provider: 'mailgun', defaultPriority: 'critical',
      defaultApplicationId: 'app-1', defaultAssignedGroup: 'grp-1', autoReplyEnabled: true,
      autoReplyTemplate: 'Got it', spamFilterEnabled: false, allowedDomains: ['a.test', 'b.test'],
      blockedDomains: ['c.test'],
    });
  });

  it('edits a configuration without letting its address change', async () => {
    const server = backend();
    renderPage(<EmailIntegrationPage />);
    await screen.findByText('Inbox a');
    fireEvent.click(screen.getAllByTitle('Edit')[0]);
    expect(screen.getByText('Email address cannot be changed')).toBeInTheDocument();
    expect(field('Email Address')).toBeDisabled();
    submit('Save Changes');
    await waitFor(() => expect(screen.queryByText('Edit Email Configuration')).not.toBeInTheDocument());
    expect(server.sent('PATCH', `${CONFIGS}/a`)[0].body).toMatchObject({
      name: 'Inbox a', allowedDomains: ['x.test'], blockedDomains: ['spam.test'], autoReplyTemplate: 'Thanks',
    });
  });

  it('discards the dialog on cancel, close or backdrop click', async () => {
    const server = backend();
    renderPage(<EmailIntegrationPage />);
    await screen.findByText('Inbox a');
    const open = () => fireEvent.click(button(/Add Configuration/));
    const heading = () => screen.queryByText('New Email Configuration');
    open();
    fireEvent.click(button('Cancel'));
    expect(heading()).not.toBeInTheDocument();
    open();
    fireEvent.click(heading()!.nextElementSibling!);
    expect(heading()).not.toBeInTheDocument();
    open();
    fireEvent.click(heading()!.closest('div.inline-block')!.previousElementSibling!);
    expect(heading()).not.toBeInTheDocument();
    expect(server.sent('POST', CONFIGS)).toHaveLength(0);
  });

  it('shows processing logs and filters them on the server', async () => {
    const server = backend();
    renderPage(<EmailIntegrationPage />);
    await screen.findByText('Inbox a');
    fireEvent.click(button(/Email Logs/));
    expect(await screen.findByText('Subject l1')).toBeInTheDocument();
    expect(screen.getByText('Ada')).toBeInTheDocument();
    expect(screen.getByText('Issue #ISS-7')).toBeInTheDocument();
    expect(screen.getByText('(no subject)')).toBeInTheDocument();
    expect(screen.getByText('bounced')).toBeInTheDocument();
    expect(screen.getByText('mystery')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();
    const [byConfig, byAction, byResult] = screen.getAllByRole('combobox');
    fireEvent.change(byConfig, { target: { value: 'a' } });
    fireEvent.change(screen.getAllByRole('combobox')[1] ?? byAction, { target: { value: 'error' } });
    fireEvent.change(screen.getAllByRole('combobox')[2] ?? byResult, { target: { value: 'false' } });
    await waitFor(() => expect(server.sent('GET', '/v1/email/logs').at(-1)!.params).toEqual({
      configId: 'a', action: 'error', success: false,
    }));
    fireEvent.click(button('Clear filters'));
    expect(screen.getAllByRole('combobox')[0]).toHaveValue('');
  });

  it('says when nothing has been processed', async () => {
    backend({ 'GET /v1/email/logs': { data: [] } });
    renderPage(<EmailIntegrationPage />);
    fireEvent.click(button(/Email Logs/));
    expect(await screen.findByText('No email logs')).toBeInTheDocument();
  });

  it('offers each provider webhook address to copy', async () => {
    backend();
    const writeText = vi.fn();
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    renderPage(<EmailIntegrationPage />);
    fireEvent.click(button(/Setup Guide/));
    for (const url of Object.values(webhookUrls).slice(0, 3) as string[]) {
      const code = await screen.findByText(url);
      vi.useFakeTimers({ shouldAdvanceTime: true });
      fireEvent.click(within(code.parentElement!).getByRole('button'));
      expect(writeText).toHaveBeenLastCalledWith(url);
      await act(() => vi.advanceTimersByTimeAsync(2000));
      vi.useRealTimers();
    }
  });

  it('explains setup even before webhook addresses arrive', () => {
    backend({ 'GET /v1/email/webhook-urls': {} });
    renderPage(<EmailIntegrationPage />);
    fireEvent.click(button(/Setup Guide/));
    expect(screen.getByText('Mailgun Routes')).toBeInTheDocument();
    expect(screen.queryByText(webhookUrls.generic)).not.toBeInTheDocument();
  });
});
