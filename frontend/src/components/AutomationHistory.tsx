'use client';

import { useQuery } from '@tanstack/react-query';
import { RichText } from '@/components/ui/rich-text';
import { api } from '@/lib/api';

interface HistoryEntry {
  id: string;
  reason?: string | null;
  created_at: string;
}

/** What workflow rules did to a record, taken from its status history. */
export function AutomationHistory({ recordType, id }: { recordType: 'changes'; id: string }) {
  const history = useQuery({
    queryKey: ['automation-history', recordType, id],
    queryFn: async (): Promise<HistoryEntry[]> => {
      const body = (await api.get('/v1/' + recordType + '/' + id + '/history')).data;
      const entries = body?.data ?? body;
      return Array.isArray(entries) ? entries.filter((entry) => entry.reason?.startsWith('Workflow rule')) : [];
    },
    enabled: Boolean(id),
  });
  if (history.isError) return <p role="alert">Could not load automated changes.</p>;
  if (!history.data?.length) return null;
  return (
    <section className="rounded-xl border border-border bg-surface p-5" aria-label="Automated changes">
      <h2 className="text-lg font-semibold text-foreground">Automated changes</h2>
      <ol className="mt-4 space-y-4">
        {history.data.map((entry) => (
          <li key={entry.id} className="border-l-2 border-border pl-3">
            <RichText className="text-sm text-foreground" value={entry.reason} />
            <p className="text-xs text-muted">{new Date(entry.created_at).toLocaleString()}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
