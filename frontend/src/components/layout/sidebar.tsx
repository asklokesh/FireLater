'use client';

import { useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';
import { activeTranslator } from '@/i18n/active';

import { useMemo, useEffect, useRef } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Activity, AlertTriangle, AppWindow, Blocks, BookOpen, Boxes, Building2, CalendarClock,
  ChartNoAxesCombined, CheckSquare, ChevronDown, CircleAlert, Cloud, FileCheck2, GitBranch,
  HardDrive, Inbox, ListChecks, KeyRound, LayoutDashboard, Lock, LogOut, Mail, Menu, Network, Phone,
  Plug, ScrollText, Search, Settings, ShieldCheck, ShoppingBag, SlidersHorizontal, Users,
  UserCheck, Workflow, X, type LucideIcon,
} from 'lucide-react';
import { useAuthStore } from '@/stores/auth';
import { FireLaterMark } from './brand';

type NavItem = readonly [name: string, href: string, Icon: LucideIcon];
const makeOperations = (t: Translator): NavItem[] => [
  [t('overview'), '/dashboard', LayoutDashboard], [t('myWork'), '/my-work', ListChecks], [t('issues'), '/issues', CircleAlert],
  [t('problems'), '/problems', AlertTriangle], [t('changes'), '/changes', GitBranch],
  [t('requests'), '/requests', Inbox], [t('onCall'), '/oncall', Phone],
];
const makeResources = (t: Translator): NavItem[] => [
  [t('serviceCatalog'), '/catalog', ShoppingBag], [t('applications'), '/applications', AppWindow],
  [t('assets'), '/assets', HardDrive], [t('cloud'), '/cloud', Cloud],
  [t('knowledgeBase'), '/knowledge-base', BookOpen], [t('reports'), '/reports', ChartNoAxesCombined],
];
const makeAdmin = (t: Translator): NavItem[] => [
  [t('users'), '/admin/users', Users], [t('groups'), '/admin/groups', Network],
  [t('roles'), '/admin/roles', ShieldCheck], [t('slaPolicies'), '/admin/sla', CalendarClock],
  [t('workflows'), '/admin/workflows', Workflow], [t('emailIntegration'), '/admin/email', Mail],
  [t('integrations'), '/admin/integrations', Plug], [t('auditLogs'), '/admin/audit-logs', ScrollText],
  [t('sodPolicies'), '/admin/sod-policies', GitBranch], [t('dataSecurity'), '/admin/data-security', Lock],
  [t('makerChecker'), '/admin/maker-checker', CheckSquare], [t('complianceReports'), '/admin/compliance-reports', FileCheck2],
  [t('recertification'), '/admin/access-recertification', UserCheck], [t('pamGrants'), '/admin/pam', KeyRound],
  [t('enterpriseSignIn'), '/admin/sso', KeyRound], [t('directoryProvisioning'), '/admin/directory', Users], [t('importRecords'), '/admin/import', Inbox], [t('vendorRisk'), '/admin/vendor-risk', Building2], [t('settings'), '/admin/settings', Settings],
];
const makeSecondary = (t: Translator): NavItem[] => [
  [t('search'), '/search', Search], [t('changeCalendar'), '/changes/calendar', CalendarClock],
  [t('changeAdvisoryBoard'), '/changes/cab', Boxes], [t('requestApprovals'), '/requests/approvals', CheckSquare],
  [t('searchAnalytics'), '/search/analytics', Activity],
];

export function routeTitle(pathname: string, t: Translator = activeTranslator('layout.sidebar')) {
  return [...makeSecondary(t), ...makeAdmin(t), ...makeOperations(t), ...makeResources(t)]
    .find(([, href]) => pathname === href || pathname.startsWith(href + '/'))?.[0] ?? t('workspace');
}

function Navigation({ onClose }: { onClose?: () => void }) {
  const t = useTranslations('layout.sidebar');
  const operations = useMemo(() => makeOperations(t), [t]);
  const resources = useMemo(() => makeResources(t), [t]);
  const admin = useMemo(() => makeAdmin(t), [t]);
  const secondary = useMemo(() => makeSecondary(t), [t]);
  const pathname = usePathname();
  const { user, logout } = useAuthStore();
  const initials = user?.name?.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || 'U';
  const workspace = user?.tenantSlug?.replace(/[-_]/g, ' ') || t('serviceOperations');

  function links(items: NavItem[]) {
    return items.map(([name, href, Icon]) => (
      
      <Link key={href} href={href} prefetch={false} className="workspace-navlink" onClick={onClose}
        aria-current={pathname === href || pathname.startsWith(href + '/') ? 'page' : undefined}>
        <Icon aria-hidden="true" />{name}
      </Link>
    ));
  }

  return (
    
    <aside className="workspace-sidebar" aria-label={t('workspaceNavigation')}>
      <div className="workspace-brand">
        <Link href="/dashboard" onClick={onClose} className="flex items-center gap-2" aria-label={t('firelaterOverview')}>
          <FireLaterMark />FireLater
        </Link>
        {onClose &&  <button onClick={onClose} className="workspace-close" aria-label={t('closeNavigation')}><X size={18} /></button>}
      </div>
      <div className="workspace-identity">
        <Building2 size={16} aria-hidden="true" />
        <div className="min-w-0"><strong className="capitalize">{workspace}</strong><small>{t('operationsWorkspace')}</small></div>
      </div>
      <nav className="workspace-nav" aria-label={t('main')}>
        <p className="workspace-group">{t('operations')}</p>{links(operations)}
        <p className="workspace-group">{t('resources')}</p>{links(resources)}
        <div className="mt-3 border-t border-[#304a59] pt-2">
          <details open={secondary.slice(1).some(([, href]) => pathname === href)}>
            <summary><Blocks size={15} />{t('moreTools')}<ChevronDown size={14} className="ms-auto" /></summary>
            {links(secondary)}
          </details>
          {user?.roles?.includes('admin') &&  <details open={pathname.startsWith('/admin/')}>
            <summary><SlidersHorizontal size={15} />{t('administration')}<ChevronDown size={14} className="ms-auto" /></summary>
            {links(admin)}
          </details>}
        </div>
      </nav>
      <div className="workspace-account">
        <span className="workspace-avatar">{initials}</span>
        <div className="min-w-0"><strong>{user?.name}</strong><small>{user?.email}</small></div>
        <button title={t('signOut')} aria-label={t('signOut')} className="workspace-signout" onClick={() => logout()}><LogOut size={15} /></button>
      </div>
    </aside>
  );
}

export function Sidebar({ className = '' }: { className?: string }) {
  const t = useTranslations('layout.sidebar');
  const drawer = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 961px)');
    const closeOnDesktop = () => { if (desktop.matches) drawer.current?.close(); };
    desktop.addEventListener('change', closeOnDesktop);
    return () => desktop.removeEventListener('change', closeOnDesktop);
  }, []);
  return (
    
    <>
      <button className="workspace-mobile-toggle" aria-label={t('openNavigation')} onClick={() => drawer.current?.showModal()}><Menu size={21} /></button>
      <dialog ref={drawer} className="workspace-drawer" aria-label={t('workspaceMenu')}
        onClick={(e) => { const box = e.currentTarget.getBoundingClientRect();
          if (e.target === drawer.current && (e.clientX > box.right || e.clientX < box.left)) drawer.current.close(); }}>
        <Navigation onClose={() => drawer.current?.close()} />
      </dialog>
      <div className={`workspace-desktop-sidebar ${className}`}><Navigation /></div>
    </>
  );
}
