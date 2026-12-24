'use client';

import { useLocale, useTranslations } from 'next-intl';

import { FormEvent, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RecordAttachments } from '@/components/RecordAttachments';
import { Button } from '@/components/ui/button';
import { RichText } from '@/components/ui/rich-text';
import { api, getErrorMessage } from '@/lib/api';
import { CLOSED_STATUSES, plainStatus, ticketPath, type TicketType } from '@/lib/portal';

interface Ticket {
  id: string;
  status: string;
  issue_number?: string;
  request_number?: string;
  title?: string;
  catalog_item_name?: string;
  description?: string | null;
  notes?: string | null;
  resolution_notes?: string | null;
  created_at: string;
}
interface Comment { id: string; content: string; user_name?: string | null; created_at: string }

const control = 'w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm text-foreground';

function TicketView({ type, id }: { type: TicketType; id: string }) {
  const locale = useLocale();
  const t = useTranslations('portal.itemsDetail');
  const statusNames = useTranslations('portal.status');
  const client = useQueryClient();
  const path = '/v1' + ticketPath(type, id);
  const key = ['portal', 'ticket', type, id];
  const [reply, setReply] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');

  const ticket = useQuery({
    queryKey: key,
    queryFn: async () => (await api.get<Ticket>(path)).data,
    refetchInterval: 30_000,
  });
  const comments = useQuery({
    queryKey: [...key, 'comments'],
    queryFn: async () => (await api.get<{ data: Comment[] }>(path + '/comments')).data.data,
    refetchInterval: 30_000,
    enabled: ticket.isSuccess,
  });
  const refresh = () => client.invalidateQueries({ queryKey: ['portal'] });

  const send = useMutation({
    mutationFn: async (content: string) => api.post(path + '/comments', { content }),
    onSuccess: () => {
      setReply('');
      return refresh();
    },
  });
  const act = useMutation({
    mutationFn: async (action: 'cancel' | 'reopen') => {
      if (action === 'reopen') return api.post(path + '/reopen');
      // Cancelling an issue closes it; a request records why it was cancelled.
      return type === 'issue'
        ? api.post(path + '/close')
        : api.post(path + '/cancel', { reason: reason.trim() });
    },
    onSuccess: () => {
      setCancelling(false);
      setReason('');
      return refresh();
    },
  });

  if (ticket.isPending) return  <p role="status" className="text-sm text-secondary">{t('loading')}</p>;
  if (ticket.isError) {
    return (
      
      <>
        <p role="alert" className="text-sm text-error">{getErrorMessage(ticket.error)}</p>
        <Link href="/portal/items" className="text-primary underline">{t('backToMyItems')}</Link>
      </>
    );
  }

  const record = ticket.data;
  const closed = CLOSED_STATUSES[type].includes(record.status);
  const title = record.title ?? record.catalog_item_name ?? t('serviceRequest');
  const details = type === 'issue' ? record.description : record.notes;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (reply.trim() && !send.isPending) send.mutate(reply.trim());
  }

  return (
    
    <>
      <header className="space-y-2">
        <p className="text-xs text-muted">
          {t('issuenumberOpened', { issueNumber: record.issue_number ?? record.request_number ?? '' })}{' '}
          <time dateTime={record.created_at}>{new Date(record.created_at).toLocaleString(locale)}</time>
        </p>
        <h1 className="break-words text-2xl font-semibold">{title}</h1>
        <p>
          <span className="rounded-full bg-info-subtle px-3 py-1 text-sm font-medium text-info">
            {plainStatus(type, record.status, statusNames)}
          </span>
        </p>
      </header>

      {details && <RichText className="text-secondary" value={details} />}
      {closed && record.resolution_notes && (
        
        <section className="rounded-xl border border-border bg-success-subtle p-4">
          <h2 className="text-sm font-semibold">{t('howItWasResolved')}</h2>
          <RichText value={record.resolution_notes} />
        </section>
      )}

      <section aria-labelledby="conversation-heading" className="space-y-3">
        <h2 id="conversation-heading" className="text-lg font-semibold">{t('conversation')}</h2>
        {comments.isError &&  <p role="alert" className="text-sm text-error">{getErrorMessage(comments.error)}</p>}
        {comments.data && !comments.data.length &&  <p className="text-sm text-secondary">{t('noRepliesYet')}</p>}
        <ul className="space-y-3">
          {comments.data?.map((comment) => (
            
            <li key={comment.id} className="rounded-xl border border-border bg-surface p-4">
              <p className="mb-1 text-xs text-muted">
                {comment.user_name ?? t('serviceDesk')} ·{' '}
                <time dateTime={comment.created_at}>{new Date(comment.created_at).toLocaleString(locale)}</time>
              </p>
              <RichText value={comment.content} />
            </li>
          ))}
        </ul>
        <form onSubmit={submit} className="space-y-2">
          <label htmlFor="reply" className="block text-sm font-medium text-secondary">{t('yourReply')}</label>
          <textarea
            id="reply"
            rows={3}
            maxLength={10000}
            required
            value={reply}
            onChange={(e) => setReply(e.target.value)}
            className={control}
          />
          {send.isError &&  <p role="alert" className="text-sm text-error">{getErrorMessage(send.error)}</p>}
          <Button type="submit" isLoading={send.isPending} disabled={!reply.trim()}>{t('sendReply')}</Button>
        </form>
      </section>

      <RecordAttachments entityType={type} id={record.id} />

      <section aria-label={t('ticketActions')} className="space-y-3">
        {act.isError &&  <p role="alert" className="text-sm text-error">{getErrorMessage(act.error)}</p>}
        {!closed && !cancelling && (
          
          <Button variant="outline" onClick={() => setCancelling(true)}>{t('cancelThisType', { type })}</Button>
        )}
        {!closed && cancelling && (
          
          <form
            className="space-y-2 rounded-xl border border-border bg-surface p-4"
            onSubmit={(event) => {
              event.preventDefault();
              act.mutate('cancel');
            }}
          >
            <p className="text-sm font-medium">{t('cancelThisType2', { type })}</p>
            {type === 'request' && (
              
              <div>
                <label htmlFor="reason" className="mb-1 block text-sm text-secondary">{t('why')}</label>
                <input
                  id="reason"
                  required
                  maxLength={2000}
                  autoFocus
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className={control}
                />
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="danger" isLoading={act.isPending} autoFocus={type === 'issue'}>
                {t('yesCancelIt')}
              </Button>
              <Button type="button" variant="ghost" onClick={() => setCancelling(false)}>{t('keepIt')}</Button>
            </div>
          </form>
        )}
        {closed && record.status !== 'rejected' && (
          
          <Button variant="outline" isLoading={act.isPending} onClick={() => act.mutate('reopen')}>
            {t('reopen')}
          </Button>
        )}
      </section>
    </>
  );
}

export default function PortalTicketPage() {
  const t = useTranslations('portal.itemsDetail');
  const { type, id } = useParams<{ type: string; id: string }>();
  if (type !== 'issue' && type !== 'request') {
    return  <p role="alert">{t('thisPageDoesNotExist')}</p>;
  }
  return <TicketView key={type + id} type={type} id={id} />;
}
