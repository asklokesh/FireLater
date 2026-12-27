import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent, waitFor } from '@testing-library/react';
import QueryPerformancePage from '../page';
import { api } from '@/lib/api';

vi.mock('@/lib/api', () => ({ api: { get: vi.fn() } }));

const entry = {
  id: 'q1', query: 'SELECT * FROM tenant_acme.issues WHERE title = $1', calls: 4, errors: 0, slowCalls: 2,
  meanMs: 612.34, maxMs: 900, rows: 8, plan: { capturedAt: '2026-12-23T00:00:00Z', analyzed: true, plan: [{ 'Node Type': 'Seq Scan' }] },
};
const report = {
  scope: 'tenant', since: '2026-12-23T00:00:00Z', monitoring: true, slowThresholdMs: 500,
  summary: { queries: 1, calls: 4, slowCalls: 2, errors: 0 }, slowest: [entry], mostFrequent: [entry],
};
const recommendation = {
  schema: 'tenant_acme', table: 'issues', columns: ['title'], reason: 'Sequential scan of about 5000 rows.',
  statement: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_issues_title" ON "tenant_acme"."issues" ("title");',
  queries: [{ id: 'q1', query: entry.query, calls: 4, meanMs: 612.34 }],
};
const respond = (overview: unknown, recommendations: unknown[]) => vi.mocked(api.get).mockImplementation(async (url: string) => (
  { data: url.endsWith('index-recommendations') ? { recommendations } : overview }
) as never);

beforeEach(() => { vi.mocked(api.get).mockReset(); });

describe('Query performance page', () => {
  it('shows totals, the slowest and most frequent queries, plans and index advice', async () => {
    respond(report, [recommendation]);
    render(<QueryPerformancePage />);
    const slowest = within(await screen.findByRole('table', { name: 'Slowest queries' }));
    expect(slowest.getAllByText(entry.query).length).toBeGreaterThan(0);
    expect(slowest.getByText('612.3')).toBeInTheDocument();
    expect(slowest.getByText('Measured plan (EXPLAIN ANALYZE)')).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Most frequent queries' })).toBeInTheDocument();
    expect(screen.getByText('Slow calls (over 500 ms)')).toBeInTheDocument();
    expect(screen.getByText(recommendation.statement)).toBeInTheDocument();
  });

  it('says so when there is nothing yet, and reloads on demand', async () => {
    respond({ ...report, summary: { queries: 0, calls: 0, slowCalls: 0, errors: 0 }, slowest: [], mostFrequent: [] }, []);
    render(<QueryPerformancePage />);
    expect(await screen.findByText('No missing index found in the query plans captured so far.')).toBeInTheDocument();
    expect(screen.getAllByText('No queries recorded yet.')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(4));
  });

  it('shows why the report could not be loaded', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('You do not have the required role'));
    render(<QueryPerformancePage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('You do not have the required role');
  });
});
