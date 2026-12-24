'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Activity, AlertTriangle, AppWindow, Blocks, BookOpen, Boxes, Building2, CalendarClock,
  ChartNoAxesCombined, CheckSquare, ChevronDown, CircleAlert, Cloud, FileCheck2, GitBranch,
  HardDrive, Inbox, ListChecks, KeyRound, LayoutDashboard, Lock, LogOut, Mail, Menu, Network, Phone,
  Plug, ScrollText, Search, Settings, ShieldCheck, ShoppingBag, SlidersHorizontal, Users,
  UserCheck, Workflow, X, Gauge, type LucideIcon,
} from 'lucide-react';
import { useAuthStore } from '@/stores/auth';
import { FireLaterMark } from './brand';

type NavItem = readonly [name: string, href: string, Icon: LucideIcon];
const operations: NavItem[] = [
  ['Overview', '/dashboard', LayoutDashboard], ['My work', '/my-work', ListChecks], ['Issues', '/issues', CircleAlert],
  ['Problems', '/problems', AlertTriangle], ['Changes', '/changes', GitBranch],
  ['Requests', '/requests', Inbox], ['On-call', '/oncall', Phone],
];
const resources: NavItem[] = [
  ['Service catalog', '/catalog', ShoppingBag], ['Applications', '/applications', AppWindow],
  ['Assets', '/assets', HardDrive], ['Cloud', '/cloud', Cloud],
  ['Knowledge base', '/knowledge-base', BookOpen], ['Reports', '/reports', ChartNoAxesCombined],
];
const admin: NavItem[] = [
  ['Users', '/admin/users', Users], ['Groups', '/admin/groups', Network],
  ['Roles', '/admin/roles', ShieldCheck], ['SLA policies', '/admin/sla', CalendarClock],
  ['Workflows', '/admin/workflows', Workflow], ['Email integration', '/admin/email', Mail],
  ['Integrations', '/admin/integrations', Plug], ['Audit logs', '/admin/audit-logs', ScrollText],
  ['SoD policies', '/admin/sod-policies', GitBranch], ['Data security', '/admin/data-security', Lock],
  ['Maker-checker', '/admin/maker-checker', CheckSquare], ['Compliance reports', '/admin/compliance-reports', FileCheck2],
  ['Recertification', '/admin/access-recertification', UserCheck], ['PAM grants', '/admin/pam', KeyRound],
  ['Enterprise sign-in', '/admin/sso', KeyRound], ['Directory provisioning', '/admin/directory', Users], ['Import records', '/admin/import', Inbox], ['Vendor risk', '/admin/vendor-risk', Building2], ['Query performance', '/admin/query-performance', Gauge], ['Settings', '/admin/settings', Settings],
];
const secondary: NavItem[] = [
  ['Search', '/search', Search], ['Change calendar', '/changes/calendar', CalendarClock],
  ['Change advisory board', '/changes/cab', Boxes], ['Request approvals', '/requests/approvals', CheckSquare],
  ['Search analytics', '/search/analytics', Activity],
];

export function routeTitle(pathname: string) {
  return [...secondary, ...admin, ...operations, ...resources]
    .find(([, href]) => pathname === href || pathname.startsWith(href + '/'))?.[0] ?? 'Workspace';
}

function Navigation({ onClose }: { onClose?: () => void }) {
  const pathname = usePathname();
  const { user, logout } = useAuthStore();
  const initials = user?.name?.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || 'U';
  const workspace = user?.tenantSlug?.replace(/[-_]/g, ' ') || 'Service operations';

  function links(items: NavItem[]) {
    return items.map(([name, href, Icon]) => (
      <Link key={href} href={href} prefetch={false} className="workspace-navlink" onClick={onClose}
        aria-current={pathname === href || pathname.startsWith(href + '/') ? 'page' : undefined}>
        <Icon aria-hidden="true" />{name}
      </Link>
    ));
  }

  return (
    <aside className="workspace-sidebar" aria-label="Workspace navigation">
      <div className="workspace-brand">
        <Link href="/dashboard" onClick={onClose} className="flex items-center gap-2" aria-label="FireLater overview">
          <FireLaterMark />FireLater
        </Link>
        {onClose && <button onClick={onClose} className="workspace-close" aria-label="Close navigation"><X size={18} /></button>}
      </div>
      <div className="workspace-identity">
        <Building2 size={16} aria-hidden="true" />
        <div className="min-w-0"><strong className="capitalize">{workspace}</strong><small>Operations workspace</small></div>
      </div>
      <nav className="workspace-nav" aria-label="Main">
        <p className="workspace-group">Operations</p>{links(operations)}
        <p className="workspace-group">Resources</p>{links(resources)}
        <div className="mt-3 border-t border-[#304a59] pt-2">
          <details open={secondary.slice(1).some(([, href]) => pathname === href)}>
            <summary><Blocks size={15} />More tools<ChevronDown size={14} className="ml-auto" /></summary>
            {links(secondary)}
          </details>
          {user?.roles?.includes('admin') && <details open={pathname.startsWith('/admin/')}>
            <summary><SlidersHorizontal size={15} />Administration<ChevronDown size={14} className="ml-auto" /></summary>
            {links(admin)}
          </details>}
        </div>
      </nav>
      <div className="workspace-account">
        <span className="workspace-avatar">{initials}</span>
        <div className="min-w-0"><strong>{user?.name}</strong><small>{user?.email}</small></div>
        <button title="Sign out" aria-label="Sign out" className="workspace-signout" onClick={() => logout()}><LogOut size={15} /></button>
      </div>
    </aside>
  );
}

export function Sidebar({ className = '' }: { className?: string }) {
  const drawer = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 961px)');
    const closeOnDesktop = () => { if (desktop.matches) drawer.current?.close(); };
    desktop.addEventListener('change', closeOnDesktop);
    return () => desktop.removeEventListener('change', closeOnDesktop);
  }, []);
  return (
    <>
      <button className="workspace-mobile-toggle" aria-label="Open navigation" onClick={() => drawer.current?.showModal()}><Menu size={21} /></button>
      <dialog ref={drawer} className="workspace-drawer" aria-label="Workspace menu"
        onClick={(e) => { if (e.target === drawer.current && e.clientX > e.currentTarget.getBoundingClientRect().right) drawer.current.close(); }}>
        <Navigation onClose={() => drawer.current?.close()} />
      </dialog>
      <div className={`workspace-desktop-sidebar ${className}`}><Navigation /></div>
    </>
  );
}
