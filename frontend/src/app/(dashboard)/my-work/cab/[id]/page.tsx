'use client';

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
const statuses: Record<string, string> = {
  scheduled: 'Scheduled',
  in_progress: 'In progress',
  completed: 'Completed',
  cancelled: 'Cancelled',
  withdrawn: 'Invitation withdrawn',
};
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
  if (read.isPending) return <p role="status">Loading invitation…</p>;
  if (!read.data || read.isError)
    return <p role="alert">This invitation is unavailable in the current workspace.</p>;
  const meeting = read.data,
    url = joinUrl(meeting.meetingLink);
  const format = (value: string) =>
    new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <article className="mx-auto max-w-2xl space-y-5">
      <Link href="/my-work" className="text-sm text-primary">
        My work
      </Link>
      <header>
        <p className="text-sm text-secondary">{meeting.number} · Change advisory board</p>
        <h1 className="mt-2 text-3xl font-semibold">{meeting.title}</h1>
      </header>
      <section className="space-y-4 rounded-xl border border-border bg-surface p-5">
        <p className="font-medium">{statuses[meeting.status] || meeting.status}</p>
        <p className="flex items-center gap-2">
          <CalendarDays size={17} aria-hidden />
          {format(meeting.startsAt)}
          {meeting.endsAt && ' to ' + format(meeting.endsAt)}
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
            Join meeting
          </a>
        )}
        {meeting.attendance && <p role="status">Your attendance · {meeting.attendance}</p>}
        {meeting.attendance && meeting.status === 'scheduled' && (
          <div className="flex gap-2">
            <Button
              disabled={respond.isPending || meeting.attendance === 'accepted'}
              onClick={() => respond.mutate('accepted')}
            >
              Accept invitation
            </Button>
            <Button
              variant="outline"
              disabled={respond.isPending || meeting.attendance === 'declined'}
              onClick={() => respond.mutate('declined')}
            >
              Decline
            </Button>
          </div>
        )}
        {respond.isError && (
          <p className="text-error" role="alert">
            Could not update attendance. Try again.
          </p>
        )}
      </section>
    </article>
  );
}
