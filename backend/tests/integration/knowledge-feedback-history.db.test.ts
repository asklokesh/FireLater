import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';

/**
 * KB article feedback and version history against a real PostgreSQL database.
 *
 * Runs only when KB_DB_TEST_URL points at a database migrated with
 * `npm run migrate` (it creates and drops its own tenant); skipped otherwise.
 */
const DB_URL = process.env.KB_DB_TEST_URL;
if (DB_URL) process.env.DATABASE_URL = DB_URL;

describe.skipIf(!DB_URL)('KB feedback and history on PostgreSQL', () => {
  const slug = `kbdb${Date.now().toString(36)}`;
  const schema = `tenant_${slug}`;
  const MISSING_ID = '4f1b3b3e-8f52-4c53-9d0e-0d5c3b1f0a11';
  let app: FastifyInstance;
  let pool: typeof import('../../src/config/database.js')['pool'];
  let tenantService: typeof import('../../src/services/tenant.js')['tenantService'];
  type Account = { id: string; headers: { authorization: string } };
  let admin: Account;
  let readers: Account[];
  let outsider: Account;
  let articleNumber = 0;

  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;

  const addUser = async (name: string, role: string | null): Promise<Account> => {
    const [{ id }] = await q(
      `INSERT INTO ${schema}.users (email, name, password_hash, status)
       VALUES ($1, $2, 'x', 'active') RETURNING id`,
      [`${name}@${slug}.test`, name]
    );
    if (role) {
      await q(
        `INSERT INTO ${schema}.user_roles (user_id, role_id)
         SELECT $1, id FROM ${schema}.roles WHERE name = $2`,
        [id, role]
      );
    }
    return account(id, role ? [role] : []);
  };
  const account = (id: string, roles: string[]): Account => ({
    id,
    headers: { authorization: `Bearer ${app.jwt.sign({ userId: id, email: 'x@x.test', tenantSlug: slug, roles })}` },
  });

  const call = (who: Account, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
    app.inject({ method, url: `/v1/kb${url}`, headers: who.headers, payload });
  const create = async (extra: object = {}) => {
    const res = await call(admin, 'POST', '', {
      title: `Article number ${++articleNumber}`,
      content: 'First text',
      ...extra,
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string; version: number };
  };
  const counts = async (id: string) =>
    (await q(
      `SELECT helpful_count, not_helpful_count,
         (SELECT COUNT(*)::int FROM ${schema}.kb_article_feedback f WHERE f.article_id = a.id AND is_helpful) AS yes,
         (SELECT COUNT(*)::int FROM ${schema}.kb_article_feedback f WHERE f.article_id = a.id AND NOT is_helpful) AS no
       FROM ${schema}.kb_articles a WHERE id = $1`,
      [id]
    ))[0];

  beforeAll(async () => {
    pool = (await import('../../src/config/database.js')).pool;
    tenantService = (await import('../../src/services/tenant.js')).tenantService;
    const { createTestApp } = await import('../helpers.js');
    app = await createTestApp();
    await app.register((await import('../../src/middleware/validation.js')).validationPlugin);
    await app.register((await import('../../src/plugins/errorHandler.js')).default);
    await app.register((await import('../../src/routes/knowledge.js')).default, { prefix: '/v1/kb' });
    await app.ready();

    await tenantService.create({
      name: 'KB DB test',
      slug,
      adminEmail: `admin@${slug}.test`,
      adminName: 'Admin',
      adminPassword: 'Str0ng!Passw0rd#2026',
    });
    const [{ id }] = await q(`SELECT id FROM ${schema}.users LIMIT 1`);
    admin = account(id, ['admin']);
    readers = [];
    for (let i = 0; i < 8; i++) readers.push(await addUser(`reader${i}`, 'requester'));
    outsider = await addUser('outsider', null);
  }, 60000);

  afterAll(async () => {
    if (!pool) return;
    await tenantService.delete(slug).catch(() => undefined);
    await app?.close();
    await pool.end();
  });

  it('creating an article writes a version 1 history entry', async () => {
    const article = await create({ tags: [] });

    const res = await call(readers[0], 'GET', `/${article.id}/history`);

    expect(res.statusCode).toBe(200);
    const entries = res.json();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      article_id: article.id,
      version: 1,
      changed_by: admin.id,
      changed_by_name: 'Admin',
      action: 'created',
    });
    expect(entries[0].content_snapshot).toContain('First text');
    expect(Object.keys(entries[0].changes).sort()).toEqual(['content', 'status', 'title', 'type', 'visibility']);
    expect(entries[0].changes.status).toEqual({ from: null, to: 'draft' });
  });

  it('updating increments the version and records who changed which fields, newest first', async () => {
    const article = await create({ tags: ['a'] });
    const editor = await addUser(`editor${articleNumber}`, 'agent');
    // Prime the cache: the update has to invalidate it
    expect((await call(admin, 'GET', `/${article.id}/history`)).json()).toHaveLength(1);

    const first = await call(editor, 'PUT', `/${article.id}`, {
      content: 'Second text',
      status: 'published',
      tags: ['a'],
    });
    const second = await call(admin, 'PUT', `/${article.id}`, { summary: 'Short' });

    expect(first.json().version).toBe(2);
    expect(second.json().version).toBe(3);
    const entries = (await call(admin, 'GET', `/${article.id}/history`)).json();
    expect(entries.map((e: any) => [e.version, e.action])).toEqual([[3, 'updated'], [2, 'updated'], [1, 'created']]);
    expect(entries[0].changes).toEqual({ summary: { from: null, to: 'Short' } });
    expect(entries[1].changed_by).toBe(editor.id);
    // tags was sent but not changed
    expect(Object.keys(entries[1].changes).sort()).toEqual(['content', 'status']);
    expect(entries[1].changes.status).toEqual({ from: 'draft', to: 'published' });
    expect(entries[1].changes.content.from).toContain('First text');
    expect(entries[1].changes.content.to).toContain('Second text');
    expect(entries[1].content_snapshot).toContain('Second text');
    expect(entries[2].content_snapshot).toContain('First text');
  });

  it('keeps one history entry per version when updates run at the same time', async () => {
    const article = await create();

    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => call(admin, 'PUT', `/${article.id}`, { summary: `Edit ${i}` }))
    );

    expect(results.map((r) => r.statusCode)).toEqual(Array(6).fill(200));
    const entries = (await call(admin, 'GET', `/${article.id}/history`)).json();
    expect(entries.map((e: any) => e.version)).toEqual([7, 6, 5, 4, 3, 2, 1]);
    // each entry starts from the value the one before it left
    for (let i = 0; i < 5; i++) {
      expect(entries[i].changes.summary.from).toBe(entries[i + 1].changes.summary.to);
    }
  });

  it('writes no history when the update fails', async () => {
    const article = await create();
    const [before] = await q(`SELECT COUNT(*)::int AS n FROM ${schema}.kb_article_history`);

    expect((await call(admin, 'PUT', `/${MISSING_ID}`, { summary: 'x' })).statusCode).toBe(404);
    expect((await call(admin, 'PUT', `/${article.id}`, { categoryId: 'nope' })).statusCode).toBe(400);

    const [after] = await q(`SELECT COUNT(*)::int AS n FROM ${schema}.kb_article_history`);
    expect(after.n).toBe(before.n);
  });

  it('stores one vote per user, replaces it, and keeps the counts equal to the votes', async () => {
    const article = await create({ status: 'published' });
    const url = `/${article.id}/feedback`;

    const first = await call(readers[0], 'POST', url, { isHelpful: true, comment: 'Great' });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ user_id: readers[0].id, comment: 'Great', helpful_count: 1 });

    await call(readers[1], 'POST', url, { isHelpful: true });
    const changed = await call(readers[0], 'POST', url, { isHelpful: false, comment: 'Outdated' });

    expect(changed.statusCode).toBe(200);
    expect(changed.json()).toMatchObject({ helpful_count: 1, not_helpful_count: 1 });
    expect(await counts(article.id)).toEqual({ helpful_count: 1, not_helpful_count: 1, yes: 1, no: 1 });
    const stored = await q(
      `SELECT is_helpful, comment FROM ${schema}.kb_article_feedback WHERE article_id = $1 AND user_id = $2`,
      [article.id, readers[0].id]
    );
    expect(stored).toEqual([{ is_helpful: false, comment: 'Outdated' }]);
  });

  it('feedback does not count as an edit', async () => {
    const article = await create({ status: 'published' });
    const [before] = await q(`SELECT version, updated_at FROM ${schema}.kb_articles WHERE id = $1`, [article.id]);

    await call(readers[0], 'POST', `/${article.id}/feedback`, { isHelpful: true });

    const [after] = await q(`SELECT version, updated_at FROM ${schema}.kb_articles WHERE id = $1`, [article.id]);
    expect(after).toEqual(before);
  });

  it('keeps the counts right when many users vote at the same time', async () => {
    const article = await create({ status: 'published' });
    const url = `/${article.id}/feedback`;

    const results = await Promise.all(
      [...readers, ...readers].map((r, i) => call(r, 'POST', url, { isHelpful: i % 3 === 0 }))
    );

    expect(results.map((r) => r.statusCode)).toEqual(Array(16).fill(200));
    const c = await counts(article.id);
    expect(c.yes + c.no).toBe(8);
    expect([c.helpful_count, c.not_helpful_count]).toEqual([c.yes, c.no]);
  });

  it('returns 404 for a missing article and 400 for an unpublished one', async () => {
    const draft = await create();

    expect((await call(readers[0], 'POST', `/${MISSING_ID}/feedback`, { isHelpful: true })).statusCode).toBe(404);
    expect((await call(readers[0], 'POST', `/${draft.id}/feedback`, { isHelpful: true })).statusCode).toBe(400);
    expect((await call(readers[0], 'GET', `/${MISSING_ID}/history`)).statusCode).toBe(404);
    expect(await counts(draft.id)).toEqual({ helpful_count: 0, not_helpful_count: 0, yes: 0, no: 0 });
  });

  it('refuses a user without kb:read', async () => {
    const article = await create({ status: 'published' });

    expect((await call(outsider, 'POST', `/${article.id}/feedback`, { isHelpful: true })).statusCode).toBe(403);
    expect((await call(outsider, 'GET', `/${article.id}/history`)).statusCode).toBe(403);
  });
});
