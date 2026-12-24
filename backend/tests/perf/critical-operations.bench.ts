/**
 * Performance baselines for the operations a user waits on. Each one is measured
 * with Vitest's benchmark runner and compared with the median recorded in
 * baseline.json. Run with `python3 scripts/test-local.py performance`.
 *
 * A median may be `tolerance` times its baseline, and never less than `floorMs`,
 * before the run fails. That is wide on purpose: CI hardware differs and a few
 * milliseconds are noise there. It catches a gross regression, not a few percent.
 *
 * After an intended change, re-record with PERF_RECORD=1.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { servicesAvailable, startStack, type Stack } from '../helpers/stack.js';
import { createFactories, PASSWORD, type Actor } from '../helpers/factories.js';
import { sanitizeMarkdown } from '../../src/utils/contentSanitization.js';

vi.unmock('../../src/config/redis.js');

const BASELINE = path.resolve(__dirname, 'baseline.json');
const baseline: { tolerance: number; floorMs: number; medianMs: Record<string, number> } = JSON.parse(readFileSync(BASELINE, 'utf8'));
const measured: Record<string, number> = {};
const RUN = { time: 500, iterations: 20, warmupTime: 0, warmupIterations: 3, throws: true };

function withinBaseline(name: string, medianMs: number) {
  measured[name] = Number(medianMs.toFixed(3));
  if (process.env.PERF_RECORD) return;
  const recorded = baseline.medianMs[name];
  expect(recorded, `no baseline recorded for "${name}"`).toBeGreaterThan(0);
  const budget = Math.max(recorded * baseline.tolerance, baseline.floorMs);
  expect(medianMs, `${name}: median ms against baseline ${recorded}`).toBeLessThanOrEqual(budget);
}

test('sanitizing a long rich-text comment', async ({ bench }) => {
  const content = '## Steps\n\n- restart the <b>service</b>\n<script>x()</script>\n'.repeat(100);
  const result = await bench('sanitize', () => void sanitizeMarkdown(content)).run(RUN);
  withinBaseline('sanitize', result.latency.p50);
});

describe.skipIf(!servicesAvailable)('critical operations', () => {
  let stack: Stack;
  let make: ReturnType<typeof createFactories>;
  let admin: Actor;
  let issueId: string;

  beforeAll(async () => {
    stack = await startStack('perf');
    make = createFactories(stack);
    ({ admin } = await make.tenant('acme'));
    issueId = (await make.issue(admin)).id;
    // A list and a search that have something to skip over, so a lost index shows.
    await stack.sql(
      `INSERT INTO tenant_acme.issues (issue_number, title, status, priority, reporter_id)
       SELECT 'SEED' || n, 'Seeded ticket ' || n, 'new', 'medium', $1 FROM generate_series(1, 5000) n`,
      [admin.id]
    );
    await stack.sql('ANALYZE tenant_acme.issues');
  }, 180_000);

  afterAll(async () => {
    await stack?.close();
    if (process.env.PERF_RECORD) {
      writeFileSync(BASELINE, JSON.stringify({ ...baseline, medianMs: measured }, null, 2) + '\n');
    }
  }, 60_000);

  const operations: Array<[string, () => Promise<unknown>]> = [
    ['login', () => make.ok(null, 'POST', '/auth/login', { tenant: 'acme', email: admin.email, password: PASSWORD })],
    ['create issue', () => make.ok(admin, 'POST', '/issues', { title: 'Benchmark ticket' })],
    ['read issue', () => make.ok(admin, 'GET', `/issues/${issueId}`)],
    ['list issues', () => make.ok(admin, 'GET', '/issues?per_page=50')],
    ['search issues', () => make.ok(admin, 'GET', '/issues?search=ticket%204999')],
    ['add comment', () => make.ok(admin, 'POST', `/issues/${issueId}/comments`, { content: 'Benchmark comment' })],
  ];

  test.for(operations)('%s', { timeout: 60_000 }, async ([name, operation], { bench }) => {
    // Reads are measured without the cache: a slow query hidden behind a cache hit is still slow.
    const uncached = name === 'list issues' || name === 'search issues' || name === 'read issue';
    const result = await bench(
      name,
      { beforeEach: async () => void (uncached && (await stack.flushCache())) },
      async () => void (await operation())
    ).run(RUN);
    withinBaseline(name, result.latency.p50);
  });
});
