'use client';

import { useLocale, useTranslations } from 'next-intl';
import { languageNames, languageOf, languages, setLanguageCookie } from '@/i18n/config';
import { authApi } from '@/lib/api';
import { useAuthStore } from '@/stores/auth';

export function LanguageSwitcher({ className = '' }: { className?: string }) {
  const t = useTranslations('common.language');
  const current = languageOf(useLocale()) ?? 'en';
  const signedIn = useAuthStore((state) => state.isAuthenticated);

  async function choose(language: string) {
    setLanguageCookie(language);
    if (signedIn) {
      // Saved on the account too, for other devices, API messages and email.
      await authApi.setLanguage(language).catch(() => undefined);
    }
    // A full load renders every component, and the page direction, in the new language.
    window.location.reload();
  }

  return (
    <label className={`inline-flex items-center gap-1 text-sm text-muted ${className}`}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
        <circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" />
      </svg>
      <span className="sr-only">{t('label')}</span>
      <select
        value={current}
        onChange={(event) => void choose(event.target.value)}
        className="max-w-28 rounded-md border border-border bg-surface px-1 py-1 text-sm text-foreground"
      >
        {languages.map((language) => (
          <option key={language} value={language} lang={language}>{languageNames[language]}</option>
        ))}
      </select>
    </label>
  );
}
