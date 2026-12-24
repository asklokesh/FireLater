'use client';

import { useTranslations } from 'next-intl';

import Link from 'next/link';
import { Bell, CheckCheck } from 'lucide-react';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { notificationsApi } from '@/lib/api';

interface Notice { id: string; title: string; body?: string; read_at?: string; entity_type?: string; entity_id?: string; event_type?: string; }

/** The notification bell and its panel, shared by the workspace and the portal. */
export function NotificationsMenu({ open, onToggle, onClose, panelClassName = '' }: {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  panelClassName?: string;
}) {
  const t = useTranslations('layout.notificationsMenu');
  const client = useQueryClient();
  const count = useQuery({ queryKey: ['notifications', 'unread-count'], queryFn: notificationsApi.getUnreadCount, refetchInterval: 60_000 });
  const notices = useQuery({ queryKey: ['notifications', 'latest'], queryFn: () => notificationsApi.list(), enabled: open });
  const mark = useMutation({
    mutationFn: notificationsApi.markAllRead,
    onSuccess: () => client.invalidateQueries({ queryKey: ['notifications'] }),
  });
  const noticeList: Notice[] = notices.data?.data ?? [];
  return (
    
    <div className="relative">
      <button type="button" className="workspace-icon-button relative" title={t('notifications')} aria-label={t('notifications')} aria-expanded={open}
        onClick={onToggle}>
        <Bell size={18} />
        {Number(count.data?.count) > 0 && <span className="absolute top-1 end-1 rounded-full bg-error ring-2 ring-white size-2" />}
      </button>
      {open &&  <section aria-label={t('notifications')} className={`workspace-menu !w-[min(18rem,83vw)] !p-3 ${panelClassName}`}>
        <div className="flex items-center justify-between pb-2 border-b border-border">
          <h2 className="font-semibold text-sm">{t('notifications')}</h2>
          {Number(count.data?.count) > 0 &&  <button aria-label={t('markAllNotificationsRead')} title={t('markAllRead')} onClick={() => mark.mutate()} disabled={mark.isPending} className="workspace-icon-button"><CheckCheck size={16} /></button>}
        </div>
        {mark.isError &&  <p role="alert" className="text-xs text-error py-2">{t('couldNotMarkNotificationsRead')}</p>}
        {notices.isLoading || notices.isError || !noticeList.length ?
          
          <p className="text-sm text-secondary py-4">{notices.isLoading ? t('loadingNotifications') : notices.isError ? t('couldNotLoadNotifications') : t('noNotificationsYet')}</p> :
          
          <ul className="divide-y divide-border max-h-72 overflow-y-auto">{noticeList.map(item =>
            
            <li className="py-2" key={item.id}><p className={`text-sm ${item.read_at ? '' : 'font-semibold'}`}>{item.title}</p>
              {item.body &&  <p className="text-xs text-secondary">{item.body}</p>}
              {item.event_type === 'cab.invitation' && item.entity_type === 'cab_meeting' && /^[a-f0-9-]{36}$/i.test(item.entity_id || '') &&
                
                <Link className="text-xs font-semibold text-primary" href={'/my-work/cab/'+item.entity_id} onClick={onClose}>{t('viewInvitation')}</Link>}</li>
          )}</ul>}
      </section>}
    </div>
  );
}
