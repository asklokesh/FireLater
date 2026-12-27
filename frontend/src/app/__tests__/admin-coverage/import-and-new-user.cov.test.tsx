import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { button, fakeBackend, refuse, renderPage } from './fake-backend';
import ImportPage from '@/app/(dashboard)/admin/import/page';
import NewUserPage from '@/app/(dashboard)/admin/users/new/page';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));

const preview = {
  totalRecords: 3, validRecords: 2, historyCount: 1, attachmentCount: 2,
  sampleRecords: [
    { row: 1, externalId: 'INC1', title: 'Broken printer', priority: 'high', status: 'open' },
    { row: 2, externalId: 'INC2', title: 'Slow VPN', priority: 'low', status: 'new' },
  ],
  errors: [{ row: 3, message: 'Title is required' }],
};
const job = {
  id: 'j1', fileName: 'export.csv', entityType: 'incident', status: 'preview', totalRecords: 3,
  successfulRecords: 0, skippedRecords: 0, failedRecords: 0, preview,
};
const done = {
  ...job, status: 'completed', successfulRecords: 2, skippedRecords: 1, failedRecords: 0,
  summary: { historyImported: 2, attachmentsImported: 1 }, errors: [],
  recordLinks: [{ externalId: 'INC1', href: '/issues/i-1' }],
};

function choose(name: string, size = 10) {
  const file = new File(['x'], name);
  Object.defineProperty(file, 'size', { value: size });
  fireEvent.change(screen.getByLabelText('Source file'), { target: { files: [file] } });
}
const upload = () => fireEvent.submit(screen.getByLabelText('Source file').closest('form')!);

describe('Import records', () => {
  afterEach(() => vi.restoreAllMocks());

  it('explains that only workspace administrators may import', async () => {
    fakeBackend({ 'GET /v1/migration': refuse('nope', 403) });
    renderPage(<ImportPage />);
    expect(await screen.findByText(/administration access is required/)).toBeInTheDocument();
  });

  it('reports history that cannot be loaded', async () => {
    fakeBackend({ 'GET /v1/migration': refuse('broken') });
    renderPage(<ImportPage />);
    expect(screen.getByText('Loading history…')).toBeInTheDocument();
    expect(await screen.findByText('Unable to load import history.')).toBeInTheDocument();
  });

  it('previews a file, imports the valid rows and links the imported records', async () => {
    const server = fakeBackend({
      'GET /v1/migration': [],
      'POST /v1/migration/upload': { job },
      'GET /v1/migration/j1': job,
      'POST /v1/migration/j1/execute': done,
    });
    renderPage(<ImportPage />);
    expect(await screen.findByText('No files have been uploaded.')).toBeInTheDocument();
    expect(button('Preview file')).toBeDisabled();
    upload();
    expect(server.sent('POST', '/v1/migration/upload')).toHaveLength(0);

    fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'jira' } });
    expect(screen.getByText(/Dates without a time zone use UTC/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Record type'), { target: { value: 'change' } });
    choose('export.csv');
    upload();
    expect(await screen.findByText('2 valid of 3 records')).toBeInTheDocument();
    const body = server.sent('POST', '/v1/migration/upload')[0].body as FormData;
    expect(body.get('sourceSystem')).toBe('jira');
    expect(body.get('entityType')).toBe('change');
    expect((body.get('file') as File).name).toBe('export.csv');
    expect(screen.getByText('1 history event · 2 attachments')).toBeInTheDocument();
    expect(screen.getByText('Row 3 · Title is required')).toBeInTheDocument();
    expect(button('Import records')).toBeDisabled();

    fireEvent.click(screen.getByLabelText('Import valid rows if other rows fail'));
    await waitFor(() => expect(button('Import records')).toBeEnabled());
    fireEvent.click(button('Import records'));
    expect(await screen.findByText('2 imported · 1 already imported · 0 failed')).toBeInTheDocument();
    expect(server.sent('POST', '/v1/migration/j1/execute')[0].body).toEqual({ continueOnError: true });
    expect(screen.getByRole('link', { name: 'Broken printer' })).toHaveAttribute('href', '/issues/i-1');
    expect(screen.getByText('2 history events · 1 attachment')).toBeInTheDocument();
  });

  it('rejects oversized files before sending them', async () => {
    const server = fakeBackend({ 'GET /v1/migration': [] });
    renderPage(<ImportPage />);
    await screen.findByText('No files have been uploaded.');
    choose('big.csv', 3 * 1024 * 1024);
    upload();
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a file up to 2 MiB.');
    choose('big.zip', 65 * 1024 * 1024);
    upload();
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a file up to 64 MiB.');
    expect(server.sent('POST', '/v1/migration/upload')).toHaveLength(0);
  });

  it('reopens an earlier import and reports refused uploads and imports', async () => {
    const clean = { ...job, preview: { totalRecords: 1, validRecords: 1, sampleRecords: [], errors: [] } };
    fakeBackend({
      'GET /v1/migration': [clean],
      'GET /v1/migration/j1': clean,
      'POST /v1/migration/upload': refuse('Unreadable export'),
      'POST /v1/migration/j1/execute': refuse('Quota exceeded'),
    });
    renderPage(<ImportPage />);
    fireEvent.click(await screen.findByRole('button', { name: /export.csv/ }));
    expect(await screen.findByText('1 valid of 3 records')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    fireEvent.click(button('Import records'));
    expect(await screen.findByText('Quota exceeded')).toBeInTheDocument();
    choose('bad.csv');
    upload();
    expect(await screen.findByText('Unreadable export')).toBeInTheDocument();
  });

  it('reports an import that cannot be opened, and a job with no preview', async () => {
    const server = fakeBackend({ 'GET /v1/migration': [job], 'GET /v1/migration/j1': refuse('gone') });
    const view = renderPage(<ImportPage />);
    fireEvent.click(await screen.findByRole('button', { name: /export.csv/ }));
    expect(await screen.findByText('Unable to load this import.')).toBeInTheDocument();
    view.unmount();
    server.routes['GET /v1/migration/j1'] = { ...job, status: 'failed', preview: undefined };
    renderPage(<ImportPage />);
    fireEvent.click(await screen.findByRole('button', { name: /export.csv/ }));
    expect(await screen.findByText('0 valid of 3 records')).toBeInTheDocument();
  });
});

describe('Add user', () => {
  afterEach(() => {
    push.mockReset();
    vi.restoreAllMocks();
  });
  const roles = { data: [{ id: 'r1', name: 'agent', display_name: 'Service agent' }, { id: 'r2', name: 'requester' }, { id: 'r3', name: 'auditor' }] };
  const fill = () => {
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: '  Grace Hopper ' } });
    fireEvent.change(screen.getByLabelText('Work email'), { target: { value: ' Grace@X.test ' } });
    fireEvent.change(screen.getByLabelText('Initial password'), { target: { value: 'Passw0rd!Passw0rd' } });
  };
  const create = () => fireEvent.submit(button(/Create user/).closest('form')!);

  it('creates a user with the chosen role and returns to the list', async () => {
    const server = fakeBackend({ 'GET /v1/roles': roles, 'POST /v1/users': {} });
    renderPage(<NewUserPage />);
    await screen.findByRole('option', { name: 'Service agent' });
    expect(screen.getByRole('option', { name: 'auditor' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'requester' })).not.toBeInTheDocument();
    fill();
    fireEvent.change(screen.getByLabelText(/Workspace role/), { target: { value: 'r1' } });
    create();
    create();
    await waitFor(() => expect(push).toHaveBeenCalledWith('/admin/users'));
    expect(server.sent('POST', '/v1/users')).toHaveLength(1);
    expect(server.sent('POST', '/v1/users')[0].body).toEqual({
      name: 'Grace Hopper', email: 'grace@x.test', password: 'Passw0rd!Passw0rd', roleIds: ['r1'],
    });
  });

  it('stays on the form and says why a user could not be created', async () => {
    const server = fakeBackend({ 'GET /v1/roles': roles, 'POST /v1/users': refuse('Email already in use') });
    renderPage(<NewUserPage />);
    fill();
    create();
    expect(await screen.findByRole('alert')).toHaveTextContent('Email already in use');
    expect(push).not.toHaveBeenCalled();
    expect(server.sent('POST', '/v1/users')[0].body).not.toHaveProperty('roleIds');
  });

  it('lets the role list be retried', async () => {
    const server = fakeBackend({ 'GET /v1/roles': refuse('nope') });
    renderPage(<NewUserPage />);
    expect(await screen.findByText(/Additional roles could not be loaded/)).toBeInTheDocument();
    server.routes['GET /v1/roles'] = roles;
    fireEvent.click(button('Retry'));
    expect(await screen.findByRole('option', { name: 'Service agent' })).toBeInTheDocument();
  });
});
