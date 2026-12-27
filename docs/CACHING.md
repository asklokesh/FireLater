# Caching

Redis holds the only copy of cached data. Services read through `cacheService.getOrSet`
and, after a change commits, say what changed with a cache event.

| File (under `backend/src`) | Role |
| --- | --- |
| `utils/cache.ts` | Read-through cache, invalidation, tags, stale-while-revalidate |
| `utils/cacheSync.ts` | Redis Pub/Sub between instances |
| `utils/cacheMetrics.ts` | Prometheus counters |
| `services/cache-dependencies.ts` | Dependency graph: which keys a change affects |
| `services/cache-events.ts` | `emitCacheEvent` and `onCacheEvent` |

## Keys

`cache:<tenant>:<namespace>:<operation>[:<id or JSON of the parameters>]`, for example
`cache:acme:requests:request:<uuid>` or `cache:acme:issues:list:{"params":…}`.

Every parameter that changes the result must be in the key, including who is asking
when the result depends on their permissions.

## Changing data

```ts
await emitCacheEvent({ tenant, entity: 'application', action: 'update', ids: [app.id] });
```

- Emit after the transaction commits, and await it before reading the record back.
- `ids` is the record's UUID, plus any other id a read accepts (`REQ-00001`). Without a
  UUID every record of that entity is treated as changed.
- `action: 'create'` skips dependents that only show fields: nothing shows a new record yet.
- `fields` lets a change that nobody else displays (a user's phone number) stay local.
- It never rejects. A Redis failure is logged and the entry expires with its TTL.

A direct `cacheService.invalidateTenant(tenant, namespace)` is still right for data that no
other namespace reads (SLA policies, webhooks, notification templates).

## Dependency tracking

Two kinds, both declared in `services/cache-dependencies.ts`.

**Graph.** For each entity: the namespaces and lists a change can alter. Renaming an
application drops the issue, problem and change lists that print its name.

**Tags.** A single cached record can say which records it shows:

```ts
cacheService.getOrSet(key, fetch, { ttl: 300, tags: requestTags });
```

Renaming a user then drops only the requests that show that user, under every key they
were cached by (UUID and request number).

When you add a JOIN or an aggregate to a cached query, add the edge (and for a tagged read,
the tag). A missing edge means stale data until the TTL expires.

## Stale-while-revalidate

After its TTL, a non-critical value is served for one more TTL while a single background
read replaces it. The reads marked non-critical are `NON_CRITICAL_KEYS` in `utils/cache.ts`:
dashboard trends, cloud costs, health distribution and by-tier, and requests by item. A single
call can also pass `staleTtl`.

This applies to expiry only. An invalidated entry is deleted, so the next read is fresh, and
a running refresh cannot bring it back. Never mark permissions, tickets or settings.

## Several instances

A delete is visible to every instance at once. The `firelater:cache` channel carries the
rest: other instances drop the results of reads that were running when the change happened,
and run their `onCacheEvent` subscribers with `remote: true`. The server starts the
subscriber; publishing needs no setup.

Pub/Sub does not redeliver. After a reconnect an instance discards every running read, and
TTLs bound anything else. A read that finishes on another instance between the delete and
the arrival of the message (normally milliseconds) can still cache the old value until it expires.

Tags are Redis sets (`cachetag:<tenant>:<entity>:<id>`, kept 24 h). If Redis evicts one under
memory pressure, the entries it listed stay until their TTL.

## Metrics

`GET /metrics` on the backend (the bundled nginx does not proxy it; keep it off public
networks). `monitoring/prometheus/prometheus.yml` already scrapes it.

- `firelater_cache_requests_total{namespace,result="hit|stale|miss"}`
- `firelater_cache_invalidations_total{namespace}`, `firelater_cache_invalidated_keys_total{namespace}`
- `firelater_cache_events_total{entity,action,origin}`
- `firelater_cache_pubsub_messages_total{direction}`
- `firelater_cache_refreshes_total{result}`, `firelater_cache_discarded_fills_total{namespace}`

Hit ratio by namespace:

```promql
sum by (namespace) (rate(firelater_cache_requests_total{result!="miss"}[5m]))
  / sum by (namespace) (rate(firelater_cache_requests_total[5m]))
```

## Benchmark

`npm run benchmark:cache` (in `backend`; see the header of `scripts/benchmark-cache.ts` for
the variables) replays one seeded workload twice against a real Redis: once with the
namespace-wide `invalidateTenant` calls used before cache events, once with events.

Measured 2026-12-24, 6,000 operations per row:

| Share of writes | Misses before | Misses after | Fewer misses | Stale reads before | after |
| --- | --- | --- | --- | --- | --- |
| 2% | 3306 | 1680 | 49.2% | 193 | 0 |
| 5% | 4072 | 2361 | 42.0% | 174 | 0 |
| 10% | 4437 | 2878 | 35.1% | 111 | 0 |
| 20% | 4266 | 3070 | 28.0% | 74 | 0 |

The workload is synthetic (no production traces): the figures compare the two strategies and
do not predict a deployment's hit ratio. The 30% target holds up to about 10% writes.

## Practices

- Read through `getOrSet`; do not call `redis.get` / `set` for cached queries.
- Give every entry a TTL. Invalidation is for freshness, the TTL is the safety net.
- Do not cache errors or secrets.
- Keep tenant and record ids out of metric labels.
