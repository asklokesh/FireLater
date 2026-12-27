import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { sql } from 'drizzle-orm';
import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const database = vi.hoisted(() => {
  const url = process.env.RELEASE_TEST_DATABASE_URL;
  if (url) {
    process.env.DATABASE_URL = url;
    process.env.LOG_SLOW_QUERIES = 'true';
  }
  return url;
});

const ISSUES = 20_000;
const PROBES = 20_000;

describe.skipIf(!database)('query performance monitoring on PostgreSQL', () => {
  const app = Fastify();
  const slugs = ['perf-' + randomUUID().slice(0, 8), 'perf-' + randomUUID().slice(0, 8)];
  const tokens: Record<string, string> = {};
  const identities: Record<string, string> = {};
  let schema: string, otherSchema: string;
  let pool: import('pg').Pool;
  let monitor: import('../../src/lib/query-monitor/monitor.js').QueryMonitor;
  let advisor: typeof import('../../src/lib/query-monitor/index-advisor.js');
  let logger: typeof import('../../src/utils/logger.js').logger;

  const find = (fragment: string) => monitor.list().filter((entry) => entry.query.includes(fragment));
  const only = (fragment: string) => {
    const matches = find(fragment);
    expect(matches, fragment).toHaveLength(1);
    return matches[0];
  };

  beforeAll(async () => {
    // The database may be empty: the repository's migration runner creates public.tenants first.
    execFileSync('npx', ['tsx', 'src/migrations/run.ts'], {
      cwd: path.resolve(__dirname, '../..'),
      env: { ...process.env, JWT_SECRET: 'integration-test-secret-at-least-32-characters' },
      stdio: 'pipe',
    });
    const { tenantService } = await import('../../src/services/tenant.js');
    ({ pool } = await import('../../src/config/database.js'));
    ({ queryMonitor: monitor } = await import('../../src/lib/query-monitor/monitor.js'));
    advisor = await import('../../src/lib/query-monitor/index-advisor.js');
    ({ logger } = await import('../../src/utils/logger.js'));
    await app.register(jwt, { secret: 'isolated-performance-integration-signing-key' });
    const { validationPlugin } = await import('../../src/middleware/validation.js');
    await app.register(validationPlugin);
    await app.register((await import('../../src/routes/query-performance.js')).default, { prefix: '/v1/query-performance' });
    await app.ready();

    for (const slug of slugs) {
      const tenant = await tenantService.create({ slug, name: slug, adminName: 'Demo Owner', adminEmail: 'owner@example.test', adminPassword: randomUUID() });
      const own = tenantService.getSchemaName(slug);
      const user = (await pool.query(`SELECT id FROM ${own}.users WHERE email='owner@example.test'`)).rows[0];
      tokens[slug] = app.jwt.sign({ tenantSlug: slug, tenantId: tenant.id, userId: user.id, roles: ['admin'] });
      tokens[slug + ':user'] = app.jwt.sign({ tenantSlug: slug, tenantId: tenant.id, userId: user.id, roles: ['user'] });
      identities[slug] = `${tenant.id}:${user.id}`;
    }
    schema = tenantService.getSchemaName(slugs[0]);
    otherSchema = tenantService.getSchemaName(slugs[1]);

    await pool.query(`CREATE TABLE ${schema}.qp_probe (id serial PRIMARY KEY, n int NOT NULL DEFAULT 0, owner text NOT NULL, note text)`);
    await pool.query(`INSERT INTO ${schema}.qp_probe (owner) SELECT 'owner-' || g FROM generate_series(1, ${PROBES}) g`);
    await pool.query(`CREATE SEQUENCE ${schema}.qp_seq`);
    await pool.query(`ANALYZE ${schema}.qp_probe`);
  }, 120_000);

  afterAll(async () => {
    await monitor.idle();
    await app.close();
    const { tenantService } = await import('../../src/services/tenant.js');
    for (const slug of slugs) {
      await pool.query(`DROP SCHEMA IF EXISTS ${tenantService.getSchemaName(slug)} CASCADE`);
      await pool.query('DELETE FROM public.tenants WHERE slug = $1', [slug]);
    }
    await pool.end();
  });

  beforeEach(async () => {
    await monitor.idle();
    monitor.reset();
    Object.assign(monitor.options, { slowThresholdMs: 60_000, planSampleRate: 0, planIntervalMs: 60_000 });
    vi.restoreAllMocks();
  });

  it('tracks pool queries, checked-out clients and Drizzle statements with duration and row count', async () => {
    for (const id of [1, 2, 3]) await pool.query(`SELECT * FROM ${schema}.qp_probe WHERE id = $1`, [id]);
    const client = await pool.connect();
    try {
      await client.query(`SELECT id FROM ${schema}.qp_probe WHERE id < $1`, [6]);
    } finally {
      client.release();
    }
    const { db } = await import('../../src/config/drizzle.js');
    await db.execute(sql.raw(`SELECT n FROM ${schema}.qp_probe WHERE id <= 2`));

    const byId = only('qp_probe WHERE id = $1');
    expect(byId).toMatchObject({ calls: 3, rows: 3, errors: 0, operation: 'select', schema });
    expect(byId.totalMs).toBeGreaterThan(0);
    expect(byId.maxMs).toBeLessThanOrEqual(byId.totalMs);
    expect(only('id < $1')).toMatchObject({ calls: 1, rows: 5 });
    expect(only('id <= ?')).toMatchObject({ calls: 1, rows: 2 });
  });

  it('counts failures without keeping the values of the statement', async () => {
    const logged = vi.spyOn(logger, 'error');
    await expect(pool.query(`SELECT * FROM ${schema}.qp_probe WHERE id = $1::int`, ['secret-value'])).rejects.toThrow();
    await expect(pool.query(`SELECT * FROM ${schema}.qp_probe WHERE note = 'literal-secret' AND missing = 1`)).rejects.toThrow();
    expect(monitor.list().map((entry) => entry.errors)).toEqual([1, 1]);
    expect(logged).toHaveBeenCalledWith(expect.objectContaining({ code: '22P02' }), 'Query failed');
    expect(JSON.stringify([monitor.list(), logged.mock.calls])).not.toMatch(/secret-value|literal-secret/);
  });

  it('detects a slow query, logs it, counts it for Prometheus and logs its analyzed plan', async () => {
    const { metricsRegistry } = await import('../../src/lib/query-monitor/metrics.js');
    const slowSelects = async () => (await metricsRegistry.getSingleMetric('firelater_db_slow_queries_total')!.get())
      .values.find((value) => value.labels.operation === 'select')!.value;
    const before = await slowSelects();
    const warned = vi.spyOn(logger, 'warn');
    const informed = vi.spyOn(logger, 'info');
    monitor.options.slowThresholdMs = 0;

    await pool.query(`SELECT * FROM ${schema}.qp_probe WHERE owner = $1`, ['owner-4242']);
    await monitor.idle();

    expect(await slowSelects()).toBe(before + 1);
    expect(warned).toHaveBeenCalledWith(expect.objectContaining({ rowCount: 1, schema, thresholdMs: 0 }), 'Slow query detected');
    expect(informed).toHaveBeenCalledWith(expect.objectContaining({ analyzed: true, plan: expect.anything() }), 'Query plan captured');
    const entry = only('owner = $1');
    expect(entry.slowCalls).toBe(1);
    expect(entry.plan).toMatchObject({ analyzed: true });
    const plan = JSON.stringify(entry.plan!.plan);
    expect(plan).toContain('"Actual Rows"');
    expect(plan).not.toContain('owner-4242');
    // The monitor's own BEGIN, EXPLAIN and ROLLBACK are not application queries.
    expect(monitor.list()).toHaveLength(1);
  });

  it('never runs a statement a second time to explain it when that would change something', async () => {
    monitor.options.slowThresholdMs = 0;
    const statements = [
      `UPDATE ${schema}.qp_probe SET n = n + 1 WHERE id = 1`,
      `SELECT nextval('${schema}.qp_seq')`,
      `WITH changed AS (UPDATE ${schema}.qp_probe SET n = n + 1 WHERE id = 2 RETURNING n) SELECT * FROM changed`,
    ];
    for (const statement of statements) {
      await pool.query(statement);
      await monitor.idle();
    }
    expect(find('qp_probe SET n')).toHaveLength(2);
    const rows = (await pool.query(`SELECT n FROM ${schema}.qp_probe WHERE id IN (1, 2) ORDER BY id`)).rows;
    expect(rows.map((row) => row.n)).toEqual([1, 1]);
    expect((await pool.query(`SELECT last_value FROM ${schema}.qp_seq`)).rows[0].last_value).toBe('1');
    // Writes and sequence calls get the estimated plan, which does not execute them.
    expect(find('qp_probe SET n').map((entry) => entry.plan?.analyzed)).toEqual([false, false]);
    expect(only('nextval').plan).toMatchObject({ analyzed: false });
  });

  it('refuses a write made by a function while it analyzes a read', async () => {
    await pool.query(`CREATE FUNCTION ${schema}.qp_touch() RETURNS int LANGUAGE sql AS 'UPDATE ${schema}.qp_probe SET n = n + 1 WHERE id = 3 RETURNING n'`);
    monitor.options.slowThresholdMs = 0;
    await pool.query(`SELECT ${schema}.qp_touch()`);
    await monitor.idle();
    expect((await pool.query(`SELECT n FROM ${schema}.qp_probe WHERE id = 3`)).rows[0].n).toBe(1);
    expect(only(`SELECT ${schema}.qp_touch()`).plan).toBeUndefined();
  });

  it('recommends the missing index for one tenant and stops once it exists', async () => {
    monitor.options.slowThresholdMs = 0;
    const lookup = () => pool.query(`SELECT * FROM ${schema}.qp_probe p WHERE p.owner = $1`, ['owner-77']);
    await lookup();
    await monitor.idle();

    const found = await advisor.recommendIndexes(monitor, pool, schema);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ schema, table: 'qp_probe', columns: ['owner'] });
    expect(found[0].statement).toBe(`CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_qp_probe_owner" ON "${schema}"."qp_probe" ("owner");`);
    expect(found[0].queries[0].query).toContain('p.owner = $1');
    expect(await advisor.recommendIndexes(monitor, pool, otherSchema)).toEqual([]);

    await pool.query(found[0].statement); // the statement it prints is runnable
    await monitor.idle();
    monitor.reset();
    await lookup();
    await monitor.idle();
    expect(only('p.owner = $1').plan).toBeDefined();
    expect(await advisor.recommendIndexes(monitor, pool, schema)).toEqual([]);
  });

  it('serves each tenant admin its own statistics and recommendations only', async () => {
    monitor.options.slowThresholdMs = 0;
    await pool.query(`SELECT * FROM ${schema}.qp_probe WHERE note = $1`, ['x']);
    await monitor.idle();
    await pool.query(`SELECT * FROM ${otherSchema}.users WHERE name = $1`, ['x']);
    await monitor.idle();
    await pool.query('SELECT * FROM public.tenants WHERE slug = $1', ['nobody']);
    await monitor.idle();
    monitor.options.slowThresholdMs = 60_000;

    const get = async (token: string | undefined, path = '') => app.inject({
      url: '/v1/query-performance' + path, headers: token ? { authorization: `Bearer ${token}` } : {},
    });

    const own = (await get(tokens[slugs[0]])).json();
    expect(own.scope).toBe('tenant');
    expect(own.slowest.length).toBeGreaterThan(0);
    expect(own.mostFrequent.length).toBeGreaterThan(0);
    expect(new Set([...own.slowest, ...own.mostFrequent].map((entry: { schema: string }) => entry.schema))).toEqual(new Set([schema]));
    expect(JSON.stringify(own)).not.toContain(otherSchema);
    const recommended = (await get(tokens[slugs[0]], '/index-recommendations')).json().recommendations;
    expect(recommended.map((item: { columns: string[] }) => item.columns)).toContainEqual(['note']);
    expect((await get(tokens[slugs[1]], '/index-recommendations')).json().recommendations).toEqual([]);

    for (const path of ['', '/index-recommendations']) {
      expect((await get(undefined, path)).statusCode).toBe(401);
      expect((await get(tokens[slugs[0] + ':user'], path)).statusCode).toBe(403);
    }

    const { config } = await import('../../src/config/index.js');
    const operators = config.deploymentOperators as string[];
    operators.push(identities[slugs[0]].toLowerCase());
    try {
      const all = (await get(tokens[slugs[0]])).json();
      expect(all.scope).toBe('all');
      expect(JSON.stringify(all)).toContain(otherSchema);
      expect(JSON.stringify(all)).toContain('public.tenants');
    } finally {
      operators.pop();
    }
  });

  describe(`performance regression on ${ISSUES} issues`, () => {
    let issueId: string;

    beforeAll(async () => {
      await pool.query(`
        INSERT INTO ${schema}.issues (issue_number, title, description, status, priority, reporter_id, created_at)
        SELECT 'PERF-' || g, 'Seeded issue ' || g, 'Body ' || g,
               CASE WHEN g % 100 = 0 THEN 'pending' ELSE 'closed' END,
               (ARRAY['critical','high','medium','low'])[g % 4 + 1],
               (SELECT id FROM ${schema}.users LIMIT 1), NOW() - (g || ' minutes')::interval
          FROM generate_series(1, ${ISSUES}) g`);
      await pool.query(`ANALYZE ${schema}.issues`);
      issueId = (await pool.query(`SELECT id FROM ${schema}.issues WHERE issue_number = 'PERF-123'`)).rows[0].id;
    }, 120_000);

    const p95 = async (runs: number, run: (i: number) => Promise<unknown>) => {
      const times: number[] = [];
      for (let i = 0; i < runs; i++) {
        const started = performance.now();
        await run(i);
        times.push(performance.now() - started);
      }
      return times.sort((a, b) => a - b)[Math.ceil(runs * 0.95) - 1];
    };

    it('keeps the issue lookups and the first pages of the issue list within budget', async () => {
      const { issueService } = await import('../../src/services/issues.js');
      expect(await p95(40, () => issueService.findById(slugs[0], issueId))).toBeLessThan(100);
      expect(await p95(40, (i) => issueService.findById(slugs[0], `PERF-${i + 1}`))).toBeLessThan(100);
      // A different page each time, so that every call reaches the database rather than the cache.
      expect(await p95(20, (i) => issueService.list(slugs[0], { page: i + 1, perPage: 20 }))).toBeLessThan(400);
      expect(await p95(20, (i) => issueService.list(slugs[0], { page: i + 1, perPage: 5 }, { status: 'pending' }))).toBeLessThan(400);
    }, 60_000);

    it('keeps those queries on indexes', async () => {
      const { issueService } = await import('../../src/services/issues.js');
      monitor.options.slowThresholdMs = 60_000;
      monitor.options.planSampleRate = 1;
      const plans: { query: string; plan: unknown }[] = [];
      const calls = [
        () => issueService.findById(slugs[0], issueId),
        () => issueService.findById(slugs[0], 'PERF-500'),
        () => issueService.list(slugs[0], { page: 1, perPage: 7 }, { status: 'pending' }),
      ];
      for (const call of calls) {
        monitor.reset();
        // Captures run one at a time, so call until each query of this path has its plan.
        for (let attempt = 0; attempt < 5; attempt++) {
          await (attempt ? issueService.list(slugs[0], { page: 1, perPage: 7 + attempt }, { status: 'pending' }) : call());
          await monitor.idle();
        }
        plans.push(...monitor.list(schema).filter((entry) => entry.plan).map((entry) => ({ query: entry.query, plan: entry.plan!.plan })));
      }
      expect(plans.length).toBeGreaterThanOrEqual(3);
      const scans = plans.flatMap(({ query, plan }) => advisor.sequentialScans(plan)
        .filter((scan) => scan.table === 'issues').map(() => query));
      expect(scans).toEqual([]);
    }, 60_000);
  });
});
