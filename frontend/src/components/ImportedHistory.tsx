'use client';

import { useLocale, useTranslations } from 'next-intl';

import { RichText } from '@/components/ui/rich-text';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

interface SourceEvent {
  id: string;
  source: string;
  sourceId: string;
  kind: string;
  field?: string;
  fromValue?: string | number | boolean | null;
  toValue?: string | number | boolean | null;
  body?: string;
  author?: string;
  occurredAt: string;
  internal: boolean;
  restricted?:boolean;
}

export function ImportedHistory({ recordType, id }: { recordType: 'issues' | 'requests' | 'changes'; id: string }) {
  const locale = useLocale();
  const t = useTranslations('shared.importedHistory');
  const history = useQuery({
    queryKey: ['import-history', recordType, id],
    queryFn: async () => (await api.get<{ events: SourceEvent[] }>('/v1/' + recordType + '/' + id + '/import-history')).data.events,
    enabled: Boolean(id),
  });
  if (history.isError) return  <p role="alert">{t('couldNotLoadImportedHistory')}</p>;
  if (!history.data?.length) return null;
  return (
    
    <section data-assistant-private="" className="rounded-xl border border-border bg-surface p-5" aria-label={t('importedHistory')}>
      <h2 className="text-lg font-semibold">{t('importedHistory')}</h2>
      <ol className="mt-4 space-y-4">
        {history.data.map(event => (
          
          <li key={event.id} className="border-s-2 border-border ps-3">
            <p className="font-medium">{event.field || event.kind}{event.restricted ? t('administrators') : event.internal ? t('internal') : ''}</p>
            {(event.fromValue != null || event.toValue != null) &&  <p>{String(event.fromValue ?? t('empty'))} → {String(event.toValue ?? t('empty'))}</p>}
            {event.body && <RichText className="break-words" value={event.body}/>}
            <p className="text-sm text-muted">{event.author || t('unknownAuthor')} · {new Date(event.occurredAt).toLocaleString(locale)} · {event.source} {event.sourceId}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
