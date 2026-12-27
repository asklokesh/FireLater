// Page tests run the real hooks and API client; only the HTTP transport is replaced.
// Import this module before the page under test.
import './local-storage';
import { render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import type { ReactElement } from 'react';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/auth';

export interface Call {
  method: string;
  url: string;
  params: Record<string, unknown>;
  // Whatever the page sent; each test asserts its shape.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

export class HttpFailure {
  constructor(readonly status: number, readonly message: string = 'Request failed') {}
}
export const fail = (status: number, message?: string) => new HttpFailure(status, message);
export const never = () => new Promise(() => {});

type Handler = unknown | ((call: Call) => unknown);

/**
 * Routes are keyed "METHOD /v1/path/:id". A value is the response body, or a function of the request.
 * Unlisted reads answer with an empty list and unlisted writes with an empty object.
 */
export function fakeApi(routes: Record<string, Handler> = {}) {
  const calls: Call[] = [];
  const table = new Map(Object.entries(routes));
  const match = (method: string, url: string) => {
    const exact = `${method} ${url}`;
    if (table.has(exact)) return exact;
    return [...table.keys()].find((key) => new RegExp(`^${key.replace(/:[A-Za-z]+/g, '[^/]+')}$`).test(exact));
  };

  const adapter = async (config: InternalAxiosRequestConfig) => {
    const method = (config.method ?? 'get').toUpperCase();
    const [path, query] = (config.url ?? '').replace(/^https?:\/\/[^/]+/, '').split('?');
    let body = config.data;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch { /* not JSON */ }
    }
    const call: Call = {
      method,
      url: path,
      params: { ...Object.fromEntries(new URLSearchParams(query)), ...config.params },
      body,
    };
    const reply = (data: unknown) => ({ data, status: 200, statusText: 'OK', headers: {}, config });
    if (path === '/csrf-token') return reply({ csrfToken: 'csrf' });
    calls.push(call);
    const key = match(method, path);
    const handler = key ? table.get(key) : method === 'GET' ? { data: [] } : {};
    const result = await (typeof handler === 'function' ? handler(call) : handler);
    if (result instanceof HttpFailure) {
      throw new AxiosError(result.message, 'ERR_BAD_REQUEST', config, null, {
        ...reply({ message: result.message }),
        status: result.status,
      });
    }
    return reply(result);
  };
  api.defaults.adapter = adapter;
  axios.defaults.adapter = adapter;

  return {
    calls,
    set(key: string, handler: Handler) { table.set(key, handler); },
    sent: (method: string, url: string) => calls.filter((c) => c.method === method && c.url === url),
    last: (method: string, url: string) => calls.filter((c) => c.method === method && c.url === url).at(-1),
  };
}

export function signIn(roles: string[] = ['admin'], permissions: string[] = []) {
  useAuthStore.setState({
    user: { id: 'me', email: 'me@acme.test', name: 'Me Admin', tenantSlug: 'acme', roles, permissions },
    tenantSlug: 'acme',
    isAuthenticated: true,
    isLoading: false,
    error: null,
    _hasHydrated: true,
  });
}

export function renderPage(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return { client, ...render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>) };
}
