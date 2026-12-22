import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { api } from '@/lib/api';
import IdentityProvidersPage from '../page';
import type { Provider } from '@/lib/sso';

vi.mock('@/lib/api', () => ({ api: { get: vi.fn(), patch: vi.fn() } }));

const base: Provider = {
  id: 'provider-1',
  revision: '11',
  name: 'Employee login',
  providerType: 'oidc',
  enabled: true,
  autoCreateUsers: false,
  hasSecret: true,
  configuration: { issuer: 'https://id.example.test', clientID: 'workspace-client' },
  callbackUrl: 'https://workspace.example.test/callback',
};

describe('editing a changed identity provider', () => {
  it('protects another admin’s settings and requires a deliberate choice for a hidden credential replacement', async () => {
    const latest = { ...base, revision: '12', name: 'Work account', enabled: false };
    vi.mocked(api.get)
      .mockResolvedValueOnce({ data: { data: [base] } })
      .mockResolvedValue({ data: { data: [latest] } });
    vi.mocked(api.patch)
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 409 } })
      .mockResolvedValue({ data: latest });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <IdentityProvidersPage />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'My account' } });
    fireEvent.change(screen.getByLabelText(/client secret/i), { target: { value: 'test-replacement' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save provider' }));
    await screen.findByRole('heading', { name: 'Choose which changes to save' });
    expect(api.patch).toHaveBeenNthCalledWith(1, '/v1/sso/providers/provider-1', {
      name: 'My account',
      configuration: { clientSecret: 'test-replacement' },
      expectedRevision: '11',
    });
    expect(screen.getByLabelText('Display name')).toHaveValue('My account');
    expect(screen.getByLabelText('Enable sign-in')).not.toBeChecked();
    expect(screen.getByLabelText(/client secret/i, { selector: 'input' })).toHaveAttribute(
      'type',
      'password',
    );
    expect(screen.queryByText('test-replacement')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save provider' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Keep my display name' }));
    fireEvent.click(screen.getByRole('button', { name: 'Use latest client secret' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save provider' }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(2));
    expect(api.patch).toHaveBeenNthCalledWith(2, '/v1/sso/providers/provider-1', {
      name: 'My account',
      expectedRevision: '12',
    });
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Edit identity provider' })).not.toBeInTheDocument(),
    );
    client.clear();
  });
});
