/** Languages the interface ships in. English is the source and the fallback. */
export const languages = ['en', 'es', 'fr', 'de', 'pt', 'it', 'ja', 'zh', 'ar', 'he'] as const;
export type Language = (typeof languages)[number];
export const defaultLanguage: Language = 'en';

export const languageNames: Record<Language, string> = {
  en: 'English',
  es: 'Español',
  fr: 'Français',
  de: 'Deutsch',
  pt: 'Português',
  it: 'Italiano',
  ja: '日本語',
  zh: '中文',
  ar: 'العربية',
  he: 'עברית',
};

/** The cookie holding the chosen language. Routes carry no locale prefix. */
export const LANGUAGE_COOKIE = 'NEXT_LOCALE';

const rtl: ReadonlySet<string> = new Set(['ar', 'he']);

/** The supported language of a tag such as `pt-BR`, `zh_Hans` or `iw`, if there is one. */
export function languageOf(tag: string | null | undefined): Language | undefined {
  if (!tag) return undefined;
  const base = tag.trim().toLowerCase().split(/[-_]/)[0];
  const code = base === 'iw' ? 'he' : base;
  return languages.find((language) => language === code);
}

export const directionOf = (locale: string): 'ltr' | 'rtl' => (rtl.has(languageOf(locale) ?? '') ? 'rtl' : 'ltr');

const regionOf = (tag: string | undefined) => /^[a-z]{2}[-_](?:[a-z]{4}[-_])?([a-z]{2})\b/i.exec(tag?.trim() ?? '')?.[1]?.toUpperCase();

/** Accept-Language tags, most preferred first. */
function preferredTags(header: string | null | undefined): string[] {
  return (header ?? '')
    .slice(0, 500)
    .split(',')
    .map((part) => {
      const [tag, ...params] = part.split(';');
      const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
      return { tag: tag.trim(), q: q ? Number(q.slice(2)) : 1 };
    })
    .filter((entry) => entry.tag && entry.q > 0)
    .sort((a, b) => b.q - a.q)
    .map((entry) => entry.tag);
}

/**
 * The language comes from the cookie, else from the browser. The region, which only changes how
 * dates and numbers are written, comes from the browser's matching entry (`de-CH`, `en-GB`).
 */
export function resolveLocale(cookie: string | null | undefined, acceptLanguage: string | null | undefined) {
  const tags = preferredTags(acceptLanguage);
  const language = languageOf(cookie) ?? tags.map((tag) => languageOf(tag)).find(Boolean) ?? defaultLanguage;
  const region = regionOf(cookie ?? undefined) ?? tags.filter((tag) => languageOf(tag) === language).map(regionOf).find(Boolean);
  return { language, locale: region ? `${language}-${region}` : language };
}

export function setLanguageCookie(language: string) {
  document.cookie = `${LANGUAGE_COOKIE}=${language}; path=/; max-age=31536000; SameSite=Lax`;
}

export function readLanguageCookie(): string | undefined {
  return new RegExp(`(?:^|;\\s*)${LANGUAGE_COOKIE}=([^;]*)`).exec(document.cookie)?.[1];
}
