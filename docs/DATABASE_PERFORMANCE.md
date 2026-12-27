# Database query performance

The API measures every database statement it runs, flags slow ones, captures their query plans, suggests indexes, and exports counts and timings to Prometheus. Nothing it finds is changed automatically.

## What is measured

All statements go through the one `pg` connection pool (`backend/src/config/database.ts`), so `pool.query`, checked-out clients in transactions, and Drizzle (`backend/src/config/drizzle.ts`, export `db`) are all covered. For each statement the API records its duration, row count and whether it failed. Cursors and streams are not measured. Migrations use their own connection and are not measured either.

Statements are grouped by shape: literal values are replaced with `?` and value lists of any length are folded together. Parameter values are never stored or logged, and string and number literals are removed from captured plans.

## Where to look

- **Administration > Query performance** (`/admin/query-performance`): totals, the 20 slowest and 20 most frequent statements with their plans, and index recommendations. A tenant administrator sees statements against their own tenant schema. A [deployment operator](ASSISTANT-COVERAGE.md) (`DEPLOYMENT_OPERATORS`) who is also an administrator sees every statement, including those on shared tables.
- **API:** `GET /v1/query-performance` and `GET /v1/query-performance/index-recommendations` (administrator role).
- **Prometheus:** `GET /metrics` on the API port, with `firelater_db_query_duration_seconds`, `firelater_db_slow_queries_total` and `firelater_db_query_errors_total`, labelled by statement type only. The bundled nginx does not forward `/metrics`. The path needs no login, so do not publish the API port to untrusted networks.
- **Logs:** `Slow query detected` and `Query failed` (in production, or with `LOG_SLOW_QUERIES=true`), `Query plan captured` for every captured plan, and `Database query` for every statement at `LOG_LEVEL=debug`.

The dashboard's statistics live in the memory of each API process: they start empty after a restart, and with several API instances each one reports its own. Use Prometheus for history and totals across instances.

## Alerts

`monitoring/prometheus/alerts.yml` defines `SlowDatabaseQueries` (more than 10 slow statements in 5 minutes, sustained for 5 minutes) and `DatabaseQueryLatencyHigh` (95th percentile above 500 ms for 10 minutes). Delivery follows your Alertmanager configuration in `monitoring/alertmanager`. Start the stack with `docker compose -f docker-compose.monitoring.yml up -d`.

## Query plans

A plan is captured for a statement that exceeded the threshold, or that was picked by sampling, at most once per statement shape per interval, one capture at a time, never when the pool has no spare connection, and not for statements of a transaction that has changed the schema (another connection cannot see those tables yet).

- Plain reads get `EXPLAIN (ANALYZE, BUFFERS)`, which **runs the statement once more** inside a read-only transaction that is rolled back, with a 5 second timeout.
- Writes, locking reads (`FOR UPDATE`, `FOR SHARE`), sequence and advisory-lock calls get `EXPLAIN` without `ANALYZE`: an estimated plan, with nothing executed.

## Index recommendations

A recommendation appears when a captured plan shows a sequential scan that reads a large table (`DB_INDEX_MIN_ROWS` or more), keeps at most 20% of its rows, and filters with `=`, `<` or `>` on columns that no existing index leads with. It comes from captured plans only, so it needs traffic: set `DB_QUERY_PLAN_SAMPLE_RATE` above 0 to include statements below the slow threshold.

Before running a suggested statement:

1. Check the plan and how often the query runs. An index costs write time and disk space.
2. Run it outside a transaction: `CREATE INDEX CONCURRENTLY` does not block writes, but cannot run inside one. If it fails, drop the invalid index it leaves behind.
3. Each tenant has its own schema. A recommendation names one schema; to give every tenant and new tenants the index, add a migration under `backend/src/migrations`.

`LIKE`/`ILIKE` searches and filters on `lower(column)` are not covered: they need a trigram or expression index.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `DB_QUERY_MONITORING` | on | `false` turns off statistics, metrics and plan capture |
| `DB_SLOW_QUERY_THRESHOLD` | `100` | Milliseconds; slower statements count as slow |
| `LOG_SLOW_QUERIES` | `false` | Log slow and failed statements outside production |
| `DB_QUERY_PLAN_SAMPLE_RATE` | `0` | Share (0 to 1) of faster statements whose plan is captured too |
| `DB_QUERY_PLAN_INTERVAL_MS` | `300000` | Least time between two plans of one statement shape |
| `DB_INDEX_MIN_ROWS` | `1000` | Smallest table that gets index recommendations |

## Performance best practices

- Filter and sort on indexed columns. For `WHERE a = $1 AND b > $2`, one index on `(a, b)` serves both: equality columns first, then the range column.
- Always paginate lists, and order by an indexed column. A large `OFFSET` still reads the skipped rows; prefer keyset pagination for deep pages.
- Fetch related rows with a join or one `= ANY($1::uuid[])` query, not one query per row. A statement with a high call count and a low mean time on the dashboard is often this pattern.
- Select the columns you need, especially where a table has large text or JSON columns.
- Pass values as parameters (`$1`), never by building them into the SQL.
- `COUNT(*)` over a large table scans it. Cache totals or filter first.
- Keep transactions short, and do no network calls while one is open.
- Cache reads that change rarely (`backend/src/utils/cache.ts`) and invalidate on writes.
- After a bulk load, run `ANALYZE` on the table so the planner has current statistics.

## Performance regression tests

`backend/tests/integration/query-performance.db.test.ts` seeds 20,000 issues into a fresh tenant and fails when the issue lookups or the first pages of the issue list exceed their time budget, or when their plans scan the whole `issues` table. CI runs it with the other database tests (`python3 scripts/test-local.py database`). To run it alone against a throwaway, migrated database:

```bash
cd backend
RELEASE_TEST_DATABASE_URL=postgres://... npx vitest run tests/integration/query-performance.db.test.ts
```

When you add a query on a path that must stay fast, add it to that test.
