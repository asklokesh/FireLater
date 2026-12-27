import { Counter, Histogram, Registry } from 'prom-client';

// Labelled by statement type only: tenant names and SQL text never leave through /metrics.
export const metricsRegistry = new Registry();

export const queryDuration = new Histogram({
  name: 'firelater_db_query_duration_seconds',
  help: 'Database query execution time',
  labelNames: ['operation'],
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
  registers: [metricsRegistry],
});

export const slowQueries = new Counter({
  name: 'firelater_db_slow_queries_total',
  help: 'Database queries slower than DB_SLOW_QUERY_THRESHOLD',
  labelNames: ['operation'],
  registers: [metricsRegistry],
});

export const queryErrors = new Counter({
  name: 'firelater_db_query_errors_total',
  help: 'Database queries that failed',
  labelNames: ['operation'],
  registers: [metricsRegistry],
});

// A counter that has not been incremented is absent, which would leave the alert rules without a series.
for (const operation of ['select', 'insert', 'update', 'delete', 'other']) {
  slowQueries.inc({ operation }, 0);
  queryErrors.inc({ operation }, 0);
}
