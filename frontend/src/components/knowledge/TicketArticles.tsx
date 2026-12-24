'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { getErrorMessage } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { usePermission } from '@/stores/auth';
import { knowledgeAssistApi, type SuggestedArticle, type TicketKind } from '@/lib/knowledge-assist';

interface Props {
  kind: TicketKind;
  ticketId: string;
  linked: { id: string; title: string }[];
  /** Reload the linked articles, and the comments after a reply. */
  onChanged: () => void;
}

/** The agent's side of a ticket's knowledge: send, remove and suggested articles. */
export function TicketArticles({ kind, ticketId, linked, onChanged }: Props) {
  const canLink = usePermission('kb:update');
  const canComment = usePermission('issues:update');
  const canReply = kind === 'issue' && canComment;
  const [suggested, setSuggested] = useState<SuggestedArticle[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const linkedKey = linked.map(article => article.id).join();

  useEffect(() => {
    if (!canLink) return;
    let current = true;
    knowledgeAssistApi.forTicket(kind, ticketId)
      .then(articles => { if (current) setSuggested(articles); })
      .catch(() => { if (current) setSuggested([]); });
    return () => { current = false; };
  }, [canLink, kind, ticketId, linkedKey]);

  if (!canLink) return null;

  const run = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
      setNotice(done);
    } catch (failure) {
      setError(getErrorMessage(failure));
    } finally {
      // Reload even after a failure: a link may have been made before a reply failed.
      onChanged();
      setBusy(false);
    }
  };

  const reply = (article: { id: string; title: string }) => canReply && (
    <Button type="button" size="sm" variant="outline" disabled={busy} aria-label={`Link and reply: ${article.title}`}
      onClick={() => run(() => knowledgeAssistApi.linkAndReply(article.id, ticketId), 'Reply sent.')}>
      Link and reply
    </Button>
  );
  const unlinked = suggested.filter(article => !linked.some(other => other.id === article.id));

  return (
    <div className="mt-4 space-y-4">
      {error && <p role="alert" className="text-sm text-error">{error}</p>}
      {notice && <p role="status" className="text-sm text-success">{notice}</p>}
      {linked.length > 0 && (
        <ul aria-label="Manage linked articles" className="space-y-2">
          {linked.map(article => (
            <li key={article.id} className="space-y-1">
              <p className="text-xs text-muted">{article.title}</p>
              <div className="flex flex-wrap gap-2">
                {reply(article)}
                <Button type="button" size="sm" variant="ghost" disabled={busy} aria-label={`Remove link: ${article.title}`}
                  onClick={() => run(() => knowledgeAssistApi.unlink(article.id, kind, ticketId), 'Link removed.')}>
                  Remove link
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {unlinked.length > 0 && (
        <section aria-label="Suggested articles" className="border-t border-border pt-3">
          <h3 className="mb-2 text-sm font-semibold text-foreground">Suggested</h3>
          <ul className="space-y-3">
            {unlinked.map(article => (
              <li key={article.id} className="space-y-1">
                <Link href={`/knowledge-base/${article.id}`} className="text-sm font-medium text-primary hover:underline">
                  {article.title}
                </Link>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" disabled={busy} aria-label={`Link: ${article.title}`}
                    onClick={() => run(() => knowledgeAssistApi.link(article.id, kind, ticketId), 'Article linked.')}>
                    Link
                  </Button>
                  {reply(article)}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
