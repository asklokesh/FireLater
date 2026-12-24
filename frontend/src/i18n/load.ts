import type { Language } from './config';
import { englishMessages } from './messages';

export type Messages = { [key: string]: string | Messages };

/** Translated text over the English source, so a missing translation shows English, not a key. */
export function withFallback(source: Messages, translation: Messages): Messages {
  const merged: Messages = { ...source };
  for (const [key, value] of Object.entries(translation)) {
    const base = source[key];
    if (typeof value === 'string') {
      if (value && typeof base !== 'object') merged[key] = value;
    } else if (typeof base === 'object') {
      merged[key] = withFallback(base, value);
    }
  }
  return merged;
}

export async function loadMessages(language: Language): Promise<Messages> {
  const source = englishMessages as unknown as Messages;
  if (language === 'en') return source;
  const translated = await Promise.all(
    Object.keys(source).map(async (namespace) => {
      const file = await import(`../../messages/${language}/${namespace}.json`);
      return [namespace, file.default as Messages] as const;
    })
  );
  return withFallback(source, Object.fromEntries(translated));
}
