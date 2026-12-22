import { api, setAccessToken, setTenantSlug } from './api';
import { useAuthStore } from '@/stores/auth';

export type Protocol = 'saml' | 'oidc';
export interface Provider {
  revision: string;
  id: string;
  name: string;
  providerType: Protocol;
  enabled: boolean;
  autoCreateUsers: boolean;
  hasSecret: boolean;
  configuration: Record<string, string>;
  callbackUrl: string;
  metadataUrl?: string;
  entityId?: string;
}

export async function getSignInOptions(tenant: string) {
  const { data } = await api.get<{ data: Pick<Provider, 'id' | 'name' | 'providerType'>[] }>(
    '/v1/sso/options/' + encodeURIComponent(tenant),
  );
  return data.data;
}

export function signInUrl(tenant: string, id: string) {
  return api.getUri({ url: '/v1/sso/login/' + encodeURIComponent(tenant) + '/' + encodeURIComponent(id) });
}

// Strict Mode and a double mount can share an in-flight single-use cookie exchange.
let pending: Promise<void> | undefined;
export function finishEnterpriseSignIn() {
  if (!pending) {
    pending = api
      .post('/v1/sso/session', {})
      .then(({ data }) => {
        setAccessToken(data.accessToken);
        setTenantSlug(data.tenantSlug);
        useAuthStore.setState({
          isAuthenticated: true,
          isLoading: false,
          error: null,
          tenantSlug: data.tenantSlug,
          user: { ...data.user, tenantSlug: data.tenantSlug },
        });
      })
      .catch((error) => {
        pending = undefined;
        throw error;
      });
  }
  return pending;
}
