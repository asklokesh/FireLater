import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';

/**
 * Knowledge base article page against a real PostgreSQL database.
 *
 * Runs only when AUDIT_DB_TEST_URL (the database test switch shared with
 * audit-chain.db.test.ts) points at a database migrated with `npm run migrate`
 * (it creates and drops its own tenant); skipped otherwise.
 * Covers what mocked unit tests cannot: the SQL really runs, so column names,
 * the vote counters, row locking and the recorded history are checked.
 */
const DB_URL = process.env.AUDIT_DB_TEST_URL;
if (DB_URL) process.env.DATABASE_URL = DB_URL;

// Real routes, validation and services; authentication is replaced by two test headers.
vi.mock('../../src/middleware/auth.js', () => ({
  requirePermission: () => async (request: { user?: unknown; headers: Record<string, unknown> }) => {
    request.user = {
      userId: request.headers['x-test-user'],
      tenantSlug: request.headers['x-test-tenant'],
      email: 'test@kb.test',
      roles: ['requester'],
    };
  },
}));

type Db = {
  pool: typeof import('../../src/config/database.js')['pool'];
  tenantService: typeof import('../../src/services/tenant.js')['tenantService'];
};

describe.skipIf(!DB_URL)('knowledge base article page on PostgreSQL', () => {
  const slug = `kbdb${Date.now().toString(36)}`;
  const schema = `tenant_${slug}`;
  const avatar = 'https://example.test/ada.png';
  let db: Db;
  let app: FastifyInstance;
  let admin: string;
  let rita: string;
  let remy: string;
  let edgar: string;
  let articleId: string;

  const q = async (sql: string, params: unknown[] = []) => (await db.pool.query(sql, params)).rows;
  const call = (user: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
    app.inject({ method, url, payload, headers: { 'x-test-user': user, 'x-test-tenant': slug } });
  const vote = (user: string, payload: object, id = articleId) =>
    call(user, 'POST', `/v1/kb/${id}/feedback`, payload);
  /** Counters on the article next to what the stored votes add up to. */
  const tally = async () =>
    (
      await q(
        `SELECT a.helpful_count, a.not_helpful_count,
                COUNT(f.*) FILTER (WHERE f.is_helpful)::int AS stored_helpful,
                COUNT(f.*) FILTER (WHERE NOT f.is_helpful)::int AS stored_not_helpful
         FROM ${schema}.kb_articles a
         LEFT JOIN ${schema}.kb_article_feedback f ON f.article_id = a.id
         WHERE a.id = $1 GROUP BY a.id`,
        [articleId]
      )
    )[0];

  beforeAll(async () => {
    db = {
      pool: (await import('../../src/config/database.js')).pool,
      tenantService: (await import('../../src/services/tenant.js')).tenantService,
    };
    await db.tenantService.create({
      name: 'KB DB test',
      slug,
      adminEmail: `admin@${slug}.test`,
      adminName: 'Ada Admin',
      adminPassword: 'Str0ng!Passw0rd#2026',
    });
    admin = (await q(`UPDATE ${schema}.users SET avatar_url = $1 RETURNING id`, [avatar]))[0].id;
    const addUser = async (name: string) =>
      (
        await q(
          `INSERT INTO ${schema}.users (email, name, status) VALUES ($1, $2, 'active') RETURNING id`,
          [`${name}@${slug}.test`, name]
        )
      )[0].id as string;
    rita = await addUser('rita');
    remy = await addUser('remy');
    edgar = await addUser('edgar');

    const { validationPlugin } = await import('../../src/middleware/validation.js');
    const { default: knowledgeRoutes } = await import('../../src/routes/knowledge.js');
    app = Fastify();
    await app.register(validationPlugin);
    await app.register(knowledgeRoutes, { prefix: '/v1/kb' });
    await app.ready();

    const created = await call(admin, 'POST', '/v1/kb', {
      title: 'Printer setup guide',
      content: 'Plug it in',
      status: 'published',
    });
    expect(created.statusCode).toBe(201);
    articleId = created.json().id;
  });

  afterAll(async () => {
    await app?.close();
    if (!db) return;
    await db.tenantService.delete(slug).catch(() => undefined);
    await db.pool.end();
  });

  it('the article list page loads, with the author and avatar', async () => {
    const res = await call(rita, 'GET', '/v1/kb');

    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual([
      expect.objectContaining({
        title: 'Printer setup guide',
        author: expect.objectContaining({ name: 'Ada Admin', avatar }),
      }),
    ]);
  });

  it('the article page loads the article that shows the helpful buttons', async () => {
    const res = await call(rita, 'GET', `/v1/kb/${articleId}`);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      status: 'published',
      author: { name: 'Ada Admin', avatar },
    });
  });

  it('the article page refetch shows the new counts, also after a replaced vote', async () => {
    expect((await vote(rita, { isHelpful: true, comment: 'worked' })).statusCode).toBe(200);
    expect((await vote(remy, { isHelpful: false })).statusCode).toBe(200);
    expect((await vote(edgar, { isHelpful: true })).statusCode).toBe(200);

    const first = await call(rita, 'GET', `/v1/kb/${articleId}`);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ helpful_count: 2, not_helpful_count: 1 });

    expect((await vote(rita, { isHelpful: false, comment: 'changed my mind' })).statusCode).toBe(200);

    const second = await call(rita, 'GET', `/v1/kb/${articleId}`);
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ helpful_count: 1, not_helpful_count: 2 });
    expect(
      await q(
        `SELECT is_helpful, comment FROM ${schema}.kb_article_feedback WHERE article_id = $1 AND user_id = $2`,
        [articleId, rita]
      )
    ).toEqual([{ is_helpful: false, comment: 'changed my mind' }]);
  });

  it('votes sent at the same time leave the counters equal to the stored votes', async () => {
    const results = await Promise.all(
      [admin, rita, remy, edgar, admin, rita, remy, edgar].map((user, i) =>
        vote(user, { isHelpful: i % 3 === 0 })
      )
    );

    expect(results.map((r) => r.statusCode)).toEqual(Array(8).fill(200));
    const counts = await tally();
    expect(counts.helpful_count).toBe(counts.stored_helpful);
    expect(counts.not_helpful_count).toBe(counts.stored_not_helpful);
    expect(counts.stored_helpful + counts.stored_not_helpful).toBe(4);
  });

  it('feedback is 404 for a missing article and 400 for a draft', async () => {
    const missing = await vote(rita, { isHelpful: true }, '99999999-9999-4999-8999-999999999999');
    expect(missing.statusCode).toBe(404);

    const draft = await call(admin, 'POST', '/v1/kb', { title: 'Draft guide', content: 'Not yet' });
    expect((await vote(rita, { isHelpful: true }, draft.json().id)).statusCode).toBe(400);
  });

  it('the history tab loads the article and its changes, newest first', async () => {
    const edit = await call(edgar, 'PUT', `/v1/kb/${articleId}`, { title: 'Printer setup guide v2' });
    expect(edit.statusCode).toBe(200);
    expect(edit.json().version).toBe(2);

    const page = await call(rita, 'GET', `/v1/kb/${articleId}`);
    expect(page.statusCode).toBe(200);
    expect(page.json().title).toBe('Printer setup guide v2');

    const history = await call(rita, 'GET', `/v1/kb/${articleId}/history`);
    expect(history.statusCode).toBe(200);
    expect(history.json()).toMatchObject([
      {
        version: 2,
        action: 'updated',
        changed_by: edgar,
        changed_by_name: 'edgar',
        changes: { title: { from: 'Printer setup guide', to: 'Printer setup guide v2' } },
      },
      {
        version: 1,
        action: 'created',
        changed_by: admin,
        changed_by_name: 'Ada Admin',
        changes: { title: { from: null, to: 'Printer setup guide' } },
      },
    ]);
    expect(Object.keys(history.json()[0].changes)).toEqual(['title']);
  });

  it('edits sent at the same time each get their own version and history entry', async () => {
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        call(admin, 'PUT', `/v1/kb/${articleId}`, { summary: `parallel ${n}` })
      )
    );

    expect(results.map((r) => r.json().version).sort()).toEqual([3, 4, 5, 6, 7]);
    const history = (await call(rita, 'GET', `/v1/kb/${articleId}/history`)).json();
    expect(history.map((e: { version: number }) => e.version)).toEqual([7, 6, 5, 4, 3, 2, 1]);
  });
});
