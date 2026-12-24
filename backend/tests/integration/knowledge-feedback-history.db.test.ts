import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import pg from 'pg';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import type { Pool } from 'pg';

const env = vi.hoisted(() => {
  const server = process.env.RELEASE_TEST_DATABASE_URL;
  const redis = process.env.RELEASE_TEST_REDIS_URL;
  const database = `firelater_kb_${process.pid}_${Date.now()}`;
  if (server && redis) {
    const url = new URL(server);
    url.pathname = `/${database}`;
    process.env.DATABASE_URL = url.toString();
    const cache = new URL(redis);
    cache.pathname = '/14';
    process.env.REDIS_URL = cache.toString();
    process.env.LOG_LEVEL = 'fatal';
  }
  return { server, database, enabled: Boolean(server && redis) };
});
vi.unmock('../../src/config/redis.js');

type Actor = 'editor' | 'alice' | 'bob';

describe.skipIf(!env.enabled)('knowledge article feedback and version history', () => {
  const app = Fastify();
  let pool: Pool;
  let schema: string;
  const ids = {} as Record<Actor, string>;
  const tokens = {} as Record<Actor, string>;

  const call = (who: Actor, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
    app.inject({ method, url: `/v1/kb${url}`, payload, headers: { authorization: `Bearer ${tokens[who]}` } });

  const article = async (status = 'published') => {
    const response = await call('editor', 'POST', '', {
      title: `Reset a password ${randomUUID()}`,
      content: 'Open the portal.',
      visibility: 'public',
      status,
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json() as { id: string; version: number };
  };

  const stored = async (id: string) => ({
    votes: (await pool.query(
      `SELECT user_id, is_helpful, comment FROM ${schema}.kb_article_feedback WHERE article_id=$1 ORDER BY user_id`, [id],
    )).rows,
    counts: (await pool.query(
      `SELECT helpful_count, not_helpful_count FROM ${schema}.kb_articles WHERE id=$1`, [id],
    )).rows[0],
  });

  const history = async (id: string) => {
    const response = await call('editor', 'GET', `/${id}/history`);
    expect(response.statusCode, response.body).toBe(200);
    return response.json() as {
      version: number; action: string; changed_by: string; changed_by_name: string; changed_fields: string[];
    }[];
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

  beforeAll(async () => {
    // A database of its own, set up by the repository's migration runner from empty.
    await server(`CREATE DATABASE ${env.database}`);
    execFileSync('npx', ['tsx', 'src/migrations/run.ts'], {
      cwd: path.resolve(__dirname, '../..'),
      env: { ...process.env, JWT_SECRET: 'integration-test-secret-at-least-32-characters' },
      stdio: 'pipe',
    });
    ({ pool } = await import('../../src/config/database.js'));
    await app.register(jwt, { secret: randomUUID() });
    await app.register((await import('../../src/plugins/errorHandler.js')).default);
    await app.register((await import('../../src/middleware/validation.js')).validationPlugin);
    await app.register((await import('../../src/routes/knowledge.js')).default, { prefix: '/v1/kb' });
    await app.ready();

    const { tenantService } = await import('../../src/services/tenant.js');
    const slug = `kb-${randomUUID().slice(0, 8)}`;
    const tenant = await tenantService.create({
      name: slug, slug, adminName: 'Admin', adminEmail: `admin@${slug}.test`, adminPassword: randomUUID(),
    });
    schema = tenantService.getSchemaName(slug);

    for (const [who, role] of [['editor', 'admin'], ['alice', 'requester'], ['bob', 'requester']] as const) {
      ids[who] = (await pool.query(
        `INSERT INTO ${schema}.users (name, email, status) VALUES ($1, $2, 'active') RETURNING id`,
        [who, `${who}@${slug}.test`],
      )).rows[0].id;
      await pool.query(
        `INSERT INTO ${schema}.user_roles (user_id, role_id) SELECT $1, id FROM ${schema}.roles WHERE name=$2`,
        [ids[who], role],
      );
      tokens[who] = app.jwt.sign({ userId: ids[who], tenantId: tenant.id, tenantSlug: slug, roles: [role] });
    }
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await pool?.end();
    const { redis } = await import('../../src/config/redis.js');
    await redis.quit();
    await server(`DROP DATABASE IF EXISTS ${env.database} WITH (FORCE)`);
  });

  it('stores one vote per user with its comment and keeps the counts equal to the votes', async () => {
    const { id } = await article();

    const first = await call('alice', 'POST', `/${id}/feedback`, { isHelpful: true, comment: 'Worked' });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toEqual({ helpful_count: 1, not_helpful_count: 0 });
    expect(await stored(id)).toEqual({
      votes: [{ user_id: ids.alice, is_helpful: true, comment: 'Worked' }],
      counts: { helpful_count: 1, not_helpful_count: 0 },
    });

    const second = await call('alice', 'POST', `/${id}/feedback`, { isHelpful: false });
    expect(second.json()).toEqual({ helpful_count: 0, not_helpful_count: 1 });
    expect((await stored(id)).votes).toEqual([{ user_id: ids.alice, is_helpful: false, comment: null }]);

    await call('bob', 'POST', `/${id}/feedback`, { isHelpful: true });
    expect((await stored(id)).counts).toEqual({ helpful_count: 1, not_helpful_count: 1 });
  });

  it('keeps the counts right when votes arrive together', async () => {
    const { id } = await article();
    const responses = await Promise.all([
      call('alice', 'POST', `/${id}/feedback`, { isHelpful: true }),
      call('alice', 'POST', `/${id}/feedback`, { isHelpful: false }),
      call('bob', 'POST', `/${id}/feedback`, { isHelpful: true }),
      call('editor', 'POST', `/${id}/feedback`, { isHelpful: true }),
    ]);
    expect(responses.map(r => r.statusCode)).toEqual([200, 200, 200, 200]);
    const { votes, counts } = await stored(id);
    expect(votes).toHaveLength(3);
    expect(counts).toEqual({
      helpful_count: votes.filter(v => v.is_helpful).length,
      not_helpful_count: votes.filter(v => !v.is_helpful).length,
    });
  });

  it('answers 404 for a missing article and 400 for one that is not published', async () => {
    const missing = await call('alice', 'POST', `/${randomUUID()}/feedback`, { isHelpful: true });
    expect(missing.statusCode, missing.body).toBe(404);

    for (const status of ['draft', 'review', 'archived']) {
      const { id } = await article(status);
      const response = await call('editor', 'POST', `/${id}/feedback`, { isHelpful: true });
      expect(response.statusCode, `${status}: ${response.body}`).toBe(400);
      expect((await stored(id)).votes).toEqual([]);
    }

    // A reader who may not see a draft is not told that it exists.
    const hidden = await article('draft');
    expect((await call('alice', 'POST', `/${hidden.id}/feedback`, { isHelpful: true })).statusCode).toBe(404);
  });

  it('records who created and changed an article, and which fields, newest first', async () => {
    const { id, version } = await article('draft');

    const edit = await call('editor', 'PUT', `/${id}`, { title: 'Reset a forgotten password', content: 'Open the portal.' });
    expect(edit.statusCode, edit.body).toBe(200);
    expect(edit.json().version).toBe(version + 1);
    expect(edit.json()).not.toHaveProperty('previous_row');
    expect((await call('editor', 'POST', `/${id}/submit-for-review`)).statusCode).toBe(200);
    expect((await call('editor', 'POST', `/${id}/publish`)).statusCode).toBe(200);

    const entries = await history(id);
    expect(entries.map(e => [e.version, e.action, e.changed_fields])).toEqual([
      [version + 3, 'Status: published', ['status']],
      [version + 2, 'Status: review', ['status']],
      // The content was sent again unchanged, so only the title is listed.
      [version + 1, 'Updated', ['title']],
      [version, 'Created', ['content', 'status', 'title', 'type', 'visibility']],
    ]);
    for (const entry of entries) {
      expect(entry).toMatchObject({ changed_by: ids.editor, changed_by_name: 'editor' });
      expect(entry).not.toHaveProperty('content_snapshot');
    }
  });

  it('does not credit an edit with a change committed while it was waiting', async () => {
    const { id, version } = await article('draft');
    const other = await pool.connect();
    let pending;
    try {
      await other.query('BEGIN');
      await other.query(`UPDATE ${schema}.kb_articles SET summary='Written elsewhere', version=version+1 WHERE id=$1`, [id]);
      pending = call('editor', 'PUT', `/${id}`, { tags: ['password'] }).then(response => response);
      await vi.waitFor(async () => {
        const waiting = await pool.query(
          `SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'`,
        );
        expect(waiting.rowCount).toBeGreaterThan(0);
      }, { timeout: 10_000 });
      await other.query('COMMIT');
    } finally {
      other.release();
    }
    const response = await pending;
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().version).toBe(version + 2);
    expect((await history(id))[0]).toMatchObject({ version: version + 2, changed_fields: ['tags'] });
  });

  it('records nothing for an edit refused as out of date', async () => {
    const { id, version } = await article('draft');
    const stale = await call('editor', 'PUT', `/${id}`, { title: 'Written over an old copy', expectedVersion: version + 5 });
    expect(stale.statusCode, stale.body).toBe(409);
    expect(await history(id)).toHaveLength(1);
  });
});
