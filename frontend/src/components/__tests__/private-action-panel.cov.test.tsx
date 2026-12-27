import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError } from 'axios';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/auth';
import { PrivateActionPanel } from '../assistant/private-action-panel';
import {
  isPrivateAction,
  preparePrivate,
  privateCommand,
  runPrivate,
  type PrivateAction,
  type Schema,
} from '../assistant/private-actions';

vi.hoisted(() => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
});

const uuid = '0f8fad5b-d9cb-469f-a165-70867728950e';
const identity = 'test/member';
const user = { tenantSlug: 'test', id: 'member', roles: ['admin'], email: 'm@example.test', name: 'Member' };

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

const bodySchema: Schema = {
  type: 'object',
  required: ['password', 'retries', 'enabled', 'mode', 'config'],
  properties: {
    password: { type: 'string', minLength: 4, maxLength: 20, description: 'At least four characters' },
    privateKey: { type: 'string' },
    notes: { type: 'string', maxLength: 5000, title: 'Notes' },
    retries: { type: 'integer', minimum: 1, maximum: 5 },
    ratio: { type: 'number' },
    enabled: { type: 'boolean' },
    mode: { type: 'string', enum: ['fast', 'safe'] },
    contact: { type: 'string', format: 'email' },
    owner: { type: ['string', 'null'] },
    tags: { type: 'array', items: { type: 'string' } },
    extra: {},
    tenantSlug: { type: 'string' },
    version: { const: 3 },
    config: {
      oneOf: [
        { type: 'object', properties: { kind: { const: 'saml' }, url: { type: 'string' } }, required: ['url'] },
        { type: 'object', properties: { kind: { const: 'oidc' }, issuer: { type: 'string' } }, required: ['issuer'] },
      ],
    },
  },
};

const configure = row({
  title: 'Configure connector',
  template: '/v1/integrations/:id',
  method: 'PUT',
  destination: '/admin/integrations',
  schemas: {
    params: { properties: { id: { type: 'string', format: 'uuid' } } },
    query: { type: 'object', properties: { dryRun: { type: 'boolean' } } },
    body: bodySchema,
  },
});
const probe = row({ title: 'Check health of a connector', template: '/v1/integrations/health', method: 'GET' });

function mockCatalog(rows: PrivateAction[]) {
  return vi.spyOn(api, 'get').mockImplementation(async (_url: string, config?: { params?: { operation?: string } }) => {
    const operation = config?.params?.operation;
    return {
      data: operation ? { action: rows.find((r) => r.operation === operation) } : { operations: rows },
    } as never;
  });
}

function mount(props: Partial<Parameters<typeof PrivateActionPanel>[0]> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const openLink = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <PrivateActionPanel identity={identity} isAdmin openLink={openLink} {...props} />
    </QueryClientProvider>,
  );
  return { openLink, invalidate };
}

const change = (label: RegExp | string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => useAuthStore.setState({ user }));
afterEach(() => vi.restoreAllMocks());

describe('PrivateActionPanel forms', () => {
  async function fill() {
    change(/^ID/, uuid);
    change(/^Password/, 'hunter22');
    change(/^Retries/, '3');
    change(/^Ratio/, '0.5');
    change(/^Enabled/, 'true');
    change(/^Mode/, 'safe');
    change(/^Contact/, 'ops@example.test');
    change(/^Tags/, '["a"]');
    change(/^Extra/, 'plain words');
    change(/^Url/, 'https://idp.example.test');
  }

  it('builds typed inputs, reviews with secrets hidden, then sends them once', async () => {
    mockCatalog([configure, probe]);
    const request = vi.spyOn(api, 'request').mockResolvedValue({ data: { saved: true }, headers: {} });
    const { openLink, invalidate } = mount({ initialOperation: configure.operation });
    await screen.findByText('Configure connector');

    click(/Open workspace page/);
    expect(openLink).toHaveBeenCalledWith('/admin/integrations');

    const password = screen.getByLabelText(/^Password/);
    expect(password).toHaveAttribute('type', 'password');
    click('Show password');
    expect(password).toHaveAttribute('type', 'text');
    click('Hide password');
    expect(screen.getByLabelText(/^Retries/)).toHaveAttribute('type', 'number');
    expect(screen.getByLabelText(/^Contact/)).toHaveAttribute('type', 'email');
    expect(screen.getByLabelText(/^Tags/)).toHaveAttribute('placeholder', 'JSON list, e.g. ["value"]');
    expect(screen.queryByLabelText(/^Tenant/)).toBeNull();
    expect(screen.getByText('At least four characters')).toBeInTheDocument();

    change(/^Config format/, '1');
    expect(screen.getByLabelText(/^Issuer/)).toBeInTheDocument();
    change(/^Config format/, '0');

    fireEvent.click(screen.getByLabelText(/Clear owner/i));
    expect(screen.getByLabelText(/^Owner/)).toBeDisabled();

    await fill();
    change(/^Retries/, '9');
    fireEvent.submit(screen.getByRole('button', { name: 'Review action' }).closest('form')!);
    expect(screen.getByRole('alert')).toHaveTextContent('Check the number for Retries.');
    change(/^Retries/, '3');
    click('Review action');

    const review = screen.getByLabelText('Review private action');
    expect(review).toHaveTextContent('Hidden');
    expect(review).not.toHaveTextContent('hunter22');
    expect(review).toHaveTextContent('Structured value entered');
    click('Edit inputs');
    expect(screen.getByLabelText(/^Password/)).toHaveValue('hunter22');
    click('Review action');
    click('Confirm and run');

    await screen.findByText('Action completed');
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toMatchObject({
      method: 'PUT',
      url: `/v1/integrations/${uuid}`,
      data: {
        password: 'hunter22',
        retries: 3,
        ratio: 0.5,
        enabled: true,
        mode: 'safe',
        owner: null,
        tags: ['a'],
        extra: 'plain words',
        version: 3,
        config: { kind: 'saml', url: 'https://idp.example.test' },
      },
    });
    expect(invalidate).toHaveBeenCalled();
    expect(screen.getByLabelText('Private result')).toHaveTextContent('saved');
    click('Done');
    expect(await screen.findByText('Workspace actions')).toBeInTheDocument();
  });

  it.each([
    [403, 'lacks access'],
    [404, 'could not be found'],
    [422, 'rejected these inputs'],
    [409, 'conflicts with the current record'],
    [413, 'upload limit'],
    [429, 'too many requests'],
    [500, 'could not be verified'],
  ])('explains a %i response without echoing the server message', async (status, text) => {
    mockCatalog([probe]);
    vi.spyOn(api, 'request').mockRejectedValue(
      new AxiosError('server detail', 'ERR', undefined, undefined, { status, data: {} } as never),
    );
    mount({ initialOperation: probe.operation });
    await screen.findByText(probe.title);
    click('Run private action');
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(screen.getByRole('alert')).not.toHaveTextContent('server detail');
  });

  it('filters the catalog, shows empty and failed states, and retries', async () => {
    const get = mockCatalog([configure, probe]);
    get.mockRejectedValueOnce(new Error('offline'));
    mount({ initialFilter: 'health' });
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load your actions.');
    click('Retry');
    expect(await screen.findByText(probe.title)).toBeInTheDocument();
    expect(screen.queryByText('Configure connector')).toBeNull();
    change('Search private actions', 'nothing-like-this');
    expect(screen.getByText('No matching actions.')).toBeInTheDocument();
    change('Search private actions', '');
    fireEvent.click(screen.getByText('Configure connector'));
    await screen.findByLabelText(/^Password/);
    click('Browse actions');
    expect(screen.getByText('Workspace actions')).toBeInTheDocument();
  });

  it('refuses a detail record that does not match the selected operation', async () => {
    vi.spyOn(api, 'get').mockImplementation(async (_url, config) => {
      const operation = (config as { params?: { operation?: string } })?.params?.operation;
      return { data: operation ? { action: probe } : { operations: [configure] } } as never;
    });
    mount({ initialOperation: configure.operation });
    expect(await screen.findByRole('alert')).toHaveTextContent('unavailable in your workspace');
  });

  it.each([
    ["filename*=UTF-8''quarter%20one.csv", 'quarter one.csv'],
    ['attachment; filename="..%2F..%2F.hidden"', 'hidden'],
    ['attachment; filename="100%.csv"', '100_.csv'],
    [undefined, 'workspace-export'],
  ])('names a download safely from %s', async (header, expected) => {
    const download = row({ title: 'Export records', template: '/v1/audit/export', method: 'GET', responseType: 'download' });
    mockCatalog([download]);
    vi.spyOn(api, 'request').mockResolvedValue({ data: new Blob(['a']), headers: { 'content-disposition': header } });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    mount({ initialOperation: download.operation });
    await screen.findByText('Export records');
    click('Download file');
    await screen.findByText('Download started');
    expect(names).toEqual([expected]);
  });
});

describe('preparePrivate validation', () => {
  const action = row({ title: 'Save', template: '/v1/integrations', schemas: { body: bodySchema } });
  const good = {
    'body.password': 'hunter22',
    'body.retries': '2',
    'body.enabled': 'false',
    'body.mode': 'fast',
    'body.config.url': 'u',
  };
  const run = (fields: Record<string, string>) => preparePrivate(action, [action], { ...good, ...fields }, 'test');

  it('keeps only the fields that were filled in', () => {
    expect(run({}).body).toEqual({
      password: 'hunter22',
      retries: 2,
      enabled: false,
      mode: 'fast',
      version: 3,
      config: { kind: 'saml', url: 'u' },
    });
    expect(run({ 'body.extra': '{"a":[1]}' }).body?.extra).toEqual({ a: [1] });
  });

  it.each([
    [{ 'body.password': '' }, 'Enter Password.'],
    [{ 'body.password': 'abc' }, 'Check the value for Password.'],
    [{ 'body.retries': '1.5' }, 'Check the number for Retries.'],
    [{ 'body.retries': '0' }, 'Check the number for Retries.'],
    [{ 'body.ratio': 'Infinity' }, 'Check the number for Ratio.'],
    [{ 'body.enabled': 'yes' }, 'Choose a value for Enabled.'],
    [{ 'body.mode': 'slow' }, 'Choose a listed value for Mode.'],
    [{ 'body.tags': '[' }, 'Enter valid JSON for Tags.'],
    [{ 'body.tags': '{"a":1}' }, 'Enter a JSON array for Tags.'],
    [{ 'body.extra': '{"__proto__":{"x":1}}' }, 'Unsupported field name.'],
    [{ 'body.extra': '['.repeat(30) + ']'.repeat(30) }, 'Reduce the nesting'],
  ])('rejects %o', (fields, message) => {
    expect(() => run(fields as Record<string, string>)).toThrow(message);
  });

  it('rejects a tenant id, a sensitive query field and another workspace', () => {
    const tenantId = row({
      title: 'T',
      template: '/v1/integrations',
      schemas: { body: { type: 'object', required: ['tenantId'], properties: { tenantId: { type: 'string' } } } },
    });
    expect(() => preparePrivate(tenantId, [tenantId], {}, 'test')).toThrow('tenant ID');
    const slug = row({
      title: 'S',
      template: '/v1/integrations',
      schemas: { body: { type: 'object', required: ['tenant'], properties: { tenant: { type: 'string' } } } },
    });
    expect(preparePrivate(slug, [slug], {}, 'test').body).toEqual({ tenant: 'test' });
    const query = row({
      title: 'Q',
      template: '/v1/integrations/health',
      method: 'GET',
      schemas: { query: { type: 'object', properties: { token: { type: 'string' } } } },
    });
    expect(() => preparePrivate(query, [query], { 'query.token': 'x' }, 'test')).toThrow('unavailable in a private form');
  });

  it('will not let a filled parameter reach a different registered route', () => {
    const byId = row({ title: 'By id', template: '/v1/integrations/:id' });
    const fixed = row({ title: 'Health', template: '/v1/integrations/health' });
    expect(() => preparePrivate(byId, [byId, fixed], { 'params.id': 'health' }, 'test')).toThrow(
      'matching registered action',
    );
  });

  it('requires a file within the limit for uploads', () => {
    const upload = row({
      title: 'U',
      template: '/v1/migration/upload',
      encoding: 'multipart',
      file: { field: 'file', required: true, maxBytes: 3 },
    });
    expect(() => preparePrivate(upload, [upload], {}, 'test')).toThrow('Choose a file.');
    expect(() => preparePrivate(upload, [upload], {}, 'test', new File(['1234'], 'a.csv'))).toThrow('upload limit');
  });

  it('accepts only sso provider routes and no webhooks', () => {
    expect(isPrivateAction(row({ title: 'P', template: '/v1/sso/providers/:id' }))).toBe(true);
    expect(isPrivateAction(row({ title: 'C', template: '/v1/sso/session' }))).toBe(false);
    expect(isPrivateAction(row({ title: 'W', template: '/v1/email/webhook/inbound' }))).toBe(false);
  });

  it('stops when the signed-in session changes', async () => {
    useAuthStore.setState({ user: { ...user, id: 'someone-else' } });
    await expect(runPrivate(probe, [probe], {}, undefined, identity)).rejects.toThrow('session changed');
    useAuthStore.setState({ user });
    let signal: AbortSignal | undefined;
    vi.spyOn(api, 'request').mockImplementation(async (config) => {
      signal = config.signal as AbortSignal;
      useAuthStore.setState({ user: null });
      return { data: {}, headers: {} } as never;
    });
    await expect(runPrivate(probe, [probe], {}, undefined, identity)).rejects.toThrow('session changed');
    expect(signal?.aborted).toBe(true);
  });

  it.each([
    ['open private actions for api key', 'api key'],
    ['secure forms password=abc', ''],
    ['here is Bearer abcdefghijklmnop', ''],
    // Assembled here so that the source file holds no key header for secret scanners to report.
    [['-----BEGIN', 'PRIVATE KEY-----'].join(' '), ''],
    ['please create an api key', 'API key'],
    ['upload a document', 'attachment'],
    ['rotate the client secret', ''],
    ['summarize my work', undefined],
  ])('routes %j away from the model', (text, expected) => {
    expect(privateCommand(text)).toBe(expected);
  });
});
