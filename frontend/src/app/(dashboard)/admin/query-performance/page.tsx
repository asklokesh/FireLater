'use client';

import { useCallback, useState } from 'react';
import { AlertCircle, Gauge, Loader2, RefreshCw } from 'lucide-react';
import { useAdminLoad } from '../use-admin-load';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';

interface QueryEntry {
  id: string;
  query: string;
  calls: number;
  errors: number;
  slowCalls: number;
  meanMs: number;
  maxMs: number;
  rows: number;
  plan?: { capturedAt: string; analyzed: boolean; plan: unknown };
}

interface Report {
  scope: 'tenant' | 'all';
  since: string;
  monitoring: boolean;
  slowThresholdMs: number;
  summary: { queries: number; calls: number; slowCalls: number; errors: number };
  slowest: QueryEntry[];
  mostFrequent: QueryEntry[];
}

interface Recommendation {
  schema: string;
  table: string;
  columns: string[];
  statement: string;
  reason: string;
  queries: { id: string; query: string; calls: number; meanMs: number }[];
}

const number = (value: number, digits = 0) => value.toLocaleString('en-US', { maximumFractionDigits: digits });

function QueryTable({ title, empty, entries }: { title: string; empty: string; entries: QueryEntry[] }) {
  return (
    <section className="bg-surface rounded-xl shadow-sm p-6 space-y-3">
      <h2 className="text-lg font-semibold text-foreground">{title}</h2>
      {entries.length === 0 ? <p className="text-sm text-muted">{empty}</p> : (
        <div className="overflow-x-auto">
          <table aria-label={title} className="w-full min-w-[40rem] text-sm">
            <thead>
              <tr className="border-b border-border text-left text-muted">
                <th className="py-2 pr-4 font-medium">Query</th>
                {['Calls', 'Mean ms', 'Max ms', 'Slow', 'Errors', 'Rows per call'].map(label => (
                  <th key={label} className="py-2 pl-4 text-right font-medium whitespace-nowrap">{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {entries.map(entry => (
                <tr key={entry.id} className="border-b border-border align-top">
                  <td className="py-2 pr-4 max-w-0 w-full">
                    <details>
                      <summary className="cursor-pointer truncate font-mono text-xs text-foreground">{entry.query}</summary>
                      <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words text-xs text-secondary">{entry.query}</pre>
                      {entry.plan ? (
                        <>
                          <p className="mt-2 text-xs text-muted">
                            {entry.plan.analyzed ? 'Measured plan (EXPLAIN ANALYZE)' : 'Estimated plan (the statement was not run again)'}
                          </p>
                          <pre className="mt-1 max-h-64 overflow-auto text-xs text-secondary">{JSON.stringify(entry.plan.plan, null, 2)}</pre>
                        </>
                      ) : <p className="mt-2 text-xs text-muted">No plan captured.</p>}
                    </details>
                  </td>
                  {[number(entry.calls), number(entry.meanMs, 1), number(entry.maxMs, 1), number(entry.slowCalls), number(entry.errors), number(entry.rows / entry.calls, 1)]
                    .map((value, index) => <td key={index} className="py-2 pl-4 text-right tabular-nums text-foreground">{value}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default function QueryPerformancePage() {
  const [report, setReport] = useState<Report | null>(null);
  const [recommendations, setRecommendations] = useState<Recommendation[]>([]);
  const [error, setError] = useState<string | null>(null);

  const fetchReport = useCallback(() => Promise.all([
    api.get<Report>('/v1/query-performance'),
    api.get<{ recommendations: Recommendation[] }>('/v1/query-performance/index-recommendations'),
  ]), []);
  const { loading, reload } = useAdminLoad(
    fetchReport,
    ([overview, advice]) => {
      setReport(overview.data);
      setRecommendations(advice.data.recommendations);
      setError(null);
    },
    err => setError(err instanceof Error ? err.message : 'Failed to load query performance'),
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <Gauge className="h-8 w-8 text-primary" />
          <div>
            <h1 className="text-2xl font-bold text-foreground">Query performance</h1>
            <p className="mt-1 text-sm text-muted">
              {report
                ? `${report.scope === 'all' ? 'All workspaces' : 'This workspace'}, on the API instance that answered, since ${new Date(report.since).toLocaleString('en-US')}.`
                : 'Database statement timings and index advice.'}
            </p>
          </div>
        </div>
        <Button variant="outline" onClick={reload} disabled={loading}>
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          Refresh
        </Button>
      </div>

      {error && (
        <div role="alert" className="flex items-center gap-2 rounded-xl bg-error-subtle p-4 text-sm text-error">
          <AlertCircle className="h-4 w-4" />{error}
        </div>
      )}

      {report && !report.monitoring && (
        <p className="rounded-xl bg-warning-subtle p-4 text-sm text-warning">
          Query monitoring is turned off on this server (DB_QUERY_MONITORING=false).
        </p>
      )}

      {report && (
        <>
          <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {([
              ['Distinct queries', report.summary.queries],
              ['Calls', report.summary.calls],
              [`Slow calls (over ${number(report.slowThresholdMs)} ms)`, report.summary.slowCalls],
              ['Failed calls', report.summary.errors],
            ] as const).map(([label, value]) => (
              <div key={label} className="bg-surface rounded-xl shadow-sm p-4">
                <dt className="text-sm text-muted">{label}</dt>
                <dd className="mt-1 text-2xl font-semibold text-foreground">{number(value)}</dd>
              </div>
            ))}
          </dl>

          <section className="bg-surface rounded-xl shadow-sm p-6 space-y-3">
            <h2 className="text-lg font-semibold text-foreground">Index recommendations</h2>
            {recommendations.length === 0 ? (
              <p className="text-sm text-muted">No missing index found in the query plans captured so far.</p>
            ) : (
              <>
                <p className="text-sm text-muted">Review each statement before running it. Nothing is applied automatically.</p>
                <ul className="space-y-3">
                  {recommendations.map(item => (
                    <li key={item.statement} className="rounded-xl border border-border p-3">
                      <p className="text-sm font-medium text-foreground">{item.table} ({item.columns.join(', ')})</p>
                      <p className="mt-1 text-sm text-secondary">{item.reason}</p>
                      <pre className="mt-2 overflow-x-auto text-xs text-foreground">{item.statement}</pre>
                      <p className="mt-1 text-xs text-muted">
                        {item.queries.length === 1 ? '1 query' : `${item.queries.length} queries`},{' '}
                        {number(item.queries.reduce((sum, query) => sum + query.calls, 0))} calls
                      </p>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>

          <QueryTable title="Slowest queries" empty="No queries recorded yet." entries={report.slowest} />
          <QueryTable title="Most frequent queries" empty="No queries recorded yet." entries={report.mostFrequent} />
        </>
      )}
    </div>
  );
}
