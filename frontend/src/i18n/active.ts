import { createTranslator } from 'next-intl';
import { englishMessages } from './messages';
import type { Translator } from './types';

/**
 * Translator for code that runs outside React (error parsing, assistant replies). It follows the
 * language of the mounted I18nProvider and is English until one mounts. Components use
 * `useTranslations` instead, so that server rendering never depends on this shared value.
 */
let locale = 'en';
let messages: Record<string, unknown> = englishMessages;
const cache = new Map<string, Translator>();

export function setActiveMessages(nextLocale: string, nextMessages: Record<string, unknown>) {
  if (nextLocale === locale && nextMessages === messages) return;
  locale = nextLocale;
  messages = nextMessages;
  cache.clear();
}

export function activeLocale() {
  return locale;
}

export function activeTranslator(namespace: string): Translator {
  let translator = cache.get(namespace);
  if (!translator) {
    translator = createTranslator({ locale, messages, namespace: namespace as never }) as unknown as Translator;
    cache.set(namespace, translator);
  }
  return translator;
}
