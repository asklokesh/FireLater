import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { destinationAfterSignIn, rememberCabInvitation } from '../cab-invitation-return';

const path = '/my-work/cab/88ed11c8-999e-4d98-93f9-66f9268eea99';

describe('signed-out CAB invitations', () => {
  beforeEach(() => {
    const saved = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      setItem: (key: string, value: string) => saved.set(key, value),
      getItem: (key: string) => saved.get(key) ?? null,
      removeItem: (key: string) => saved.delete(key),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('returns to the invitation exactly once', () => {
    rememberCabInvitation(path);
    expect(destinationAfterSignIn()).toBe(path);
    expect(destinationAfterSignIn()).toBe('/dashboard');
  });

  it('expires a pending return and rejects external or unrecognized destinations', () => {
    vi.useFakeTimers();
    rememberCabInvitation(path);
    vi.advanceTimersByTime(31 * 60_000);
    expect(destinationAfterSignIn()).toBe('/dashboard');
    for (const target of [
      'https://example.test' + path,
      '//example.test' + path,
      path + '?next=/admin',
      '/admin',
    ]) {
      rememberCabInvitation(target);
      expect(destinationAfterSignIn()).toBe('/dashboard');
      sessionStorage.setItem(
        'firelater.pendingCabInvitation',
        JSON.stringify({ path: target, expires: Date.now() + 60_000 }),
      );
      expect(destinationAfterSignIn()).toBe('/dashboard');
    }
  });
});
