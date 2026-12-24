'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';
import { useMemo } from 'react';

import { useParams } from 'next/navigation';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, MapPin, Video } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { useAuthStore } from '@/stores/auth';

interface Invitation {
  id: string;
  title: string;
  number: string;
  startsAt: string;
  endsAt?: string;
  status: string;
  location?: string;
  meetingLink?: string;
  attendance?: string;
  role?: string;
}
const makeStatuses = (t: Translator): Record<string, string> => ({
  scheduled: t('scheduled'),
  in_progress: t('inProgress'),
  completed: t('completed'),
  cancelled: t('cancelled'),
  withdrawn: t('invitationWithdrawn'),
});
function joinUrl(value?: string) {
  if (!value) return;
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {
    return;
  }
}

export default function CabInvitationPage() {
  const locale = useLocale();
  const t = useTranslations('myWork.cabDetail');
  const statuses = useMemo(() => makeStatuses(t), [t]);
  const { id } = useParams<{ id: string }>();
  const user = useAuthStore((state) => state.user);
  const client = useQueryClient();
  const key = ['cab-invitation', user?.tenantSlug, user?.id, id];
  const read = useQuery({
    queryKey: key,
    enabled: !!user,
    queryFn: async () =>
      (await api.get<Invitation>('/v1/changes/cab-invitations/' + encodeURIComponent(id))).data,
    retry: false,
  });
  const respond = useMutation({
    mutationFn: async (status: 'accepted' | 'declined') => {
      await api.put(
        '/v1/changes/cab-meetings/' + encodeURIComponent(id) + '/attendees/' + encodeURIComponent(user!.id),
        { status },
      );
    },
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: key }),
        client.invalidateQueries({ queryKey: ['notifications'] }),
      ]);
    },
  });
  if (read.isPending) return  <p role="status">{t('loadingInvitation')}</p>;
  if (!read.data || read.isError)
    return  <p role="alert">{t('thisInvitationIsUnavailableInThe')}</p>;
  const meeting = read.data,
    url = joinUrl(meeting.meetingLink);
  const format = (value: string) =>
    new Date(value).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    
    <article className="mx-auto max-w-2xl space-y-5">
      <Link href="/my-work" className="text-sm text-primary">
        {t('myWork')}
      </Link>
      <header>
        <p className="text-sm text-secondary">{t('numberChangeAdvisoryBoard', { number: meeting.number })}</p>
        <h1 className="mt-2 text-3xl font-semibold">{meeting.title}</h1>
      </header>
      <section className="space-y-4 rounded-xl border border-border bg-surface p-5">
        <p className="font-medium">{statuses[meeting.status] || meeting.status}</p>
        <p className="flex items-center gap-2">
          <CalendarDays size={17} aria-hidden />
          {format(meeting.startsAt)}
          {meeting.endsAt && t('untilDate', { date: format(meeting.endsAt) })}
        </p>
        {meeting.location && (
          
          <p className="flex items-center gap-2">
            <MapPin size={17} aria-hidden />
            {meeting.location}
          </p>
        )}
        {url && (
          
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-2 text-primary"
          >
            <Video size={17} aria-hidden />
            {t('joinMeeting')}
          </a>
        )}
        {meeting.attendance &&  <p role="status">{t('yourAttendanceAttendance', { attendance: meeting.attendance })}</p>}
        {meeting.attendance && meeting.status === 'scheduled' && (
          
          <div className="flex gap-2">
            <Button
              disabled={respond.isPending || meeting.attendance === 'accepted'}
              onClick={() => respond.mutate('accepted')}
            >
              {t('acceptInvitation')}
            </Button>
            <Button
              variant="outline"
              disabled={respond.isPending || meeting.attendance === 'declined'}
              onClick={() => respond.mutate('declined')}
            >
              {t('decline')}
            </Button>
          </div>
        )}
        {respond.isError && (
          
          <p className="text-error" role="alert">
            {t('couldNotUpdateAttendanceTryAgain')}
          </p>
        )}
      </section>
    </article>
  );
}
