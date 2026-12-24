/**
 * A private copy of the product for one test file: its own freshly migrated
 * PostgreSQL database, its own Redis database, and an app serving the real route
 * table. Because nothing is shared, files using it can run in parallel.
 *
 * Needs RELEASE_TEST_DATABASE_URL (a role that may CREATE DATABASE) and
 * RELEASE_TEST_REDIS_URL, the same two variables scripts/test-local.py sets.
 *
 * The calling file must `vi.unmock('../../src/config/redis.js')`, because
 * tests/setup.ts replaces Redis with an in-memory stand-in.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import pg from 'pg';

const adminUrl = process.env.RELEASE_TEST_DATABASE_URL;
const redisUrl = process.env.RELEASE_TEST_REDIS_URL;

export const servicesAvailable = Boolean(adminUrl && redisUrl);

const backendRoot = path.resolve(__dirname, '../..');

async function adminQuery(statement: string) {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

/** Point configuration at a new database. Must run before any `src/` module is imported. */
async function isolate(label: string) {
  const database = `it_${label}_${process.pid}_${Date.now()}`;
  const databaseUrl = new URL(adminUrl!);
  databaseUrl.pathname = `/${database}`;
  const cacheUrl = new URL(redisUrl!);
  // Vitest numbers concurrent workers from 1, so no two files running together share one.
  cacheUrl.pathname = `/${Number(process.env.VITEST_POOL_ID ?? 1)}`;
  Object.assign(process.env, {
    DATABASE_URL: databaseUrl.toString(),
    REDIS_URL: cacheUrl.toString(),
    JWT_SECRET: 'integration-test-secret-at-least-32-characters',
    ENCRYPTION_KEY: 'integration-test-encryption-key-32-characters',
    LOG_LEVEL: 'fatal',
  });
  await adminQuery(`CREATE DATABASE ${database}`);
  return database;
}

export function migrate() {
  execFileSync('npx', ['tsx', 'src/migrations/run.ts'], {
    cwd: backendRoot,
    env: process.env,
    stdio: 'pipe',
  });
}

export async function startStack(label: string) {
  const database = await isolate(label);
  migrate();

  const [{ default: Fastify }, { default: jwt }, { default: cookie }, db, cache, validation, routes, errors] =
    await Promise.all([
      import('fastify'),
      import('@fastify/jwt'),
      import('@fastify/cookie'),
      import('../../src/config/database.js'),
      import('../../src/config/redis.js'),
      import('../../src/middleware/validation.js'),
      import('../../src/routes/register.js'),
      import('../../src/plugins/errorHandler.js'),
    ]);
  await cache.redis.flushdb();

  const app = Fastify();
  await app.register(cookie, { secret: process.env.JWT_SECRET });
  await app.register(jwt, { secret: process.env.JWT_SECRET!, sign: { expiresIn: '1h' } });
  await app.register(errors.default);
  await app.register(validation.validationPlugin);

  const registeredRoutes: Array<{ method: string; url: string }> = [];
  app.addHook('onRoute', (route) => {
    for (const method of [route.method].flat()) registeredRoutes.push({ method, url: route.url });
  });
  await routes.registerApiRoutes(app);
  await app.ready();

  return {
    app,
    routes: registeredRoutes,
    /** Drop everything cached, so the next read has to go to the database. */
    flushCache: () => cache.redis.flushdb(),
    async sql<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<T[]> {
      return (await db.pool.query(text, values)).rows as T[];
    },
    async close() {
      await app.close();
      await cache.redis.flushdb();
      await cache.redis.quit();
      await db.pool.end();
      await adminQuery(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    },
  };
}

export type Stack = Awaited<ReturnType<typeof startStack>>;
