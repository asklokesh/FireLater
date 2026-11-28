import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';

/**
 * Knowledge base feedback and version history against a real PostgreSQL database,
 * through the real routes, permission checks and service.
 *
 * Runs only when KB_DB_TEST_URL points at a database migrated with
 * `npm run migrate` (it creates and drops its own tenant); skipped otherwise.
 */
const DB_URL = process.env.KB_DB_TEST_URL;
if (DB_URL) process.env.DATABASE_URL = DB_URL;

type Pool = typeof import('../../src/config/database.js')['pool'];
type TenantService = typeof import('../../src/services/tenant.js')['tenantService'];

describe.skipIf(!DB_URL)('KB feedback and history on PostgreSQL', () => {
  const slug = `kbdb${Date.now().toString(36)}`;
  const schema = `tenant_${slug}`;
  const missingId = '00000000-0000-4000-8000-000000000000';
  const html = (text: string) => `<p>${text}</p>\n`;
  let pool: Pool;
  let tenantService: TenantService;
  let app: FastifyInstance;
  let adminId: string;
  let readerId: string;
  let admin: string;
  let reader: string;
  let noRole: string;

  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;

  const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, token: string, payload?: object) =>
    app.inject({ method, url: `/v1/kb${url}`, headers: { authorization: `Bearer ${token}` }, payload });

  const createArticle = async (title: string, extra: object = {}) => {
    const res = await call('POST', '', admin, { title, content: 'First content', ...extra });
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string; version: number };
  };

  const vote = (articleId: string, token: string, body: object) =>
    call('POST', `/${articleId}/feedback`, token, body);

  const counts = async (articleId: string) =>
    (
      await q(
        `SELECT a.helpful_count, a.not_helpful_count,
           (SELECT COUNT(*)::int FROM ${schema}.kb_article_feedback f WHERE f.article_id = a.id AND f.is_helpful) AS yes,
           (SELECT COUNT(*)::int FROM ${schema}.kb_article_feedback f WHERE f.article_id = a.id AND NOT f.is_helpful) AS no
         FROM ${schema}.kb_articles a WHERE a.id = $1`,
        [articleId]
      )
    )[0];

  const addUser = async (name: string, role?: string) => {
    const [user] = await q(
      `INSERT INTO ${schema}.users (email, name, password_hash, status) VALUES ($1, $2, 'x', 'active') RETURNING id`,
      [`${name}@${slug}.test`, name]
    );
    if (role) {
      await q(
        `INSERT INTO ${schema}.user_roles (user_id, role_id) SELECT $1, id FROM ${schema}.roles WHERE name = $2`,
        [user.id, role]
      );
    }
    return user.id as string;
  };

  beforeAll(async () => {
    pool = (await import('../../src/config/database.js')).pool;
    tenantService = (await import('../../src/services/tenant.js')).tenantService;

    const Fastify = (await import('fastify')).default;
    const jwt = (await import('@fastify/jwt')).default;
    app = Fastify();
    await app.register((await import('@fastify/cookie')).default);
    await app.register(jwt, { secret: process.env.JWT_SECRET! });
    await app.register((await import('../../src/plugins/errorHandler.js')).errorHandlerPlugin);
    await app.register((await import('../../src/middleware/validation.js')).validationPlugin);
    await app.register((await import('../../src/routes/auth.js')).default, { prefix: '/v1/auth' });
    await app.register((await import('../../src/routes/knowledge.js')).default, { prefix: '/v1/kb' });
    await app.ready();

    // The product's own path for a new tenant and its first account: register, then log in
    const account = { email: `admin@${slug}.test`, password: 'Str0ng!Passw0rd#2026' };
    const registered = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      payload: {
        tenantName: 'KB test',
        tenantSlug: slug,
        adminEmail: account.email,
        adminName: 'Admin',
        adminPassword: account.password,
      },
    });
    expect(registered.statusCode).toBe(201);
    const login = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: slug, ...account } });
    expect(login.statusCode).toBe(200);
    admin = login.json().accessToken;

    adminId = (await q(`SELECT id FROM ${schema}.users LIMIT 1`))[0].id;
    readerId = await addUser('reader', 'requester');
    const noRoleId = await addUser('norole');

    const sign = (userId: string, roles: string[]) =>
      app.jwt.sign({ userId, tenantId: 't', tenantSlug: slug, email: 'u@kb.test', roles });
    reader = sign(readerId, ['requester']);
    noRole = sign(noRoleId, []);
  });

  afterAll(async () => {
    await app?.close();
    if (!pool) return;
    await tenantService.delete(slug).catch(() => undefined);
    await pool.end();
  });

  it('stores a vote and comment for the signed-in user (kb:read is enough)', async () => {
    const { id } = await createArticle('Vote storage article', { status: 'published' });

    const res = await vote(id, reader, { isHelpful: true, comment: 'Solved it' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      article_id: id,
      user_id: readerId,
      is_helpful: true,
      comment: 'Solved it',
      helpful_count: 1,
      not_helpful_count: 0,
    });
    expect(
      await q(`SELECT user_id, is_helpful, comment FROM ${schema}.kb_article_feedback WHERE article_id = $1`, [id])
    ).toEqual([{ user_id: readerId, is_helpful: true, comment: 'Solved it' }]);
  });

  it('replaces a second vote from the same user and keeps the counts equal to the votes', async () => {
    const { id } = await createArticle('Vote replacement article', { status: 'published' });
    // Warm the article cache so a stale count would show
    expect((await call('GET', `/${id}`, reader)).json().helpful_count).toBe(0);

    await vote(id, reader, { isHelpful: true, comment: 'Good' });
    await vote(id, admin, { isHelpful: true });
    expect((await call('GET', `/${id}`, reader)).json().helpful_count).toBe(2);

    const second = await vote(id, reader, { isHelpful: false });

    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ is_helpful: false, comment: null, helpful_count: 1, not_helpful_count: 1 });
    expect(await counts(id)).toEqual({ helpful_count: 1, not_helpful_count: 1, yes: 1, no: 1 });
    expect((await call('GET', `/${id}`, reader)).json()).toMatchObject({ helpful_count: 1, not_helpful_count: 1 });
  });

  it('keeps one vote per user and correct counts under concurrent votes', async () => {
    const { id } = await createArticle('Concurrent voting article', { status: 'published' });
    const voters = await Promise.all(Array.from({ length: 8 }, (_, i) => addUser(`voter${i}`, 'requester')));
    const tokens = voters.map((userId) =>
      app.jwt.sign({ userId, tenantId: 't', tenantSlug: slug, email: 'v@kb.test', roles: ['requester'] })
    );

    const responses = await Promise.all(
      tokens.flatMap((token, i) => [
        vote(id, token, { isHelpful: i % 2 === 0 }),
        vote(id, token, { isHelpful: i % 2 === 0 }),
      ])
    );

    expect(responses.map((r) => r.statusCode)).toEqual(Array(16).fill(200));
    expect(await counts(id)).toEqual({ helpful_count: 4, not_helpful_count: 4, yes: 4, no: 4 });
  });

  it('serves the article and the article list with the author, so the page can show the counts', async () => {
    const { id } = await createArticle('Readable article', { status: 'published' });

    const one = await call('GET', `/${id}`, reader);
    const list = await call('GET', '?status=published', reader);

    expect(one.statusCode).toBe(200);
    expect(one.json().author).toMatchObject({ id: adminId, name: 'Admin' });
    expect(list.statusCode).toBe(200);
    expect(list.json().data.find((a: any) => a.id === id).author).toMatchObject({ id: adminId });
  });

  it('returns 404 for feedback on a missing article', async () => {
    expect((await vote(missingId, reader, { isHelpful: true })).statusCode).toBe(404);
  });

  it('returns 400 for feedback on an article that is not published, storing nothing', async () => {
    for (const status of ['draft', 'archived']) {
      const { id } = await createArticle(`Unpublished ${status} article`, { status });

      const res = await vote(id, reader, { isHelpful: true });

      expect(res.statusCode).toBe(400);
      expect(await counts(id)).toEqual({ helpful_count: 0, not_helpful_count: 0, yes: 0, no: 0 });
    }
  });

  it('rejects an invalid body or article id and a user without kb:read', async () => {
    const { id } = await createArticle('Validation target article', { status: 'published' });

    expect((await vote(id, reader, {})).statusCode).toBe(400);
    expect((await vote(id, reader, { isHelpful: 'yes' })).statusCode).toBe(400);
    expect((await vote('not-a-uuid', reader, { isHelpful: true })).statusCode).toBe(400);
    expect((await vote(id, noRole, { isHelpful: true })).statusCode).toBe(403);
    expect((await call('GET', `/${id}/history`, noRole)).statusCode).toBe(403);
    expect((await call('GET', '/not-a-uuid/history', reader)).statusCode).toBe(400);
    expect(await counts(id)).toEqual({ helpful_count: 0, not_helpful_count: 0, yes: 0, no: 0 });
  });

  it('records creation and updates, and returns them newest first', async () => {
    const article = await createArticle('History subject article', { tags: ['vpn'] });
    expect(article.version).toBe(1);

    // Warm the history cache so a stale list would show
    expect((await call('GET', `/${article.id}/history`, reader)).json()).toHaveLength(1);

    const first = await call('PUT', `/${article.id}`, admin, {
      title: 'History subject article, revised',
      content: 'Second content',
      tags: ['vpn'],
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().version).toBe(2);
    const second = await call('PUT', `/${article.id}`, admin, { status: 'published' });
    expect(second.json().version).toBe(3);

    const res = await call('GET', `/${article.id}/history`, reader);

    expect(res.statusCode).toBe(200);
    const history = res.json();
    expect(history.map((h: any) => [h.version, h.action])).toEqual([
      [3, 'updated'],
      [2, 'updated'],
      [1, 'created'],
    ]);
    for (const entry of history) {
      expect(entry).toMatchObject({ article_id: article.id, changed_by: adminId, changed_by_name: 'Admin' });
    }
    expect(history[0].changes).toEqual({ status: { old: 'draft', new: 'published' } });
    // tags were sent unchanged, so they are not a changed field
    expect(history[1].changes).toEqual({
      title: { old: 'History subject article', new: 'History subject article, revised' },
      // content is recorded as stored, after the markdown sanitizer
      content: { old: html('First content'), new: html('Second content') },
    });
    expect(history[1].content_snapshot).toBe(html('Second content'));
    expect(history[2].changes).toMatchObject({
      title: { old: null, new: 'History subject article' },
      content: { old: null, new: html('First content') },
      tags: { old: null, new: ['vpn'] },
    });
    expect(history[2].changes).not.toHaveProperty('summary');
    expect(history[2].content_snapshot).toBe(html('First content'));
  });

  it('records the user who made each change', async () => {
    const { id } = await createArticle('Two editors article');
    const editorId = await addUser('editor', 'agent');
    const editor = app.jwt.sign({ userId: editorId, tenantId: 't', tenantSlug: slug, email: 'e@kb.test', roles: ['agent'] });

    expect((await call('PUT', `/${id}`, editor, { summary: 'Added by the editor' })).statusCode).toBe(200);

    const history = (await call('GET', `/${id}/history`, reader)).json();
    expect(history.map((h: any) => h.changed_by)).toEqual([editorId, adminId]);
  });

  it('gives concurrent updates distinct versions, each recording the value it replaced', async () => {
    const { id } = await createArticle('Concurrent edit article');

    const responses = await Promise.all(
      Array.from({ length: 8 }, (_, i) => call('PUT', `/${id}`, admin, { summary: `edit ${i}` }))
    );

    expect(responses.map((r) => r.statusCode)).toEqual(Array(8).fill(200));
    const history = (await call('GET', `/${id}/history`, reader)).json().reverse();
    expect(history.map((h: any) => h.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    for (let i = 2; i < history.length; i++) {
      expect(history[i].changes.summary.old).toBe(history[i - 1].changes.summary.new);
    }
  });

  it('writes no history for a failed update and returns 404 for a missing article', async () => {
    const before = (await q(`SELECT COUNT(*)::int AS n FROM ${schema}.kb_article_history`))[0].n;

    expect((await call('PUT', `/${missingId}`, admin, { summary: 'nothing' })).statusCode).toBe(404);
    expect((await call('GET', `/${missingId}/history`, reader)).statusCode).toBe(404);

    expect((await q(`SELECT COUNT(*)::int AS n FROM ${schema}.kb_article_history`))[0].n).toBe(before);
  });
});
