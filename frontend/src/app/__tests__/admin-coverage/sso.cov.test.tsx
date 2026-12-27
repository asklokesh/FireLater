import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { button, fakeBackend, refuse, renderPage } from './fake-backend';
import SsoPage from '@/app/(dashboard)/admin/sso/page';

const PROVIDERS = '/v1/sso/providers';
const oidc = {
  id: 'p1', name: 'Okta', providerType: 'oidc', enabled: true, autoCreateUsers: false, revision: '1',
  hasSecret: true, configuration: { issuer: 'https://id.x.test', clientID: 'abc' },
};
const saml = {
  id: 'p2', name: 'ADFS', providerType: 'saml', enabled: false, autoCreateUsers: true, hasSecret: false,
  configuration: { idpIssuer: 'urn:x', entryPoint: 'https://adfs.x.test', emailAttribute: 'mail' },
};

function backend(providers: unknown[] = [oidc, saml], extra: Record<string, unknown> = {}) {
  return fakeBackend({
    [`GET ${PROVIDERS}`]: { data: providers },
    [`POST ${PROVIDERS}`]: {},
    [`PATCH ${PROVIDERS}/p1`]: {},
    [`PATCH ${PROVIDERS}/p2`]: {},
    [`DELETE ${PROVIDERS}/p1`]: {},
    ...extra,
  });
}
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => fireEvent.submit(button('Save provider').closest('form')!);
const add = async () => fireEvent.click((await screen.findAllByRole('button', { name: /Add provider/i }))[0]);
const edit = async (name: string) => {
  const section = (await screen.findByRole('heading', { name })).closest('section')!;
  fireEvent.click(within(section).getByRole('button', { name: 'Edit' }));
};

describe('Single sign-on providers', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('creates an OpenID Connect provider', async () => {
    const server = backend([]);
    renderPage(<SsoPage />);
    await add();
    type('Display name', ' Okta ');
    type('Issuer URL', 'https://id.x.test');
    type('Client ID', 'abc');
    type('Client secret', 'shh');
    fireEvent.click(screen.getByLabelText(/Create accounts/));
    save();
    await waitFor(() => expect(screen.queryByText('New identity provider')).not.toBeInTheDocument());
    expect(server.sent('POST', PROVIDERS)[0].body).toEqual({
      providerType: 'oidc', name: 'Okta', enabled: true, autoCreateUsers: true,
      configuration: { issuer: 'https://id.x.test', clientID: 'abc', clientSecret: 'shh' },
    });
  });

  it('creates a SAML provider with a default email attribute', async () => {
    const server = backend([]);
    renderPage(<SsoPage />);
    await add();
    type('Issuer URL', 'discarded-on-protocol-change');
    type('Protocol', 'saml');
    type('Display name', 'ADFS');
    type('Identity provider entity ID', 'urn:x');
    type('Sign-in URL', 'https://adfs.x.test');
    type('Email attribute', ' ');
    type(/Signing certificate/, 'PEM');
    fireEvent.click(screen.getByRole('checkbox', { name: /Enable/ }));
    save();
    await waitFor(() => expect(server.sent('POST', PROVIDERS)).toHaveLength(1));
    expect(server.sent('POST', PROVIDERS)[0].body).toEqual({
      providerType: 'saml', name: 'ADFS', enabled: false, autoCreateUsers: false,
      configuration: { idpIssuer: 'urn:x', entryPoint: 'https://adfs.x.test', emailAttribute: 'email', cert: 'PEM' },
    });
  });

  it('closes without a request when nothing changed', async () => {
    const server = backend([oidc]);
    renderPage(<SsoPage />);
    await edit('Okta');
    expect(screen.getByLabelText('Replace client secret')).not.toBeRequired();
    expect(screen.getByLabelText('Protocol')).toBeDisabled();
    save();
    await waitFor(() => expect(screen.queryByText('Edit identity provider')).not.toBeInTheDocument());
    expect(server.sent('PATCH', `${PROVIDERS}/p1`)).toHaveLength(0);
  });

  it('sends only what changed, against the revision being edited', async () => {
    const server = backend([oidc]);
    renderPage(<SsoPage />);
    await edit('Okta');
    type('Display name', 'Okta EU');
    save();
    await waitFor(() => expect(server.sent('PATCH', `${PROVIDERS}/p1`)).toHaveLength(1));
    expect(server.sent('PATCH', `${PROVIDERS}/p1`)[0].body).toEqual({ name: 'Okta EU', expectedRevision: '1' });
  });

  it('on a conflict asks which value to keep before saving again', async () => {
    const server = backend([oidc], { [`PATCH ${PROVIDERS}/p1`]: refuse('stale', 409) });
    renderPage(<SsoPage />);
    await edit('Okta');
    type('Display name', 'Mine');
    type('Replace client secret', 'new-secret');
    server.routes[`GET ${PROVIDERS}`] = { data: [{ ...oidc, name: 'Theirs', revision: '2' }] };
    save();
    expect(await screen.findByText('Choose which changes to save')).toBeInTheDocument();
    expect(screen.getByText('Theirs', { selector: 'dd' })).toBeInTheDocument();
    expect(screen.getByText(/saved credential is hidden/)).toBeInTheDocument();
    expect(button('Save provider')).toBeDisabled();
    fireEvent.click(button('Use latest display name'));
    expect(screen.getByLabelText('Display name')).toHaveValue('Theirs');
    fireEvent.click(button('Keep my client secret'));
    server.routes[`PATCH ${PROVIDERS}/p1`] = {};
    save();
    await waitFor(() => expect(server.sent('PATCH', `${PROVIDERS}/p1`)).toHaveLength(2));
    expect(server.sent('PATCH', `${PROVIDERS}/p1`)[1].body).toEqual({
      configuration: { clientSecret: 'new-secret' }, expectedRevision: '2',
    });
  });

  it('keeps the draft when no current version can be read', async () => {
    const server = backend([saml]);
    renderPage(<SsoPage />);
    await edit('ADFS');
    type('Display name', 'Changed');
    save();
    expect(await screen.findByRole('status')).toHaveTextContent('current version of this provider is unavailable');
    expect(screen.getByLabelText('Display name')).toHaveValue('Changed');
    expect(server.sent('PATCH', `${PROVIDERS}/p2`)).toHaveLength(0);
    fireEvent.click(button('Cancel'));
    expect(screen.queryByText('Edit identity provider')).not.toBeInTheDocument();
  });

  it('shows why saving was refused', async () => {
    backend([oidc], { [`PATCH ${PROVIDERS}/p1`]: refuse('Issuer is not trusted') });
    renderPage(<SsoPage />);
    await edit('Okta');
    type('Issuer URL', 'https://evil.test');
    save();
    expect(await screen.findByRole('alert')).toHaveTextContent('Issuer is not trusted');
  });

  it('lists providers with the addresses to give the identity provider', async () => {
    backend([{ ...oidc, callbackUrl: 'https://app.test/cb' }, saml]);
    renderPage(<SsoPage />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading identity providers');
    expect(await screen.findByText('OpenID Connect · Enabled')).toBeInTheDocument();
    expect(screen.getByText('SAML 2.0 · Disabled')).toBeInTheDocument();
    expect(screen.getByText('https://app.test/cb')).toBeInTheDocument();
  });

  it('removes a provider only after confirmation, and shows a refusal', async () => {
    const server = backend([oidc], { [`DELETE ${PROVIDERS}/p1`]: refuse('Last sign-in method') });
    renderPage(<SsoPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Okta' }));
    fireEvent.click(button('Cancel'));
    expect(screen.queryByText('Remove Okta from this organization?')).not.toBeInTheDocument();
    fireEvent.click(button('Remove Okta'));
    fireEvent.click(button('Remove provider'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Last sign-in method');
    server.routes[`DELETE ${PROVIDERS}/p1`] = {};
    await waitFor(() => expect(button('Remove provider')).toBeEnabled());
    fireEvent.click(button('Remove provider'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove provider' })).not.toBeInTheDocument());
    expect(server.sent('DELETE', `${PROVIDERS}/p1`)).toHaveLength(2);
  });

  it('offers a retry when the providers cannot be listed, then an empty state', async () => {
    const server = backend([], { [`GET ${PROVIDERS}`]: refuse('Directory offline') });
    renderPage(<SsoPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Directory offline');
    server.routes[`GET ${PROVIDERS}`] = { data: [] };
    fireEvent.click(button('Retry'));
    expect(await screen.findByText('No identity providers yet')).toBeInTheDocument();
  });
});
