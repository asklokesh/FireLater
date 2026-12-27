import { describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LanguageSwitcher } from '@/components/i18n/LanguageSwitcher';
import { activeTranslator, setActiveMessages } from '../active';
import { directionOf, resolveLocale } from '../config';
import { loadMessages } from '../load';
import { englishMessages } from '../messages';
import { parseApiError } from '@/lib/errorMessages';

const setLanguage = vi.hoisted(() => vi.fn().mockResolvedValue({}));
vi.mock('@/lib/api', () => ({ authApi: { setLanguage } }));
vi.mock('@/stores/auth', () => ({ useAuthStore: (select: (state: { isAuthenticated: boolean }) => unknown) => select({ isAuthenticated: true }) }));

describe('locale negotiation', () => {
  it.each([
    [undefined, undefined, 'en', 'en'],
    [undefined, 'de-CH,de;q=0.9,en;q=0.5', 'de', 'de-CH'],
    [undefined, 'en-GB,en;q=0.9', 'en', 'en-GB'],
    [undefined, 'sv-SE,pt-BR;q=0.8', 'pt', 'pt-BR'],
    ['ar', 'en-US', 'ar', 'ar'],
    ['ar', 'ar-EG,en;q=0.5', 'ar', 'ar-EG'],
    ['fr-CA', 'fr-FR', 'fr', 'fr-CA'],
    ['xx', 'zh-Hans-CN', 'zh', 'zh-CN'],
  ])('cookie %s and browser %s give %s (%s)', (cookie, header, language, locale) => {
    expect(resolveLocale(cookie, header)).toEqual({ language, locale });
  });

  it('writes dates and numbers for the region', () => {
    const day = new Date(Date.UTC(2026, 0, 31));
    const format = (header: string) => day.toLocaleDateString(resolveLocale(undefined, header).locale, { timeZone: 'UTC' });
    expect(format('en-US')).toBe('1/31/2026');
    expect(format('en-GB')).toBe('31/01/2026');
    expect(format('de-DE')).toBe('31.1.2026');
    expect((1234.5).toLocaleString(resolveLocale(undefined, 'de-DE').locale)).toBe('1.234,5');
  });

  it('sets the text direction for right-to-left languages only', () => {
    expect([directionOf('ar-EG'), directionOf('he'), directionOf('en-US'), directionOf('ja')]).toEqual(['rtl', 'rtl', 'ltr', 'ltr']);
  });
});

describe('language menu', () => {
  it('offers ten languages, saves the choice and applies it', async () => {
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { configurable: true, value: { reload } });
    render(
      <NextIntlClientProvider locale="es" messages={(await loadMessages('es')) as never}>
        <LanguageSwitcher />
      </NextIntlClientProvider>
    );
    expect(screen.getAllByRole('option')).toHaveLength(10);
    fireEvent.change(screen.getByRole('combobox', { name: 'Idioma' }), { target: { value: 'he' } });
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(setLanguage).toHaveBeenCalledWith('he');
    expect(document.cookie).toContain('NEXT_LOCALE=he');
  });
});

describe('messages outside React', () => {
  it('follow the active language', async () => {
    setActiveMessages('fr', await loadMessages('fr'));
    try {
      expect(parseApiError({ isAxiosError: true }).message).toMatch(/Impossible de joindre le serveur/);
      expect(activeTranslator('portal.status')('issueNew')).toBe('Reçu');
    } finally {
      setActiveMessages('en', englishMessages);
    }
  });
});
