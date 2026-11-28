import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import fastifyJwt from '@fastify/jwt';

/**
 * Article feedback and version history against a real PostgreSQL database,
 * through the HTTP routes with real authentication and permissions.
 *
 * Runs only when KB_DB_TEST_URL points at a database migrated with
 * `npm run migrate` (it creates and drops its own tenant); skipped otherwise.
 */
const DB_URL = process.env.KB_DB_TEST_URL;
if (DB_URL) process.env.DATABASE_URL = DB_URL;

describe.skipIf(!DB_URL)('knowledge base feedback and history on PostgreSQL', () => {
  const slug = `kbdb${Date.now().toString(36)}`;
  const schema = `tenant_${slug}`;
  let app: FastifyInstance;
  let pool: typeof import('../../src/config/database.js')['pool'];
  let tenantService: typeof import('../../src/services/tenant.js')['tenantService'];
  let adminId: string;
  let admin: string;
  let reader: { id: string; token: string };
  let outsider: string;

  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;

  async function addUser(email: string, name: string, role?: string) {
    const [user] = await q(
      `INSERT INTO ${schema}.users (email, name, status) VALUES ($1, $2, 'active') RETURNING id`,
      [email, name]
    );
    if (role) {
      await q(
        `INSERT INTO ${schema}.user_roles (user_id, role_id)
         SELECT $1, id FROM ${schema}.roles WHERE name = $2`,
        [user.id, role]
      );
    }
    const token = app.jwt.sign({ userId: user.id, tenantSlug: slug, email, roles: role ? [role] : [] } as never);
    return { id: user.id as string, token };
  }

  const call = (token: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
    app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });

  async function createArticle(extra: Record<string, unknown> = {}) {
    const res = await call(admin, 'POST', '/v1/kb', {
      title: `Reset a password ${Math.random().toString(36).slice(2)}`,
      content: 'First version',
      status: 'published',
      ...extra,
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string; title: string; version: number };
  }

  const vote = (token: string, id: string, payload: object) =>
    call(token, 'POST', `/v1/kb/${id}/feedback`, payload);

  const counts = async (id: string) =>
    (await q(`SELECT helpful_count, not_helpful_count, version FROM ${schema}.kb_articles WHERE id = $1`, [id]))[0];

  beforeAll(async () => {
    pool = (await import('../../src/config/database.js')).pool;
    tenantService = (await import('../../src/services/tenant.js')).tenantService;
    const { validationPlugin } = await import('../../src/middleware/validation.js');
    const { errorHandlerPlugin } = await import('../../src/plugins/errorHandler.js');
    const knowledgeRoutes = (await import('../../src/routes/knowledge.js')).default;

    await tenantService.create({
      name: 'KB DB test',
      slug,
      adminEmail: `admin@${slug}.test`,
      adminName: 'Admin Person',
      adminPassword: 'Str0ng!Passw0rd#2026',
    });

    app = Fastify();
    await app.register(fastifyJwt, { secret: 'kb-db-test-secret-at-least-32-characters' });
    await app.register(validationPlugin);
    await app.register(errorHandlerPlugin);
    await app.register(knowledgeRoutes, { prefix: '/v1/kb' });
    await app.ready();

    adminId = (await q(`SELECT id FROM ${schema}.users LIMIT 1`))[0].id;
    admin = app.jwt.sign({ userId: adminId, tenantSlug: slug, email: `admin@${slug}.test`, roles: ['admin'] } as never);
    reader = await addUser(`reader@${slug}.test`, 'Reader Person', 'requester');
    outsider = (await addUser(`outsider@${slug}.test`, 'No Role')).token;
  });

  afterAll(async () => {
    await app?.close();
    if (!pool) return;
    await tenantService.delete(slug).catch(() => undefined);
    await pool.end();
  });

  it('stores a vote and comment, and a second vote replaces it with matching counts', async () => {
    const { id } = await createArticle();

    const first = await vote(reader.token, id, { isHelpful: true, comment: 'Solved it' });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ user_id: reader.id, is_helpful: true, comment: 'Solved it' });
    expect(await counts(id)).toMatchObject({ helpful_count: 1, not_helpful_count: 0, version: 1 });

    const second = await vote(reader.token, id, { isHelpful: false });
    expect(second.statusCode).toBe(200);
    expect(await counts(id)).toMatchObject({ helpful_count: 0, not_helpful_count: 1, version: 1 });
    expect(
      await q(`SELECT user_id, is_helpful, comment FROM ${schema}.kb_article_feedback WHERE article_id = $1`, [id])
    ).toEqual([{ user_id: reader.id, is_helpful: false, comment: null }]);

    await vote(admin, id, { isHelpful: true });
    expect(await counts(id)).toMatchObject({ helpful_count: 1, not_helpful_count: 1 });
  });

  it('keeps counts equal to the stored votes when many users vote at once', async () => {
    const { id } = await createArticle();
    const voters = [];
    for (let i = 0; i < 12; i++) voters.push(await addUser(`v${i}-${id}@${slug}.test`, `Voter ${i}`, 'requester'));

    // every user votes twice at the same time
    const responses = await Promise.all(
      voters.flatMap((v, i) => [
        vote(v.token, id, { isHelpful: i % 3 === 0 }),
        vote(v.token, id, { isHelpful: i % 3 === 0 }),
      ])
    );

    expect(responses.map((r) => r.statusCode)).toEqual(responses.map(() => 200));
    expect(await counts(id)).toMatchObject({ helpful_count: 4, not_helpful_count: 8 });
    const [{ n }] = await q(`SELECT COUNT(*)::int AS n FROM ${schema}.kb_article_feedback WHERE article_id = $1`, [id]);
    expect(n).toBe(12);
  });

  it('returns 404 for a missing article and 400 for an unpublished one, storing nothing', async () => {
    const missing = await vote(reader.token, '00000000-0000-4000-8000-000000000000', { isHelpful: true });
    expect(missing.statusCode).toBe(404);

    const draft = await createArticle({ status: 'draft' });
    const rejected = await vote(reader.token, draft.id, { isHelpful: true });
    expect(rejected.statusCode).toBe(400);
    expect(await q(`SELECT 1 FROM ${schema}.kb_article_feedback WHERE article_id = $1`, [draft.id])).toEqual([]);
  });

  it('records creation and each update with version, user and changed fields, newest first', async () => {
    const article = await createArticle({ status: 'draft', tags: ['password'] });

    const updated = await call(admin, 'PUT', `/v1/kb/${article.id}`, {
      title: article.title, // unchanged
      content: 'Second version',
      status: 'published',
      tags: ['password', 'account'],
    });
    expect(updated.statusCode).toBe(200);
    // content is stored as sanitized HTML
    const v1 = '<p>First version</p>\n';
    const v2 = '<p>Second version</p>\n';
    expect(updated.json()).toMatchObject({ version: 2, content: v2 });

    const editor = await addUser(`editor@${slug}.test`, 'Editor Person', 'agent');
    expect((await call(editor.token, 'PUT', `/v1/kb/${article.id}`, { summary: 'Short' })).statusCode).toBe(200);

    const res = await call(reader.token, 'GET', `/v1/kb/${article.id}/history`);
    expect(res.statusCode).toBe(200);
    const history = res.json();
    expect(history.map((h: any) => [h.version, h.action, h.changed_by, h.changed_by_name])).toEqual([
      [3, 'updated', editor.id, 'Editor Person'],
      [2, 'updated', adminId, 'Admin Person'],
      [1, 'created', adminId, 'Admin Person'],
    ]);
    expect(history[0].changes).toEqual({ summary: { from: null, to: 'Short' } });
    expect(history[1].changes).toEqual({
      content: { from: v1, to: v2 },
      status: { from: 'draft', to: 'published' },
      tags: { from: ['password'], to: ['password', 'account'] },
    });
    expect(Object.keys(history[2].changes).sort()).toEqual(
      ['content', 'status', 'tags', 'title', 'type', 'visibility'].sort()
    );
    expect(history[2].changes.title).toEqual({ from: null, to: article.title });
    expect(history.map((h: any) => h.content_snapshot)).toEqual([v2, v2, v1]);
  });

  it('gives each of several simultaneous updates its own version and an unbroken chain', async () => {
    const { id } = await createArticle();

    const responses = await Promise.all(
      Array.from({ length: 8 }, (_, i) => call(admin, 'PUT', `/v1/kb/${id}`, { summary: `edit ${i}` }))
    );
    expect(responses.map((r) => r.statusCode)).toEqual(responses.map(() => 200));

    const history = (await call(admin, 'GET', `/v1/kb/${id}/history`)).json();
    expect(history.map((h: any) => h.version)).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1]);
    // each entry starts from what the entry before it left
    for (let i = 0; i < 7; i++) {
      expect(history[i].changes.summary.from).toBe(history[i + 1].changes.summary.to);
    }
  });

  it('writes no history for an update that fails', async () => {
    const first = await createArticle();
    const second = await createArticle();

    const missing = await call(admin, 'PUT', '/v1/kb/00000000-0000-4000-8000-000000000000', { summary: 'x' });
    expect(missing.statusCode).toBe(404);
    // a category id that is not a UUID is refused before anything is written
    const invalid = await call(admin, 'PUT', `/v1/kb/${second.id}`, { categoryId: 'nope' });
    expect(invalid.statusCode).toBe(400);

    for (const id of [first.id, second.id]) {
      expect((await call(admin, 'GET', `/v1/kb/${id}/history`)).json()).toHaveLength(1);
    }
  });

  it('requires kb:read, and answers 404 for the history of a missing article', async () => {
    const { id } = await createArticle();

    expect((await call(outsider, 'GET', `/v1/kb/${id}/history`)).statusCode).toBe(403);
    expect((await vote(outsider, id, { isHelpful: true })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: `/v1/kb/${id}/history` })).statusCode).toBe(401);
    expect(
      (await call(reader.token, 'GET', '/v1/kb/00000000-0000-4000-8000-000000000000/history')).statusCode
    ).toBe(404);
  });

  /** Resolves once `n` statements of this tenant are waiting for a lock. */
  async function waitingOnLock(n: number) {
    for (let attempt = 0; attempt < 200; attempt++) {
      const [{ waiting }] = await q(
        `SELECT COUNT(*)::int AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE $1`,
        [`%${schema}.%`]
      );
      if (waiting === n) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`never saw ${n} statements waiting for a lock`);
  }

  it.each([
    ['vote', (id: string) => vote(reader.token, id, { isHelpful: true })],
    ['update', (id: string) => call(admin, 'PUT', `/v1/kb/${id}`, { summary: 'Late edit' })],
  ])('leaves no rows behind when a delete overlaps a %s', async (_name, write) => {
    const { id } = await createArticle();

    // Hold the article so that the write queues for it first and the delete behind the write.
    const blocker = await pool.connect();
    let writing;
    let deleting;
    try {
      await blocker.query('BEGIN');
      await blocker.query(`SELECT 1 FROM ${schema}.kb_articles WHERE id = $1 FOR UPDATE`, [id]);
      writing = write(id).then((res) => res);
      await waitingOnLock(1);
      deleting = call(admin, 'DELETE', `/v1/kb/${id}`).then((res) => res);
      await waitingOnLock(2);
    } finally {
      await blocker.query('COMMIT');
      blocker.release();
    }

    expect((await writing).statusCode).toBe(200);
    expect((await deleting).statusCode).toBe(204);
    for (const table of ['kb_article_feedback', 'kb_article_history']) {
      expect(await q(`SELECT 1 FROM ${schema}.${table} WHERE article_id = $1`, [id])).toEqual([]);
    }
  });

  it('returns 404 when deleting an article that does not exist', async () => {
    const res = await call(admin, 'DELETE', '/v1/kb/00000000-0000-4000-8000-000000000000');
    expect(res.statusCode).toBe(404);
  });

  it('treats quotes in the id of a delete as data', async () => {
    const { id } = await createArticle();
    const before = await q(`SELECT id FROM ${schema}.kb_articles ORDER BY id`);

    for (const bad of [`${id}' OR '1'='1`, `\\'; DELETE FROM ${schema}.kb_articles; --`]) {
      const res = await call(admin, 'DELETE', `/v1/kb/${encodeURIComponent(bad)}`);
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
    }

    expect(await q(`SELECT id FROM ${schema}.kb_articles ORDER BY id`)).toEqual(before);
  });

  it('removes votes and history with the article', async () => {
    const { id } = await createArticle();
    expect((await vote(reader.token, id, { isHelpful: true })).statusCode).toBe(200);
    const tables = ['kb_article_feedback', 'kb_article_history'];
    const rows = (table: string) => q(`SELECT 1 FROM ${schema}.${table} WHERE article_id = $1`, [id]);
    for (const table of tables) expect(await rows(table)).toHaveLength(1);

    expect((await call(admin, 'DELETE', `/v1/kb/${id}`)).statusCode).toBe(204);

    for (const table of tables) expect(await rows(table)).toEqual([]);
  });
});
