import type { Metadata } from 'next';
import { getLocale, getMessages, getTranslations } from 'next-intl/server';
import { GeistSans } from 'geist/font/sans';
import { GeistMono } from 'geist/font/mono';
import './globals.css';
import { I18nProvider } from '@/components/i18n/I18nProvider';
import { ThemeProvider } from '@/components/providers/theme-provider';
import { directionOf } from '@/i18n/config';
import { QueryProvider } from '@/providers/QueryProvider';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('app.metadata');
  return { title: t('title'), description: t('description') };
}

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const locale = await getLocale();
  const messages = await getMessages();
  return (
    <html lang={locale} dir={directionOf(locale)} suppressHydrationWarning className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: `try{let t=localStorage.getItem('firelater-theme');let d=t==='dark'||(t!=='light'&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.classList.toggle('dark',d);document.documentElement.style.colorScheme=d?'dark':'light'}catch{}` }} />
      </head>
      <body className="antialiased">
        <I18nProvider locale={locale} messages={messages}>
          <ThemeProvider><QueryProvider>{children}</QueryProvider></ThemeProvider>
        </I18nProvider>
      </body>
    </html>
  );
}
