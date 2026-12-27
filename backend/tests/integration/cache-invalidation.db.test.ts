import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import pg from 'pg';

const env = vi.hoisted(() => {
  const server = process.env.RELEASE_TEST_DATABASE_URL;
  const redis = process.env.RELEASE_TEST_REDIS_URL;
  const database = `firelater_cache_${process.pid}_${Date.now()}`;
  if (server && redis) {
    const url = new URL(server);
    url.pathname = `/${database}`;
    process.env.DATABASE_URL = url.toString();
    const cache = new URL(redis);
    cache.pathname = '/12';
    process.env.REDIS_URL = cache.toString();
    process.env.LOG_LEVEL = 'fatal';
  }
  return { server, database, enabled: Boolean(server && redis) };
});
vi.unmock('../../src/config/redis.js');

/** One "instance" of the backend: its own modules, Redis connection and Pub/Sub subscriber. */
async function instance() {
  vi.resetModules();
  const { redis } = await import('../../src/config/redis.js');
  const { cacheService } = await import('../../src/utils/cache.js');
  const { cacheSync } = await import('../../src/utils/cacheSync.js');
  const events = await import('../../src/services/cache-events.js');
  const subscriber = redis.duplicate();
  await cacheSync.start(subscriber);
  return { redis, cacheService, cacheSync, ...events };
}

const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { open, opened };
};

describe.skipIf(!env.enabled)('cache invalidation against PostgreSQL and Redis', () => {
  let a: Awaited<ReturnType<typeof instance>>;
  let slug: string;
  let schema: string;
  let pool: import('pg').Pool;
  const ids = {} as Record<'admin' | 'alice' | 'bob', string>;
  let svc: {
    applications: typeof import('../../src/services/applications.js')['applicationService'];
    issues: typeof import('../../src/services/issues.js')['issueService'];
    requests: typeof import('../../src/services/requests.js')['requestService'];
    users: typeof import('../../src/services/users.js')['userService'];
    items: typeof import('../../src/services/catalog.js')['catalogItemService'];
    dashboard: typeof import('../../src/services/dashboard.js')['dashboardService'];
  };

  const server = async (sql: string) => {
    const client = new pg.Client({ connectionString: env.server });
    await client.connect();
    try {
      await client.query(sql);
    } finally {
      await client.end();
    }
  };
  const cached = async (key: string) => (await a.redis.exists(`cache:${slug}:${key}`)) === 1;
  const page = { page: 1, perPage: 20 };

  beforeAll(async () => {
    // A database of its own, set up by the repository's migration runner from empty.
    await server(`CREATE DATABASE ${env.database}`);
    execFileSync('npx', ['tsx', 'src/migrations/run.ts'], {
      cwd: path.resolve(__dirname, '../..'),
      env: { ...process.env, JWT_SECRET: 'integration-test-secret-at-least-32-characters' },
      stdio: 'pipe',
    });
    a = await instance();
    await a.redis.flushdb();
    svc = {
      applications: (await import('../../src/services/applications.js')).applicationService,
      issues: (await import('../../src/services/issues.js')).issueService,
      requests: (await import('../../src/services/requests.js')).requestService,
      users: (await import('../../src/services/users.js')).userService,
      items: (await import('../../src/services/catalog.js')).catalogItemService,
      dashboard: (await import('../../src/services/dashboard.js')).dashboardService,
    };
    ({ pool } = await import('../../src/config/database.js'));
    const { tenantService } = await import('../../src/services/tenant.js');
    slug = `cache-${randomUUID().slice(0, 8)}`;
    await tenantService.create({
      name: slug, slug, adminName: 'Admin', adminEmail: `admin@${slug}.test`, adminPassword: randomUUID(),
    });
    schema = tenantService.getSchemaName(slug);
    ids.admin = (await pool.query(`SELECT id FROM ${schema}.users LIMIT 1`)).rows[0].id;
    for (const who of ['alice', 'bob'] as const) {
      ids[who] = (await svc.users.create(slug, { email: `${who}@${slug}.test`, name: who }, ids.admin)).id;
    }
  }, 120_000);

  afterAll(async () => {
    const { closeTicketNotificationQueue } = await import('../../src/jobs/ticketNotificationQueue.js');
    await closeTicketNotificationQueue();
    await a.cacheSync.stop();
    await a.redis.quit();
    await pool?.end();
    await server(`DROP DATABASE IF EXISTS ${env.database} WITH (FORCE)`);
  });

  it('refreshes the cached issue list when the application it names is renamed', async () => {
    const application = await svc.applications.create(slug, { name: 'Payments', tier: 'P2' }, ids.admin);
    await svc.issues.create(slug, { title: 'Card declined', applicationId: application.id }, ids.alice);
    const names = async () => (await svc.issues.list(slug, page)).issues
      .map((issue) => (issue as unknown as { application_name: string }).application_name);
    expect(await names()).toEqual(['Payments']);
    await svc.applications.update(slug, application.id, { name: 'Billing' }, ids.admin);
    expect(await names()).toEqual(['Billing']);
  });

  it('keeps other requests cached and drops only what a change affects', async () => {
    const item = await svc.items.create(slug, { name: 'Laptop', formSchema: { fields: [] } }, ids.admin);
    const first = await svc.requests.create(slug, { catalogItemId: item.id, formData: {} }, ids.alice);
    const second = await svc.requests.create(slug, { catalogItemId: item.id, formData: {} }, ids.bob);
    const read = async (id: string) => (await svc.requests.findById(slug, id)) as unknown as {
      priority: string; requester_name: string; catalog_item_name: string;
    };
    const fill = async () => {
      for (const id of [first.id, first.request_number, second.id]) await read(id);
      await svc.dashboard.getRequestsByItem(slug);
      await svc.dashboard.getChangeSuccessRate(slug);
      // cache writes do not block the read
      await vi.waitFor(async () => expect(await cached(`requests:request:${second.id}`)).toBe(true));
      await vi.waitFor(async () => expect(await cached('dashboard:trends:changes:30')).toBe(true));
    };

    await fill();
    await svc.requests.update(slug, first.id, { priority: 'high' }, ids.admin);
    expect(await cached(`requests:request:${second.id}`)).toBe(true);
    expect(await cached('dashboard:trends:changes:30')).toBe(true);
    expect(await cached('dashboard:requests:by-item:10')).toBe(false);
    // the same request read by its number is not left stale
    expect((await read(first.request_number)).priority).toBe('high');

    await fill();
    await svc.users.update(slug, ids.alice, { name: 'Alice Cooper' }, ids.admin);
    expect(await cached(`requests:request:${first.id}`)).toBe(false);
    expect(await cached(`requests:request:${first.request_number}`)).toBe(false);
    expect(await cached(`requests:request:${second.id}`)).toBe(true);
    expect((await read(first.id)).requester_name).toBe('Alice Cooper');

    await fill();
    await svc.items.update(slug, item.id, { name: 'Workstation' }, ids.admin);
    expect((await read(second.id)).catalog_item_name).toBe('Workstation');
  });

  it('does not let another instance cache what it read before a change', async () => {
    const b = await instance();
    const key = `${slug}:issues:list:race`;
    const started = gate();
    const release = gate();
    const seen: boolean[] = [];
    b.onCacheEvent('issue', (_event, { remote }) => { seen.push(remote); });
    let messages = 0;
    b.cacheSync.onMessage(() => { messages += 1; });

    const read = b.cacheService.getOrSet(key, async () => {
      started.open();
      await release.opened;
      return 'before the change';
    });
    await started.opened;
    await a.emitCacheEvent({ tenant: slug, entity: 'issue', action: 'update' });
    await vi.waitFor(() => expect(seen).toEqual([true]));
    expect(messages).toBeGreaterThanOrEqual(2);
    release.open();

    expect(await read).toBe('before the change');
    expect(await cached('issues:list:race')).toBe(false);
    await b.cacheSync.stop();
    await b.redis.quit();
  });

  it('does not cache a tagged record that changed while it was being read', async () => {
    const release = gate();
    const started = gate();
    const user = randomUUID();
    const read = a.cacheService.getOrSet(`${slug}:requests:request:race`, async () => {
      started.open();
      await release.opened;
      return { user };
    }, { tags: () => [`user:${user}`] });
    await started.opened;
    await a.cacheService.invalidateTags(slug, [`user:${user}`]);
    release.open();
    await read;
    expect(await cached('requests:request:race')).toBe(false);
  });

  it('serves a stale non-critical value once while refreshing it, without reviving an invalidated one', async () => {
    const key = `${slug}:dashboard:trends:issues:swr`;
    const options = { ttl: 1, staleTtl: 30 };
    let version = 0;
    const read = () => a.cacheService.getOrSet(key, async () => ++version, options);

    expect(await read()).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(await read()).toBe(1);
    await a.cacheService.settleRefreshes();
    expect(await read()).toBe(2);

    await new Promise((resolve) => setTimeout(resolve, 1200));
    const release = gate();
    const started = gate();
    expect(await a.cacheService.getOrSet(key, async () => {
      started.open();
      await release.opened;
      return 'old';
    }, options)).toBe(2);
    await started.opened;
    await a.cacheService.invalidate(`cache:${key}`);
    release.open();
    await a.cacheService.settleRefreshes();
    expect(await cached('dashboard:trends:issues:swr')).toBe(false);
  });
});
