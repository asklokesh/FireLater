'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Bell, CheckCheck, ChevronDown, CircleAlert, GitBranch, Plus, Search, ShoppingBag } from 'lucide-react';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { notificationsApi } from '@/lib/api';
import { WorkspaceBreadcrumbs } from './workspace-breadcrumbs';
import { AppearanceControl } from '@/components/providers/theme-provider';

interface Notice { id: string; title: string; body?: string; read_at?: string; entity_type?: string; entity_id?: string; event_type?: string; }
const createLinks = [
  { label: 'New issue', href: '/issues/new', Icon: CircleAlert },
  { label: 'New change', href: '/changes/new', Icon: GitBranch },
  { label: 'Service request', href: '/catalog', Icon: ShoppingBag },
];

export function Header() {
  const router = useRouter();
  const pathname = usePathname();
  const client = useQueryClient();
  const [query, setQuery] = useState('');
  const [panel, setPanel] = useState<'create' | 'notifications' | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const count = useQuery({ queryKey: ['notifications', 'unread-count'], queryFn: notificationsApi.getUnreadCount, refetchInterval: 60_000 });
  const notices = useQuery({ queryKey: ['notifications', 'latest'], queryFn: () => notificationsApi.list(), enabled: panel === 'notifications' });
  const mark = useMutation({
    mutationFn: notificationsApi.markAllRead,
    onSuccess: () => client.invalidateQueries({ queryKey: ['notifications'] }),
  });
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
  const noticeList: Notice[] = notices.data?.data ?? [];
  return (
    <header className="workspace-header">
      <WorkspaceBreadcrumbs pathname={pathname} />
      <form className="workspace-search" role="search" onSubmit={(event) => {
        event.preventDefault();
        setPanel(null);
        router.push(query.trim() ? '/search?q=' + encodeURIComponent(query.trim()) : '/search');
      }}>
        <Search size={16} className="shrink-0" />
        <input ref={search} aria-label="Search everything" type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search workspace" />
        <kbd aria-hidden="true">⌘ K</kbd>
      </form>
      <div className="flex items-center gap-1 sm:gap-3" ref={actions}>
        <AppearanceControl className="workspace-appearance" />
        <div className="relative">
          <button className="workspace-icon-button relative" title="Notifications" aria-label="Notifications" aria-expanded={panel === 'notifications'}
            onClick={() => setPanel(panel === 'notifications' ? null : 'notifications')}>
            <Bell size={18} />
            {Number(count.data?.count) > 0 && <span className="absolute top-1 right-1 rounded-full bg-error ring-2 ring-white size-2" />}
          </button>
          {panel === 'notifications' && <section aria-label="Notifications" className="workspace-menu !w-[min(18rem,83vw)] max-sm:!right-[-4.7rem] !p-3">
            <div className="flex items-center justify-between pb-2 border-b border-border">
              <h2 className="font-semibold text-sm">Notifications</h2>
              {Number(count.data?.count) > 0 && <button aria-label="Mark all notifications read" title="Mark all read" onClick={() => mark.mutate()} disabled={mark.isPending} className="workspace-icon-button"><CheckCheck size={16} /></button>}
            </div>
            {mark.isError && <p role="alert" className="text-xs text-error py-2">Could not mark notifications read.</p>}
            {notices.isLoading || notices.isError || !noticeList.length ?
              <p className="text-sm text-secondary py-4">{notices.isLoading ? 'Loading notifications…' : notices.isError ? 'Could not load notifications.' : 'No notifications yet.'}</p> :
              <ul className="divide-y divide-border max-h-72 overflow-y-auto">{noticeList.map(item =>
                <li className="py-2" key={item.id}><p className={`text-sm ${item.read_at ? '' : 'font-semibold'}`}>{item.title}</p>
                  {item.body && <p className="text-xs text-secondary">{item.body}</p>}
                  {item.event_type === 'cab.invitation' && item.entity_type === 'cab_meeting' && /^[a-f0-9-]{36}$/i.test(item.entity_id || '') &&
                    <Link className="text-xs font-semibold text-primary" href={'/my-work/cab/'+item.entity_id} onClick={() => setPanel(null)}>View invitation</Link>}</li>
              )}</ul>}
          </section>}
        </div>
        <div className="relative">
          <button className="workspace-create" aria-expanded={panel === 'create'} onClick={() => setPanel(panel === 'create' ? null : 'create')}>
            <Plus size={15} />Create<ChevronDown size={13} />
          </button>
          {panel === 'create' && <div className="workspace-menu">
            {createLinks.map(({ href, label, Icon }) => <Link href={href} key={href} onClick={() => setPanel(null)}><Icon size={15} />{label}</Link>)}
          </div>}
        </div>
      </div>
    </header>
  );
}
