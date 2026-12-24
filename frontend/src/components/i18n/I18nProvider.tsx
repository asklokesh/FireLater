'use client';

import { NextIntlClientProvider } from 'next-intl';
import { useEffect, type ReactNode } from 'react';
import { setActiveMessages } from '@/i18n/active';
import { languageOf, readLanguageCookie, setLanguageCookie } from '@/i18n/config';
import { authApi } from '@/lib/api';
import { useAuthStore } from '@/stores/auth';

/**
 * Applies the signed-in user's saved language on a new browser, and saves a choice made before
 * signing in. A failure leaves the current language in place.
 */
function LanguagePreferenceSync({ locale }: { locale: string }) {
  const userId = useAuthStore((state) => (state.isAuthenticated ? state.user?.id : undefined));
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    void (async () => {
      try {
        const saved = languageOf((await authApi.me())?.preferred_language);
        if (cancelled) return;
        const chosen = languageOf(readLanguageCookie());
        if (saved && saved !== languageOf(locale)) {
          setLanguageCookie(saved);
          // Reload only if the browser kept the cookie, so blocked cookies cannot loop.
          if (languageOf(readLanguageCookie()) === saved) window.location.reload();
        } else if (!saved && chosen) {
          await authApi.setLanguage(chosen);
        }
      } catch {
        // The preference is a convenience; the page works without it.
      }
    })();
    return () => { cancelled = true; };
  }, [userId, locale]);
  return null;
}

export function I18nProvider({ locale, messages, children }: {
  locale: string;
  messages: Record<string, unknown>;
  children: ReactNode;
}) {
  // Browser only: the server renders many requests at once and must not share a language.
  if (typeof window !== 'undefined') setActiveMessages(locale, messages);
  return (
    <NextIntlClientProvider locale={locale} messages={messages as never} timeZone="UTC">
      <LanguagePreferenceSync locale={locale} />
      {children}
    </NextIntlClientProvider>
  );
}
