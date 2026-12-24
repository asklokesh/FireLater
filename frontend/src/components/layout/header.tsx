'use client';

import { useTranslations } from 'next-intl';
import { LanguageSwitcher } from '@/components/i18n/LanguageSwitcher';
import type { Translator } from '@/i18n/types';

import { useMemo, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ChevronDown, CircleAlert, GitBranch, Plus, Search, ShoppingBag } from 'lucide-react';
import { WorkspaceBreadcrumbs } from './workspace-breadcrumbs';
import { NotificationsMenu } from './notifications-menu';
import { AppearanceControl } from '@/components/providers/theme-provider';

const makeCreateLinks = (t: Translator) => [
  { label: t('newIssue'), href: '/issues/new', Icon: CircleAlert },
  { label: t('newChange'), href: '/changes/new', Icon: GitBranch },
  { label: t('serviceRequest'), href: '/catalog', Icon: ShoppingBag },
];

export function Header() {
  const t = useTranslations('layout.header');
  const createLinks = useMemo(() => makeCreateLinks(t), [t]);
  const router = useRouter();
  const pathname = usePathname();
  const [query, setQuery] = useState('');
  const [panel, setPanel] = useState<'create' | 'notifications' | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        search.current?.focus();
      }
      if (e.key === 'Escape') setPanel(null);
    }
    function outside(e: PointerEvent) {
      if (!actions.current?.contains(e.target as Node)) setPanel(null);
    }
    window.addEventListener('keydown', keys);
    document.addEventListener('pointerdown', outside);
    return () => {
      window.removeEventListener('keydown', keys);
      document.removeEventListener('pointerdown', outside);
    };
  }, []);
  return (
    
    <header className="workspace-header">
      <WorkspaceBreadcrumbs pathname={pathname} />
      <form className="workspace-search" role="search" onSubmit={(event) => {
        event.preventDefault();
        setPanel(null);
        router.push(query.trim() ? '/search?q=' + encodeURIComponent(query.trim()) : '/search');
      }}>
        <Search size={16} className="shrink-0" />
        <input ref={search} aria-label={t('searchEverything')} type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder={t('searchWorkspace')} />
        <kbd aria-hidden="true">⌘ K</kbd>
      </form>
      <div className="flex items-center gap-1 sm:gap-3" ref={actions}>
        <LanguageSwitcher className="max-sm:[&_select]:max-w-16 max-sm:[&_svg]:hidden" />
        <AppearanceControl className="workspace-appearance" />
        <NotificationsMenu
          open={panel === 'notifications'}
          onToggle={() => setPanel(panel === 'notifications' ? null : 'notifications')}
          onClose={() => setPanel(null)}
          panelClassName="max-sm:!end-[-4.7rem]"
        />
        <div className="relative">
          <button className="workspace-create" aria-expanded={panel === 'create'} onClick={() => setPanel(panel === 'create' ? null : 'create')}>
            <Plus size={15} />{t('create')}<ChevronDown size={13} />
          </button>
          {panel === 'create' &&  <div className="workspace-menu">
            {createLinks.map(({ href, label, Icon }) =>  <Link href={href} key={href} onClick={() => setPanel(null)}><Icon size={15} />{label}</Link>)}
          </div>}
        </div>
      </div>
    </header>
  );
}
