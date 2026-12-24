import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { isExplainable, isSafeToAnalyze, normalizeSql, operationOf, redactPlan, tenantSchemaOf } from '../../src/lib/query-monitor/sql.js';
import { optionsFromEnv, QueryMonitor } from '../../src/lib/query-monitor/monitor.js';
import { filterColumns, sequentialScans } from '../../src/lib/query-monitor/index-advisor.js';
import { logger } from '../../src/utils/logger.js';

describe('query shapes', () => {
  it('removes literals and comments and folds value lists', () => {
    expect(normalizeSql("SELECT * FROM tenant_a.users u -- by 'mail'\n WHERE email = 'o''brien@x.test' AND age > 42 /* note */"))
      .toBe('SELECT * FROM tenant_a.users u WHERE email = ? AND age > ?');
    expect(normalizeSql("SELECT $$secret$$, E'a\\'b', col2 FROM t1 WHERE id IN ($1, $2, $3)"))
      .toBe('SELECT ?, ?, col2 FROM t1 WHERE id IN ($n)');
    expect(normalizeSql('INSERT INTO t (a,b) VALUES ($1,$2),($3,$4)')).toBe('INSERT INTO t (a,b) VALUES ($n)');
  });

  it('names the operation and the one tenant schema', () => {
    expect(operationOf('WITH x AS (SELECT ?) UPDATE tenant_a.issues i SET status = ?')).toBe('update');
    expect(operationOf('BEGIN')).toBe('other');
    expect(tenantSchemaOf('SELECT * FROM tenant_acme.issues i JOIN tenant_acme.users u ON u.id = i.tenant_id')).toBe('tenant_acme');
    expect(tenantSchemaOf('SELECT * FROM "tenant_acme"."issues"')).toBe('tenant_acme');
    expect(tenantSchemaOf('SELECT * FROM public.tenants WHERE slug = $1')).toBeNull();
    expect(tenantSchemaOf('SELECT * FROM tenant_a.x, tenant_b.x')).toBeNull();
  });

  it('allows EXPLAIN ANALYZE for plain reads only, and EXPLAIN for one statement only', () => {
    expect(isSafeToAnalyze('SELECT updated_at FROM t WHERE note = $1')).toBe(true);
    expect(isSafeToAnalyze("SELECT * FROM t WHERE note = 'please delete'")).toBe(true);
    for (const sql of [
      'UPDATE t SET a = 1', 'DELETE FROM t', 'SELECT * FROM t FOR UPDATE', 'SELECT * FROM t FOR NO KEY UPDATE',
      'SELECT pg_advisory_lock($1)', "SELECT nextval('s')", 'SELECT next_id($1)', 'SELECT * INTO copy FROM t',
      'WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d',
    ]) expect(isSafeToAnalyze(sql), sql).toBe(false);
    expect(isExplainable('SELECT 1; DELETE FROM t')).toBe(false);
    expect(isExplainable("SELECT ';' AS a;")).toBe(true);
    expect(isExplainable('BEGIN')).toBe(false);
  });

  it('redacts values from plans but keeps names', () => {
    const redacted = JSON.stringify(redactPlan({
      'Relation Name': 'audit_2024', Filter: "((email)::text = 'a@b.test'::text) AND (pin = 1234)", Output: ["'token'::text"], 'Plan Rows': 7,
    }));
    expect(redacted).not.toMatch(/a@b\.test|1234|token/);
    expect(redacted).toContain('audit_2024');
    expect(redacted).toContain('"Plan Rows":7');
  });
});

describe('index advice from a filter', () => {
  const columns = ['status', 'owner', 'created_at', 'email', 'title'];

  it('puts equality columns first and at most one range column', () => {
    expect(filterColumns("((i.created_at >= '?'::timestamp with time zone) AND ((i.status)::text = '?'::text) AND (i.owner = '?'::uuid))", 'i', columns))
      .toEqual([['status', 'owner', 'created_at']]);
    expect(filterColumns("((status)::text = ANY ('?'::text[]))", 'i', columns)).toEqual([['status']]);
  });

  it('splits an OR and skips what a B-tree would not serve', () => {
    expect(filterColumns("((owner = '?'::text) OR (status = '?'::text))", 'i', columns)).toEqual([['owner'], ['status']]);
    expect(filterColumns("(lower((email)::text) = '?'::text)", 'i', columns)).toEqual([]);
    expect(filterColumns("((title)::text ~~* '?'::text)", 'i', columns)).toEqual([]);
    expect(filterColumns("(other.owner = '?'::text)", 'i', columns)).toEqual([]);
    expect(filterColumns("(status <> '?'::text)", 'i', columns)).toEqual([]);
  });

  it('finds nested sequential scans and the rows they read', () => {
    const scans = sequentialScans([{ Plan: { 'Node Type': 'Limit', Plans: [{
      'Node Type': 'Seq Scan', 'Relation Name': 'issues', Schema: 'tenant_a', Alias: 'i', Filter: '(owner = 1)',
      'Actual Rows': 2, 'Rows Removed by Filter': 500, 'Actual Loops': 3,
    }] } }]);
    expect(scans).toEqual([{ schema: 'tenant_a', table: 'issues', alias: 'i', filter: '(owner = 1)', scanned: 1506, returned: 6 }]);
  });
});

describe('instrumentation of a pg client', () => {
  const clientReturning = (delayMs: number) => ({
    query: vi.fn((_text: unknown, _values?: unknown, callback?: (error: unknown, result: unknown) => void) => {
      const result = { rowCount: 2, rows: [] };
      if (callback) return void setTimeout(() => callback(null, result), delayMs);
      return new Promise((resolve) => setTimeout(() => resolve(result), delayMs));
    }),
  });
  const monitorWith = (slowThresholdMs: number) => new QueryMonitor({ enabled: true, slowThresholdMs, planSampleRate: 0, planIntervalMs: 0 });

  it('records both call styles and hands the result through', async () => {
    const monitor = monitorWith(60_000);
    const client = clientReturning(1);
    monitor.instrument(client);
    monitor.instrument(client); // instrumenting twice must not count twice
    await expect(client.query('SELECT 1')).resolves.toMatchObject({ rowCount: 2 });
    await new Promise<void>((resolve) => client.query('SELECT 1', undefined, (error, result) => {
      expect([error, result]).toEqual([null, { rowCount: 2, rows: [] }]);
      resolve();
    }));
    expect(monitor.list()).toEqual([expect.objectContaining({ calls: 2, rows: 4, slowCalls: 0, errors: 0 })]);
  });

  it('flags a query over the threshold and warns in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const monitor = monitorWith(5);
    const client = clientReturning(20);
    monitor.instrument(client);
    await client.query("SELECT * FROM tenant_a.issues WHERE title = 'private words'");
    expect(monitor.list()[0]).toMatchObject({ slowCalls: 1, schema: 'tenant_a' });
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ rowCount: 2 }), 'Slow query detected');
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('private words');
    vi.unstubAllEnvs();
  });

  it('does not explain statements of a transaction that has changed the schema', async () => {
    const monitor = monitorWith(0);
    const explained: string[] = [];
    const capture = {
      query: vi.fn(async (config: unknown) => {
        if (typeof config === 'object') explained.push((config as { text: string }).text);
        return { rowCount: 1, rows: [{ 'QUERY PLAN': [] }] };
      }),
      release: vi.fn(),
    };
    monitor.attach({ on: vi.fn(), connect: async () => capture, waitingCount: 0, idleCount: 1, totalCount: 1 } as never);
    const client = clientReturning(2);
    monitor.instrument(client);
    for (const sql of ['BEGIN', '-- a script\n  SET LOCAL lock_timeout = 1; CREATE TABLE tenant_a.made (id int)', 'INSERT INTO tenant_a.made VALUES (1)', 'COMMIT']) {
      await client.query(sql);
      await monitor.idle();
    }
    expect(explained).toEqual([]);
    await client.query('SELECT * FROM tenant_a.made');
    await monitor.idle();
    expect(explained).toEqual(['EXPLAIN (ANALYZE, BUFFERS, VERBOSE, FORMAT JSON) SELECT * FROM tenant_a.made']);
  });

  it('records nothing when monitoring is off', async () => {
    const monitor = new QueryMonitor(optionsFromEnv({ DB_QUERY_MONITORING: 'false' }));
    const client = clientReturning(0);
    monitor.instrument(client);
    await client.query('SELECT 1');
    expect(monitor.list()).toEqual([]);
  });

  it('reads the thresholds from the environment and ignores nonsense', () => {
    expect(optionsFromEnv({})).toEqual({ enabled: true, slowThresholdMs: 100, planSampleRate: 0, planIntervalMs: 300_000 });
    expect(optionsFromEnv({ DB_SLOW_QUERY_THRESHOLD: '500', DB_QUERY_PLAN_SAMPLE_RATE: '7' }))
      .toMatchObject({ slowThresholdMs: 500, planSampleRate: 1 });
    expect(optionsFromEnv({ DB_SLOW_QUERY_THRESHOLD: 'soon', DB_QUERY_PLAN_INTERVAL_MS: '-1' }))
      .toMatchObject({ slowThresholdMs: 100, planIntervalMs: 300_000 });
  });
});
