import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { Pool, PoolClient } from 'pg';
import { logger } from '../../utils/logger.js';
import { queryDuration, queryErrors, slowQueries } from './metrics.js';
import {
  isExplainable, isSafeToAnalyze, normalizeSql, operationOf, redactPlan, tenantSchemaOf, type Operation,
} from './sql.js';

export interface QueryMonitorOptions {
  enabled: boolean;
  slowThresholdMs: number;
  /** Share of queries below the threshold whose plan is captured too (0 to 1). */
  planSampleRate: number;
  /** Least time between two plan captures of the same query. */
  planIntervalMs: number;
}

export interface CapturedPlan {
  capturedAt: string;
  /** true: EXPLAIN ANALYZE ran the query. false: estimated plan only (writes and locking reads). */
  analyzed: boolean;
  /** Duration of the call that triggered the capture. */
  durationMs: number;
  plan: unknown;
}

export interface QueryStats {
  id: string;
  schema: string | null;
  query: string;
  operation: Operation;
  calls: number;
  errors: number;
  slowCalls: number;
  totalMs: number;
  maxMs: number;
  rows: number;
  lastSeen: string;
  plan?: CapturedPlan;
}

const MAX_QUERIES = 5000;
const MAX_PARSED = 2000;
const PLAN_TIMEOUT_MS = 5000;
const MAX_QUERY_TEXT = 4000;

/** Set on a client while it runs the monitor's own statements. */
const UNTRACKED = Symbol('query-monitor-untracked');
const INSTRUMENTED = Symbol('query-monitor-instrumented');

type AnyClient = {
  query: (...args: unknown[]) => unknown;
  [UNTRACKED]?: boolean;
  [INSTRUMENTED]?: boolean;
  /** Where the connection is: outside a transaction, in one, or in one that has changed the schema. */
  transaction?: 'open' | 'changed-schema';
};

interface Parsed { query: string; id: string; operation: Operation; schema: string | null }

function numberFrom(value: string | undefined, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
  const parsed = value === undefined || value.trim() === '' ? NaN : Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.min(parsed, max) : fallback;
}

export function optionsFromEnv(env: NodeJS.ProcessEnv = process.env): QueryMonitorOptions {
  return {
    enabled: env.DB_QUERY_MONITORING !== 'false',
    slowThresholdMs: numberFrom(env.DB_SLOW_QUERY_THRESHOLD, 100),
    planSampleRate: numberFrom(env.DB_QUERY_PLAN_SAMPLE_RATE, 0, 1),
    planIntervalMs: numberFrom(env.DB_QUERY_PLAN_INTERVAL_MS, 300_000),
  };
}

/** Takes the normalized statement: comments are gone, so each statement of a script starts it or follows ";". */
function transactionAfter(current: AnyClient['transaction'], sql: string): AnyClient['transaction'] {
  if (/^(?:begin|start\s+transaction)\b/i.test(sql)) return 'open';
  if (/^(?:commit|end|rollback(?!\s+to\b))\b/i.test(sql)) return undefined;
  return current && /(?:^|;)\s*(?:create|alter|drop|truncate)\b/i.test(sql) ? 'changed-schema' : current;
}

const logsProblems = () => process.env.NODE_ENV === 'production' || process.env.LOG_SLOW_QUERIES === 'true';

export class QueryMonitor {
  readonly since = new Date().toISOString();
  private readonly stats = new Map<string, QueryStats>();
  private readonly parsed = new Map<string, Parsed>();
  private readonly planAttempts = new Map<string, number>();
  private pool?: Pool;
  private capture: Promise<void> | null = null;

  constructor(public options: QueryMonitorOptions = optionsFromEnv()) {}

  /** Every query of the pool, pool.query and checked-out clients alike, goes through client.query. */
  attach(pool: Pool): void {
    this.pool = pool;
    pool.on('connect', (client) => this.instrument(client as unknown as AnyClient));
  }

  instrument(client: AnyClient): void {
    if (client[INSTRUMENTED]) return;
    client[INSTRUMENTED] = true;
    const original = client.query;
    const enabled = () => this.options.enabled;
    const record = this.record.bind(this);
    const parse = this.parse.bind(this);

    client.query = function (this: AnyClient, ...args: unknown[]): unknown {
      const [config, values, callback] = args as [unknown, unknown, unknown];
      const object = typeof config === 'object' && config !== null ? (config as Record<string, unknown>) : undefined;
      const text = typeof config === 'string' ? config : (object?.text as string | undefined);
      // Cursors and streams (anything with submit) report no completion here.
      if (this[UNTRACKED] || !enabled() || typeof text !== 'string' || typeof object?.submit === 'function') {
        return original.apply(this, args);
      }

      this.transaction = transactionAfter(this.transaction, parse(text).query);
      // Another connection cannot see uncommitted tables, so EXPLAIN there would only raise errors.
      const explainable = this.transaction !== 'changed-schema';

      const given = Array.isArray(values) ? values : (object?.values as unknown[] | undefined);
      const params = given ? [...given] : undefined;
      const started = performance.now();
      const finish = (error: unknown, result?: unknown) => {
        // Monitoring must never turn a successful query into a failed one.
        try {
          record(text, params, performance.now() - started, error, result, explainable);
        } catch (err) {
          logger.debug({ err }, 'Query monitoring failed');
        }
      };

      const done = (typeof values === 'function' ? values : typeof callback === 'function' ? callback : object?.callback) as
        ((error: unknown, result: unknown) => void) | undefined;
      if (done) {
        return original.call(this, config, Array.isArray(values) ? values : undefined, (error: unknown, result: unknown) => {
          finish(error, result);
          done(error, result);
        });
      }

      const returned = original.apply(this, args) as Promise<unknown>;
      return returned.then(
        (result) => { finish(undefined, result); return result; },
        (error) => { finish(error); throw error; },
      );
    };
  }

  private parse(text: string): Parsed {
    let entry = this.parsed.get(text);
    if (!entry) {
      const normalized = normalizeSql(text);
      entry = {
        query: normalized.slice(0, MAX_QUERY_TEXT),
        id: createHash('sha1').update(normalized).digest('hex').slice(0, 16),
        operation: operationOf(normalized),
        schema: tenantSchemaOf(normalized),
      };
      if (this.parsed.size >= MAX_PARSED) this.parsed.delete(this.parsed.keys().next().value as string);
      this.parsed.set(text, entry);
    }
    return entry;
  }

  private record(
    text: string, params: unknown[] | undefined, durationMs: number, error: unknown, result: unknown, explainable: boolean,
  ): void {
    const { query, id, operation, schema } = this.parse(text);
    const rowCount = (result as { rowCount?: number | null } | undefined)?.rowCount ?? 0;
    const slow = durationMs > this.options.slowThresholdMs;

    queryDuration.observe({ operation }, durationMs / 1000);
    if (slow) slowQueries.inc({ operation });
    if (error) queryErrors.inc({ operation });

    // Map order is age order: re-inserting on every call leaves the least recently seen query first.
    let entry = this.stats.get(id);
    if (entry) this.stats.delete(id);
    else {
      entry = { id, schema, query, operation, calls: 0, errors: 0, slowCalls: 0, totalMs: 0, maxMs: 0, rows: 0, lastSeen: '' };
      if (this.stats.size >= MAX_QUERIES) {
        const oldest = this.stats.keys().next().value as string;
        this.stats.delete(oldest);
        this.planAttempts.delete(oldest);
      }
    }
    this.stats.set(id, entry);
    entry.calls += 1;
    entry.totalMs += durationMs;
    entry.maxMs = Math.max(entry.maxMs, durationMs);
    entry.rows += rowCount;
    entry.lastSeen = new Date().toISOString();
    if (slow) entry.slowCalls += 1;
    if (error) entry.errors += 1;

    const details = {
      queryId: id,
      duration: Math.round(durationMs * 100) / 100,
      rowCount,
      schema,
      query: query.length > 200 ? query.slice(0, 200) + '...' : query,
    };
    logger.debug(details, 'Database query');
    if (error) {
      // The message and detail of a PostgreSQL error can quote row values; the code cannot.
      if (logsProblems()) logger.error({ ...details, code: (error as { code?: string }).code }, 'Query failed');
      return;
    }
    if (slow && logsProblems()) logger.warn({ ...details, thresholdMs: this.options.slowThresholdMs }, 'Slow query detected');

    if (explainable && (slow || Math.random() < this.options.planSampleRate)) this.schedulePlan(text, params, entry, durationMs);
  }

  private schedulePlan(text: string, params: unknown[] | undefined, entry: QueryStats, durationMs: number): void {
    const pool = this.pool;
    // One capture at a time, and never one that would make application queries wait for a connection.
    if (!pool || this.capture || pool.waitingCount > 0) return;
    if (pool.idleCount === 0 && pool.totalCount >= (pool.options?.max ?? 10)) return;
    const last = this.planAttempts.get(entry.id);
    if (last !== undefined && Date.now() - last < this.options.planIntervalMs) return;
    if (!isExplainable(text)) return;

    this.planAttempts.set(entry.id, Date.now());
    this.capture = this.capturePlan(pool, text, params, entry, durationMs)
      .catch((err) => logger.debug({ queryId: entry.id, code: (err as { code?: string }).code }, 'Query plan capture failed'))
      .finally(() => { this.capture = null; });
  }

  private async capturePlan(pool: Pool, text: string, params: unknown[] | undefined, entry: QueryStats, durationMs: number): Promise<void> {
    const analyzed = isSafeToAnalyze(text);
    const options = analyzed ? 'ANALYZE, BUFFERS, VERBOSE, FORMAT JSON' : 'VERBOSE, FORMAT JSON';
    const result = await this.untracked(pool, async (client) => {
      // READ ONLY makes PostgreSQL refuse any write a function call might attempt during ANALYZE.
      await client.query('BEGIN READ ONLY');
      await client.query(`SET LOCAL statement_timeout = ${PLAN_TIMEOUT_MS}`);
      // The extended protocol accepts exactly one statement.
      const explain = { text: `EXPLAIN (${options}) ${text}`, values: params, queryMode: 'extended' };
      return client.query<{ 'QUERY PLAN': unknown }>(explain as { text: string; values?: unknown[] });
    });

    const plan = redactPlan(result.rows[0]['QUERY PLAN']);
    entry.plan = { capturedAt: new Date().toISOString(), analyzed, durationMs, plan };
    logger.info({
      queryId: entry.id, schema: entry.schema, duration: Math.round(durationMs * 100) / 100,
      analyzed, query: entry.query.slice(0, 200), plan,
    }, 'Query plan captured');
  }

  /** Runs the monitor's own statements on one connection, rolled back and left out of the statistics. */
  async untracked<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    const marked = client as unknown as AnyClient;
    marked[UNTRACKED] = true;
    let broken = false;
    try {
      return await work(client);
    } finally {
      try {
        await client.query('ROLLBACK');
      } catch {
        broken = true;
      }
      marked[UNTRACKED] = false;
      client.release(broken);
    }
  }

  /** Statistics for one tenant schema, or for everything when no schema is given. */
  list(schema?: string): QueryStats[] {
    const all = [...this.stats.values()];
    return schema === undefined ? all : all.filter((entry) => entry.schema === schema);
  }

  /** Resolves when no plan capture is running. */
  async idle(): Promise<void> {
    await this.capture;
  }

  reset(): void {
    this.stats.clear();
    this.planAttempts.clear();
  }
}

export const queryMonitor = new QueryMonitor();
