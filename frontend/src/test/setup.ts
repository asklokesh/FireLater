import { expect, afterEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import * as matchers from '@testing-library/jest-dom/matchers';

// Extend Vitest's expect with jest-dom matchers
expect.extend(matchers);

// Cleanup after each test
afterEach(() => {
  cleanup();
});

// Components rendered without a NextIntlClientProvider get the English messages, the same text
// they showed before translation. A real provider, when a test adds one, is used unchanged.
vi.mock('next-intl', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next-intl')>();
  const { englishMessages } = await import('@/i18n/messages');
  const translators = new Map<string, unknown>();
  const useTranslations = (namespace?: string) => {
    try {
      return actual.useTranslations(namespace as never);
    } catch {
      const key = namespace ?? '';
      if (!translators.has(key)) {
        translators.set(key, actual.createTranslator({ locale: 'en', messages: englishMessages, namespace: namespace as never }));
      }
      return translators.get(key);
    }
  };
  const useLocale = () => {
    try {
      return actual.useLocale();
    } catch {
      return 'en';
    }
  };
  return { ...actual, useTranslations, useLocale };
});

// Mock Next.js router
vi.mock('next/navigation', () => ({
  useRouter() {
    return {
      push: vi.fn(),
      replace: vi.fn(),
      prefetch: vi.fn(),
      back: vi.fn(),
      pathname: '/',
      query: {},
      asPath: '/',
    };
  },
  usePathname() {
    return '/';
  },
  useSearchParams() {
    return new URLSearchParams();
  },
}));

// Mock window.matchMedia
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});
