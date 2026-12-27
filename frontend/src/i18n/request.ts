import { getRequestConfig } from 'next-intl/server';
import { cookies, headers } from 'next/headers';
import { LANGUAGE_COOKIE, resolveLocale } from './config';
import { loadMessages } from './load';

// next-intl without locale routing: the cookie (or the browser) decides, URLs stay the same.
export default getRequestConfig(async () => {
  const cookie = (await cookies()).get(LANGUAGE_COOKIE)?.value;
  const { language, locale } = resolveLocale(cookie, (await headers()).get('accept-language'));
  return { locale, messages: await loadMessages(language) };
});
