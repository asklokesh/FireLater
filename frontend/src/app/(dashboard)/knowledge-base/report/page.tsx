'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { getErrorMessage } from '@/lib/api';
import { knowledgeAssistApi, type KnowledgeReport } from '@/lib/knowledge-assist';

const day = (date: Date) => date.toISOString().slice(0, 10);

export default function KnowledgeReportPage() {
  const [from, setFrom] = useState(() => day(new Date(Date.now() - 29 * 86_400_000)));
  const [to, setTo] = useState(() => day(new Date()));
  const [result, setResult] = useState<{ range: string; report?: KnowledgeReport; error?: string }>({ range: '' });
  const range = `${from}/${to}`;
  const invalid = !from || !to || from > to;
  const { report, error } = result.range === range ? result : { report: undefined, error: undefined };

  useEffect(() => {
    if (!from || !to || from > to) return;
    let current = true;
    const loaded = `${from}/${to}`;
    knowledgeAssistApi.report(from, to)
      .then(next => { if (current) setResult({ range: loaded, report: next }); })
      .catch(failure => { if (current) setResult({ range: loaded, error: getErrorMessage(failure) }); });
    return () => { current = false; };
  }, [from, to]);

  const dateField = (label: string, value: string, onChange: (value: string) => void) => (
    <label className="text-sm text-secondary">
      <span className="mb-1 block font-medium">{label}</span>
      <input type="date" value={value} onChange={event => onChange(event.target.value)}
        className="rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-foreground" />
    </label>
  );
  const empty = (text: string) => <p className="text-sm text-muted">{text}</p>;

  return (
    <div className="space-y-6">
      <div className="flex items-center space-x-4">
        <Link href="/knowledge-base" aria-label="Back to Knowledge Base" className="text-muted hover:text-secondary">
          <ArrowLeft className="h-5 w-5" />
        </Link>
        <div>
          <h1 className="text-2xl font-bold text-foreground">Knowledge report</h1>
          <p className="mt-1 text-sm text-muted">Which articles prevent tickets, and which searches find nothing.</p>
        </div>
      </div>

      <div className="flex flex-wrap gap-4">
        {dateField('From', from, setFrom)}
        {dateField('To', to, setTo)}
      </div>

      {invalid && <p role="alert" className="text-sm text-error">Choose a start date on or before the end date.</p>}
      {error && <p role="alert" className="text-sm text-error">{error}</p>}
      {!report && !error && !invalid && empty('Loading report…')}

      {report && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <section aria-label="Deflections" className="rounded-xl bg-surface p-6 shadow-sm space-y-3">
            <h2 className="text-lg font-semibold text-foreground">Deflections</h2>
            <p className="text-3xl font-bold text-foreground">{report.deflections.total}</p>
            {empty(`Tickets not raised, by ${report.deflections.users} ${report.deflections.users === 1 ? 'person' : 'people'}.`)}
            <ul className="space-y-2">
              {report.deflections.byArticle.map(article => (
                <li key={article.id} className="flex justify-between gap-3 text-sm">
                  <Link href={`/knowledge-base/${article.id}`} className="text-primary hover:underline">{article.title}</Link>
                  <span className="text-muted">{article.count}</span>
                </li>
              ))}
            </ul>
          </section>

          <section aria-label="Searches with no results" className="rounded-xl bg-surface p-6 shadow-sm space-y-3">
            <h2 className="text-lg font-semibold text-foreground">Searches with no results</h2>
            <p className="text-3xl font-bold text-foreground">{report.zeroResultSearches.total}</p>
            {!report.zeroResultSearches.queries.length && empty('None in these dates.')}
            <ul className="space-y-2">
              {report.zeroResultSearches.queries.map(search => (
                <li key={search.query} className="flex justify-between gap-3 text-sm">
                  <span className="break-all text-secondary">{search.query}</span>
                  <span className="text-muted">{search.count}</span>
                </li>
              ))}
            </ul>
          </section>

          <section aria-label="Most linked articles" className="rounded-xl bg-surface p-6 shadow-sm space-y-3">
            <h2 className="text-lg font-semibold text-foreground">Most linked articles</h2>
            {empty('All current links, whatever the dates above.')}
            <ul className="space-y-2">
              {report.mostLinked.map(article => (
                <li key={article.id} className="text-sm">
                  <Link href={`/knowledge-base/${article.id}`} className="text-primary hover:underline">{article.title}</Link>
                  <p className="text-xs text-muted">Issues: {article.issues} · Problems: {article.problems}</p>
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </div>
  );
}
