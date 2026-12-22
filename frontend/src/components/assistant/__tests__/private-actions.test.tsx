import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/auth';
import { assistantApi } from '../assistant-api';
import WorkspaceAssistant from '../workspace-assistant';
import { isPrivateAction, preparePrivate, privateCommand, runPrivate, type PrivateAction } from '../private-actions';

vi.mock('@/stores/auth', async () => {
  const { create } = await import('zustand');
  return { useAuthStore: create(() => ({ user: null })) };
});
vi.mock('next/navigation', () => ({ usePathname: () => '/issues', useRouter: () => ({ push: vi.fn() }) }));
const user = { tenantSlug: 'test', id: 'member', roles: [], email: 'member@example.test', name: 'Member' };
function row(partial: Partial<PrivateAction> & Pick<PrivateAction, 'template' | 'title'>): PrivateAction {
  const method = partial.method || 'POST';
  return {
    method,
    operation: method + ' ' + partial.template,
    area: partial.template.split('/')[2],
    encoding: method === 'GET' ? 'none' : 'json',
    responseType: 'json',
    ...partial,
  };
}
const keyAction = row({
  title: 'Validate a workspace API key',
  template: '/v1/integrations/api-keys/validate',
  schemas: { body: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] } },
});
const upload = row({
  title: 'Upload an attachment',
  template: '/v1/attachments/:entityType/:entityId',
  encoding: 'multipart',
  schemas: {
    params: {
      properties: {
        entityType: { type: 'string', enum: ['issue', 'request'] },
        entityId: { type: 'string', format: 'uuid' },
      },
    },
  },
  file: { field: 'file', required: true },
});
const exportAction = row({
  title: 'Download audit records',
  template: '/v1/audit/export',
  method: 'GET',
  responseType: 'download',
});
const importAction = row({
  title: 'Upload records for import',
  template: '/v1/migration/upload',
  encoding: 'multipart',
  schemas: {
    body: {
      type: 'object',
      properties: {
        entityType: { type: 'string', enum: ['incident', 'request'] },
        sourceSystem: { type: 'string', enum: ['generic_csv', 'servicenow'] },
      },
      required: ['entityType', 'sourceSystem'],
    },
  },
  file: { field: 'file', required: true },
});
const currentId = 'b32fba56-b852-453e-966d-e5a2eba29e36';

function catalog(rows: PrivateAction[]) {
  return vi.spyOn(api, 'get').mockImplementation(async (_url, config) => {
    const operation = config?.params?.operation;
    return { data: operation ? { action: rows.find((a) => a.operation === operation) } : { operations: rows } };
  });
}
async function mount() {
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cache}>
      <WorkspaceAssistant />
    </QueryClientProvider>,
  );
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Open workspace assistant' }));
  });
  return cache;
}
async function send(text: string) {
  fireEvent.change(screen.getByLabelText('Message the assistant'), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  });
}
async function select(title: string) {
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(title, 'i') }));
}
beforeEach(() => {
  useAuthStore.setState({ user, tenantSlug: user.tenantSlug, isAuthenticated: true });
  vi.spyOn(assistantApi, 'settings').mockResolvedValue({ activeProvider: null, providers: [] });
  vi.spyOn(assistantApi, 'chat').mockResolvedValue({ message: 'Your queue is empty.' });
});
afterEach(() => vi.restoreAllMocks());

describe('private business actions', () => {
  it('keeps credentials, results and local commands out of the model, query cache and transcript', async () => {
    catalog([keyAction]);
    const request = vi.spyOn(api, 'request').mockResolvedValue({ data: { issued: 'returned-once-only' }, headers: {} });
    vi.mocked(assistantApi.settings).mockResolvedValue({ activeProvider: 'openai', providers: [] });
    const cache = await mount();
    await send('Open private actions for API key');
    await select(keyAction.title);
    const key = await screen.findByLabelText(/^Key/);
    expect(key).toHaveAttribute('type', 'password');
    fireEvent.change(key, { target: { value: 'entered-locally-only' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review action' }));
    expect(request).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Review private action')).toHaveTextContent('Hidden');
    expect(screen.getByLabelText('Review private action')).not.toHaveTextContent('entered-locally-only');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and run' }));
    await screen.findByText('Action completed');
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        url: keyAction.template,
        headers: { 'X-FireLater-Private-Action': keyAction.operation },
        data: { key: 'entered-locally-only' },
        allowAbsoluteUrls: false,
        fetchOptions: { redirect: 'error', cache: 'no-store' },
      }),
    );
    expect(screen.getByLabelText('Private result')).toHaveTextContent('returned-once-only');
    expect(
      JSON.stringify(
        cache
          .getQueryCache()
          .getAll()
          .map((q) => q.state.data),
      ),
    ).not.toMatch(/entered-locally-only|returned-once-only/);
    fireEvent.click(screen.getByRole('button', { name: 'Back to conversation' }));
    expect(screen.queryByText('entered-locally-only')).toBeNull();
    expect(assistantApi.chat).not.toHaveBeenCalled();
    await send('Summarize my work');
    await screen.findByText('Your queue is empty.');
    expect(assistantApi.chat).toHaveBeenCalledWith([{ role: 'user', content: 'Summarize my work' }], '/issues');
  });

  it('works without a provider and cancels a reviewed upload without submitting or retaining the file', async () => {
    catalog([upload]);
    const request = vi.spyOn(api, 'request').mockResolvedValue({ data: { id: 'created' }, headers: {} });
    await mount();
    await send('Attach a file');
    await select(upload.title);
    const fill = async () => {
      fireEvent.change(await screen.findByLabelText(/^Entity type/i), { target: { value: 'issue' } });
      fireEvent.change(screen.getByLabelText(/^Entity ID/), { target: { value: currentId } });
      const file = new File(['local document'], 'notes.txt', { type: 'text/plain' });
      fireEvent.change(screen.getByLabelText(/^File/), { target: { files: [file] } });
      return file;
    };
    await fill();
    fireEvent.click(screen.getByRole('button', { name: 'Review action' }));
    expect(screen.getByLabelText('Review private action')).toHaveTextContent('notes.txt');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(request).not.toHaveBeenCalled();
    await select(upload.title);
    expect(await screen.findByLabelText(/^Entity ID/)).toHaveValue('');
    expect(screen.getByLabelText(/^File/)).toHaveValue('');
    const file = await fill();
    fireEvent.click(screen.getByRole('button', { name: 'Review action' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and run' }));
    await screen.findByText('Action completed');
    const config = request.mock.calls[0][0];
    expect(config.url).toBe('/v1/attachments/issue/' + currentId);
    expect(config.data).toBeInstanceOf(FormData);
    expect(config.data.get('file')).toBe(file);
    expect(config.headers?.['X-FireLater-Private-Action']).toBe(upload.operation);
    expect(assistantApi.chat).not.toHaveBeenCalled();
  });

  it('keeps denied model suggestions out of operation requests', async () => {
    const metadata = catalog([upload]);
    const request = vi.spyOn(api, 'request');
    vi.mocked(assistantApi.settings).mockResolvedValue({ activeProvider: 'openai', providers: [] });
    vi.mocked(assistantApi.chat).mockResolvedValue({
      message: 'Open this form to continue.',
      privateAction: { operation: keyAction.operation, title: keyAction.title },
    });
    await mount();
    await send('Help me connect my service');
    await select(keyAction.title);
    await screen.findByText('This action is unavailable in your workspace.');
    expect(metadata).toHaveBeenCalledTimes(1);
    expect(request).not.toHaveBeenCalled();
  });

  it('downloads an export through its native read and sanitizes its filename', async () => {
    catalog([exportAction]);
    const data = new Blob(['action,date\ncreated,2026-01-01'], { type: 'text/csv' });
    const request = vi
      .spyOn(api, 'request')
      .mockResolvedValue({ data, headers: { 'content-disposition': 'attachment; filename="../audit.csv"' } });
    const objectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:local-download');
    const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toBe('audit.csv');
      expect(this.href).toBe('blob:local-download');
    });
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Private actions' }));
    await select(exportAction.title);
    fireEvent.click(await screen.findByRole('button', { name: 'Download file' }));
    await screen.findByText('Download started');
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'GET', url: '/v1/audit/export', responseType: 'blob' }),
    );
    expect(objectUrl).toHaveBeenCalledWith(data);
    expect(save).toHaveBeenCalledOnce();
    expect(assistantApi.chat).not.toHaveBeenCalled();
  });

  it('validates route registration, parameters and current workspace before transport', async () => {
    const request = vi.spyOn(api, 'request');
    const file = new File(['local'], 'f.txt');
    for (const [method, template] of [
      ['POST', '/v1/sso/callback/:tenantSlug/:providerId'],
      ['GET', 'https://example.test/private'],
      ['GET', '/v1/jobs/queues'],
      ['GET', '/v1/auth/refresh'],
      ['GET', '/v1/assistant/operations'],
      ['POST', '/v1/attachments/upload-url'],
      ['POST', '/v1/attachments/%2Fother'],
      ['POST', '/v1/attachments/../other'],
    ]) {
      expect(isPrivateAction(row({ title: 'Rejected', method: method as PrivateAction['method'], template }))).toBe(
        false,
      );
    }
    for (const badValue of ['other/tenant', '..', 'https://example.test', '%2Fpaths']) {
      expect(() =>
        preparePrivate(upload, [upload], { 'params.entityType': 'issue', 'params.entityId': badValue }, 'test', file),
      ).toThrow();
    }
    expect(() => preparePrivate(upload, [], {}, 'test', file)).toThrow('unavailable');
    const scoped = row({
      title: 'Scoped',
      template: '/v1/integrations',
      schemas: { body: { type: 'object', additionalProperties: true } },
    });
    expect(() => preparePrivate(scoped, [scoped], { body: '{"tenantSlug":"elsewhere"}' }, 'test')).toThrow(
      'current workspace',
    );
    await expect(
      runPrivate(keyAction, [keyAction], { 'body.key': 'never-sent' }, undefined, 'other/member'),
    ).rejects.toThrow('session changed');
    const queryless = {
      ...exportAction,
      schemas: { query: { type: 'object', properties: {}, additionalProperties: true } },
    };
    expect(preparePrivate(queryless, [queryless], { query: '{"override":"ignored"}' }, 'test').query).toEqual({});
    expect(request).not.toHaveBeenCalled();
  });

  it('preserves import fields in multipart and rejects invalid values and oversize files', async () => {
    const request = vi.spyOn(api, 'request').mockResolvedValue({ data: {}, headers: {} });
    const fields = { 'body.sourceSystem': 'generic_csv', 'body.entityType': 'incident' };
    const file = new File(['title\nhello'], 'issues.csv', { type: 'text/csv' });
    await runPrivate(importAction, [importAction], fields, file, 'test/member');
    const data = request.mock.calls[0][0].data as FormData;
    expect([...data.keys()]).toEqual(['entityType', 'sourceSystem', 'file']);
    expect(data.get('sourceSystem')).toBe('generic_csv');
    expect(data.get('file')).toBe(file);
    expect(() =>
      preparePrivate(importAction, [importAction], { ...fields, 'body.sourceSystem': 'unknown' }, 'test', file),
    ).toThrow('listed value');
    expect(() =>
      preparePrivate(importAction, [importAction], fields, 'test', new File([new Uint8Array(2097153)], 'large.csv')),
    ).toThrow('upload limit');
    expect(privateCommand('create an API key')).toBe('API key');
    expect(privateCommand('open private form for password=sample')).toBe('');
  });
});
