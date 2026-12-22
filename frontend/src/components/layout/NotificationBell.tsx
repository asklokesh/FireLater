'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Bell } from 'lucide-react';
import { notificationsApi } from '@/lib/api';

const REFRESH_MS = 30000;

interface AppNotification {
  id: string;
  title: string;
  body: string | null;
  entity_type: string | null;
  entity_id: string | null;
  read_at: string | null;
  created_at: string;
}

/** Where a notification leads: its ticket, or the list for a bulk summary. */
function target(n: AppNotification): string | null {
  if (n.entity_type !== 'issue' && n.entity_type !== 'request') return null;
  return n.entity_id ? `/${n.entity_type}s/${n.entity_id}` : `/${n.entity_type}s`;
}

export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<AppNotification[]>([]);
  const [unread, setUnread] = useState(0);
  const [failed, setFailed] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const refresh = useCallback(async () => {
    try {
      const [list, count] = await Promise.all([notificationsApi.list(), notificationsApi.getUnreadCount()]);
      setItems(list.data ?? []);
      setUnread(count.count ?? 0);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void refresh(), 0);
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [refresh]);

  // Close on outside click
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  const toggle = () => {
    if (!open) void refresh();
    setOpen(!open);
  };

  const markRead = async (action: () => Promise<unknown>) => {
    try {
      await action();
    } catch {
      setFailed(true);
      return;
    }
    await refresh();
  };

  const select = (n: AppNotification) => {
    setOpen(false);
    if (!n.read_at) void markRead(() => notificationsApi.markRead(n.id));
  };

  return (
    <div ref={ref} className="relative">
      <button
        onClick={toggle}
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
        aria-expanded={open}
        className="relative p-2 rounded-lg text-muted hover:text-secondary hover:bg-surface-hover transition-colors duration-150"
      >
        <Bell className="h-5 w-5" />
        {unread > 0 && (
          <span
            data-testid="unread-dot"
            className="absolute top-1.5 right-1.5 h-2 w-2 bg-error rounded-full ring-2 ring-header"
          />
        )}
      </button>
      {open && (
        <div className="absolute right-0 mt-2 w-80 bg-surface rounded-xl shadow-lg border border-border z-50 overflow-hidden">
          <div className="px-4 py-3 border-b border-border flex items-center justify-between">
            <h3 className="text-sm font-semibold text-foreground">Notifications</h3>
            {unread > 0 && (
              <button
                onClick={() => void markRead(() => notificationsApi.markAllRead())}
                className="text-xs text-primary hover:underline"
              >
                Mark all as read
              </button>
            )}
          </div>
          <div className="max-h-80 overflow-y-auto">
            {failed && (
              <div role="alert" className="px-4 py-2 text-sm text-error">Could not load notifications</div>
            )}
            {!failed && items.length === 0 && (
              <div className="px-4 py-6 text-sm text-muted text-center">No new notifications</div>
            )}
            {items.map((n) => {
              const href = target(n);
              const content = (
                <>
                  <div className={`text-sm text-foreground ${n.read_at ? '' : 'font-semibold'}`}>{n.title}</div>
                  {n.body && <div className="text-xs text-muted line-clamp-2 whitespace-pre-line">{n.body}</div>}
                </>
              );
              const className = 'block w-full text-left px-4 py-2.5 border-b border-border hover:bg-surface-hover';
              return href ? (
                <Link key={n.id} href={href} className={className} onClick={() => select(n)}>
                  {content}
                </Link>
              ) : (
                <button key={n.id} className={className} onClick={() => select(n)}>
                  {content}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
