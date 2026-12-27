/**
 * Cache-miss benchmark: namespace-wide invalidation (what the services did before
 * cache events) against event-driven invalidation, on the same seeded workload.
 *
 *   REDIS_URL=redis://127.0.0.1:6379 DATABASE_URL=postgres://unused/x JWT_SECRET=<32+ chars> \
 *     npm run benchmark:cache
 *
 * Uses the real cache service, key shapes and dependency graph against a real Redis;
 * records are synthetic and no database query is made. It only touches keys of its
 * own random tenant. A read is "stale" when it returns data older than a committed write.
 */
import { randomUUID } from 'node:crypto';
import { redis } from '../src/config/redis.js';
import { cacheService, type CacheOptions } from '../src/utils/cache.js';
import { emitCacheEvent } from '../src/services/cache-events.js';
import { requestTags } from '../src/services/cache-dependencies.js';

type Mode = 'invalidateTenant' | 'events';

const OPERATIONS = 6000;
const PAGE = 20;
const SIZE = { requests: 200, issues: 200, users: 50, applications: 20, items: 30 };
const DASHBOARD = [
  'overview', 'trends:issues:30', 'issues:by-priority', 'issues:by-status', 'sla:compliance', 'trends:changes:30',
  'changes:upcoming:7', 'health:distribution', 'health:by-tier', 'health:critical:5', 'requests:by-item:10',
  'activity:recent:20', 'cloud:costs:6', 'mobile:summary',
];

function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The records (or collections) a dashboard value is computed from. */
function dashboardSources(widget: string): string[] {
  if (widget === 'overview' || widget === 'mobile:summary') return ['issues', 'requests', 'changes'];
  if (widget === 'activity:recent:20') return ['issues', 'requests', 'changes'];
  if (/^(trends:issues|issues:|sla:)/.test(widget)) return ['issues'];
  if (/^(trends:changes|changes:)/.test(widget)) return ['changes'];
  if (widget.startsWith('requests:')) return ['requests'];
  return [];
}

async function run(mode: Mode, writeShare: number, seed: number) {
  const tenant = `bench-${randomUUID().slice(0, 8)}`;
  const next = random(seed);
  // Skewed towards low numbers: a few records take most of the traffic.
  const pick = (size: number) => Math.floor(next() ** 2 * size);
  const uuid = (kind: number, n: number) => `${String(kind).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const ids = {
    request: (n: number) => uuid(1, n), issue: (n: number) => uuid(2, n), user: (n: number) => uuid(3, n),
    application: (n: number) => uuid(4, n), item: (n: number) => uuid(5, n),
  };

  const versions = new Map<string, number>();
  const version = (source: string) => versions.get(source) ?? 0;
  const bump = (...sources: string[]) => sources.forEach((source) => versions.set(source, version(source) + 1));
  const requestShows = (n: number) => [`request${n}`, `user${n % SIZE.users}`, `item${n % SIZE.items}`];
  const issueShows = (n: number) => [`issue${n}`, `user${n % SIZE.users}`, `application${n % SIZE.applications}`];

  let reads = 0, misses = 0, stale = 0, writes = 0;

  async function read(key: string, sources: string[], record: object = {}, options: CacheOptions = {}) {
    reads += 1;
    const value = await cacheService.getOrSet(`${tenant}:${key}`, async () => {
      misses += 1;
      return { ...record, seen: sources.map((source) => [source, version(source)] as const) };
    }, { ttl: 600, ...options });
    if (value.seen.some(([source, at]) => version(source) > at)) stale += 1;
  }

  async function oneRead() {
    const kind = next();
    const page = pick(5);
    const rows = Array.from({ length: PAGE }, (_, i) => page * PAGE + i);
    if (kind < 0.35) {
      const n = pick(SIZE.requests);
      const record = { id: ids.request(n), requester_id: ids.user(n % SIZE.users), catalog_item_id: ids.item(n % SIZE.items) };
      await read(`requests:request:${record.id}`, requestShows(n), record, { tags: requestTags });
    } else if (kind < 0.45) {
      await read(`requests:list:${page}`, ['requests', ...rows.flatMap(requestShows)]);
    } else if (kind < 0.6) {
      await read(`issues:list:${page}`, ['issues', ...rows.flatMap(issueShows)]);
    } else if (kind < 0.75) {
      const n = pick(SIZE.issues);
      await read(`issues:worklogs:${ids.issue(n)}`, [`worklog${n}`]);
    } else if (kind < 0.9) {
      const widget = DASHBOARD[Math.floor(next() * DASHBOARD.length)];
      await read(`dashboard:${widget}`, dashboardSources(widget));
    } else if (kind < 0.95) {
      const n = pick(SIZE.users);
      await read(`users:user:${ids.user(n)}`, [`user${n}`]);
    } else {
      const n = pick(SIZE.items);
      await read(`catalog:items:item:${ids.item(n)}`, [`item${n}`]);
    }
  }

  /** Before: the calls the services made. */
  const wipe = (...namespaces: string[]) => Promise.all(namespaces.map((ns) => cacheService.invalidateTenant(tenant, ns)));

  async function oneWrite() {
    writes += 1;
    const kind = next();
    if (kind < 0.35) {
      const n = pick(SIZE.requests);
      bump(`request${n}`, 'requests');
      if (mode === 'events') await emitCacheEvent({ tenant, entity: 'request', action: 'update', ids: [ids.request(n)] });
      else await wipe('requests', 'dashboard');
    } else if (kind < 0.7) {
      const n = pick(SIZE.issues);
      bump(`issue${n}`, 'issues');
      if (mode === 'events') await emitCacheEvent({ tenant, entity: 'issue', action: 'update', ids: [ids.issue(n)] });
      else await wipe('issues', 'dashboard');
    } else if (kind < 0.8) {
      // Already a single-key delete before this change.
      const n = pick(SIZE.issues);
      bump(`worklog${n}`);
      await cacheService.invalidate(`cache:${tenant}:issues:worklogs:${ids.issue(n)}`);
    } else if (kind < 0.85) {
      const n = pick(SIZE.users);
      bump(`user${n}`);
      if (mode === 'events') await emitCacheEvent({ tenant, entity: 'user', action: 'update', ids: [ids.user(n)], fields: ['name'] });
      else await wipe('users');
    } else if (kind < 0.9) {
      const n = pick(SIZE.applications);
      bump(`application${n}`);
      if (mode === 'events') await emitCacheEvent({ tenant, entity: 'application', action: 'update', ids: [ids.application(n)] });
      else await wipe('applications');
    } else if (kind < 0.95) {
      const n = pick(SIZE.items);
      bump(`item${n}`);
      if (mode === 'events') await emitCacheEvent({ tenant, entity: 'catalogItem', action: 'update', ids: [ids.item(n)] });
      else await wipe('catalog');
    } else {
      bump('changes');
      if (mode === 'events') await emitCacheEvent({ tenant, entity: 'change', action: 'update' });
      else await wipe('changes', 'dashboard');
    }
  }

  for (let i = 0; i < OPERATIONS; i++) {
    // Reads and writes draw from the same generator, so both modes see the same sequence.
    if (next() < writeShare) await oneWrite();
    else await oneRead();
  }

  await cacheService.invalidateTenant(tenant);
  const tagSets = await redis.keys(`cachetag:${tenant}:*`);
  if (tagSets.length > 0) await redis.del(...tagSets);
  return { reads, writes, misses, stale };
}

async function main() {
  console.log('writes | reads | misses: invalidateTenant -> events | fewer misses | stale reads: before -> after');
  for (const writeShare of [0.02, 0.05, 0.1, 0.2]) {
    const before = await run('invalidateTenant', writeShare, 42);
    const after = await run('events', writeShare, 42);
    const fewer = ((before.misses - after.misses) / before.misses) * 100;
    console.log(
      `${String(writeShare * 100).padStart(5)}% | ${before.reads} | ${before.misses} -> ${after.misses} | `
      + `${fewer.toFixed(1)}% | ${before.stale} -> ${after.stale}`,
    );
  }
  await redis.quit();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
