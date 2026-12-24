'use client';

import { useTranslations } from 'next-intl';
import { LanguageSwitcher } from '@/components/i18n/LanguageSwitcher';
import type { Translator } from '@/i18n/types';

import { useMemo, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { LogOut } from 'lucide-react';
import { FireLaterMark } from '@/components/layout/brand';
import { NotificationsMenu } from '@/components/layout/notifications-menu';
import { AppearanceControl } from '@/components/providers/theme-provider';
import { useRequireSession } from '@/hooks/useRequireSession';
import { isPortalUser } from '@/lib/portal';
import { useAuthStore } from '@/stores/auth';

const makeLinks = (t: Translator) => [
  { href: '/portal', label: 'Home' },
  { href: '/portal/items', label: t('myItems') },
  { href: '/portal/report', label: t('reportAnIssue') },
  { href: '/portal/request', label: t('requestSomething') },
];

export default function PortalLayout({ children }: { children: React.ReactNode }) {
  const t = useTranslations('portal.layout');
  const links = useMemo(() => makeLinks(t), [t]);
  const pathname = usePathname();
  const logout = useAuthStore((state) => state.logout);
  const { ready, isAuthenticated, user } = useRequireSession();
  const [notices, setNotices] = useState(false);
  const bell = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!notices) return;
    const keys = (e: KeyboardEvent) => { if (e.key === 'Escape') setNotices(false); };
    const outside = (e: PointerEvent) => { if (!bell.current?.contains(e.target as Node)) setNotices(false); };
    window.addEventListener('keydown', keys);
    document.addEventListener('pointerdown', outside);
    return () => {
      window.removeEventListener('keydown', keys);
      document.removeEventListener('pointerdown', outside);
    };
  }, [notices]);

  if (!ready) {
    return  <p role="status" className="p-8 text-center text-sm text-muted">{t('loading')}</p>;
  }
  if (!isAuthenticated) return null;

  return (
    
    <div className="min-h-dvh bg-background">
      <a href="#portal-main" className="skip-workspace">{t('skipToContent')}</a>
      <header className="border-b border-border bg-surface">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
          <Link href="/portal" className="flex items-center gap-2 text-lg font-semibold">
            <FireLaterMark />
            {t('helpCentre')}
          </Link>
          <div className="ms-auto flex items-center gap-2">
            {!isPortalUser(user) && (
              
              <Link href="/dashboard" className="rounded-md px-2 py-1 text-sm text-primary underline">
                {t('workspace')}
              </Link>
            )}
            <LanguageSwitcher />
            <AppearanceControl className="workspace-appearance" />
            <div ref={bell}>
              <NotificationsMenu open={notices} onToggle={() => setNotices(!notices)} onClose={() => setNotices(false)} />
            </div>
            <button
              type="button"
              onClick={() => logout()}
              className="workspace-icon-button"
              aria-label={t('signOut')}
              title={t('signOutUser', { name: user?.name ?? '' })}
            >
              <LogOut size={17} aria-hidden="true" />
            </button>
          </div>
          <nav aria-label={t('portal')} className="w-full">
            <ul className="flex flex-wrap gap-1">
              {links.map(({ href, label }) => {
                const current = href === '/portal' ? pathname === href : pathname.startsWith(href);
                return (
                  
                  <li key={href}>
                    <Link
                      href={href}
                      aria-current={current ? 'page' : undefined}
                      className={`block rounded-md px-3 py-1.5 text-sm ${
                        current ? 'bg-primary-subtle font-semibold text-primary' : 'text-secondary hover:bg-surface-hover'
                      }`}
                    >
                      {label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
        </div>
      </header>
      <main id="portal-main" tabIndex={-1} className="mx-auto w-full max-w-4xl space-y-6 px-4 py-6">
        {children}
      </main>
    </div>
  );
}
