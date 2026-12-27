import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { metricsRegistry } from '../../../src/lib/query-monitor/metrics.js';

const read = (path: string) => readFileSync(new URL('../../../../' + path, import.meta.url), 'utf8');

describe('database performance documentation and alerts', () => {
  const guide = read('docs/DATABASE_PERFORMANCE.md');

  it('documents every setting the monitor reads', () => {
    const source = read('backend/src/lib/query-monitor/monitor.ts') + read('backend/src/lib/query-monitor/index-advisor.ts');
    const settings = [...new Set(source.match(/\b(?:DB_[A-Z_]+|LOG_SLOW_QUERIES)\b/g))];
    expect(settings).toContain('DB_SLOW_QUERY_THRESHOLD');
    for (const setting of settings) {
      expect(guide, setting).toContain(setting);
      expect(read('backend/.env.example'), setting).toContain(setting);
    }
  });

  it('alerts on metrics that /metrics exposes', async () => {
    const exposed = await metricsRegistry.metrics();
    const alerts = read('monitoring/prometheus/alerts.yml');
    const used = [...new Set(alerts.match(/firelater_db_\w+/g))];
    expect(used).toEqual(['firelater_db_slow_queries_total', 'firelater_db_query_duration_seconds_bucket']);
    for (const metric of used) expect(exposed, metric).toContain(`# TYPE ${metric.replace(/_bucket$/, '')} `);
    expect(alerts).toContain('alert: SlowDatabaseQueries');
  });
});
