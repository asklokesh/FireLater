/**
 * Shared harness for the admin page tests: the real API client runs (interceptors, CSRF header,
 * JSON encoding) against a fake transport, so tests assert the request that would leave the browser.
 * Import this before any page: the auth store reads localStorage as it is created.
 */
import type { ReactElement } from 'react';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { vi } from 'vitest';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/auth';

// Node 26 leaves window.localStorage undefined under happy-dom; give the page one that behaves.
vi.hoisted(() => {
  if (window.localStorage) return;
  const values = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, String(value)),
      removeItem: (key: string) => void values.delete(key),
      clear: () => values.clear(),
    },
  });
});

export interface Call {
  method: string;
  url: string;
  params?: Record<string, unknown>;
  body?: unknown;
}

/** A server refusal. 400 by default so the client does not replay the request. */
export class Refusal {
  constructor(public message: string, public status = 400) {}
}
export const refuse = (message: string, status?: number) => new Refusal(message, status);

/** A rejection that is not an Error, which pages report with their own wording. */
export const garbled = () => () => Promise.reject('garbled');

type Reply = unknown | ((call: Call) => unknown);

export function fakeBackend(routes: Record<string, Reply>) {
  const calls: Call[] = [];
  vi.spyOn(axios, 'get').mockResolvedValue({ data: { csrfToken: 'csrf-test' } });
  api.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    let body: unknown = config.data;
    if (typeof body === 'string') body = JSON.parse(body);
    const call: Call = { method: config.method!.toUpperCase(), url: config.url!, params: config.params, body };
    calls.push(call);
    const key = `${call.method} ${call.url}`;
    let reply: unknown = key in routes ? routes[key] : refuse(`Unhandled ${key}`, 404);
    if (typeof reply === 'function') reply = await (reply as (c: Call) => unknown)(call);
    const response = { data: reply, status: 200, statusText: 'OK', headers: {}, config };
    if (reply instanceof Refusal) {
      throw new AxiosError(reply.message, 'ERR_BAD_REQUEST', config, null, {
        ...response,
        status: reply.status,
        data: { message: reply.message, userMessage: reply.message },
      });
    }
    return response;
  };
  return {
    calls,
    routes,
    sent: (method: string, url: string) => calls.filter((c) => c.method === method && c.url === url),
  };
}

export function renderPage(page: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{page}</QueryClientProvider>);
}

export function signIn(roles: string[] = ['admin'], permissions: string[] = []) {
  useAuthStore.setState({
    user: { id: 'user-1', email: 'ada@example.com', name: 'Ada', tenantSlug: 'acme', roles, permissions } as never,
    isAuthenticated: true,
  });
}

/** The control that sits beside a visible label which is not programmatically associated. */
export function field(label: string | RegExp, index = 0): HTMLInputElement {
  const el = screen.getAllByText(label, { selector: 'label' })[index];
  return el.parentElement!.querySelector('input,select,textarea') as HTMLInputElement;
}

export const button = (name: string | RegExp) => screen.getByRole('button', { name });
