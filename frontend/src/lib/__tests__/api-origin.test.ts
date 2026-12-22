import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiOrigin } from '../api-origin';
import { getWebSocketUrl } from '@/hooks/useWebSocket';

afterEach(() => vi.unstubAllEnvs());

describe('published workspace endpoints', () => {
  it('uses the current origin for HTTP and WebSocket by default in the published build', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_API_URL', '');
    expect(apiOrigin()).toBe(window.location.origin);
    expect(getWebSocketUrl()).toBe(window.location.origin.replace(/^http/, 'ws') + '/v1/ws');
  });
  it('accepts same-origin deployment explicitly and honors an intentional separate HTTPS API', () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', '/');
    expect(apiOrigin()).toBe(window.location.origin);
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.example.test/');
    expect(apiOrigin()).toBe('https://api.example.test');
    expect(getWebSocketUrl()).toBe('wss://api.example.test/v1/ws');
  });
});
