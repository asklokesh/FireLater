import type { useTranslations } from 'next-intl';

/** A translator bound to one namespace, as returned by `useTranslations`. */
export type Translator = ReturnType<typeof useTranslations>;
