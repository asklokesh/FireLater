import { randomUUID } from 'node:crypto';
import { expect, json, register, test } from './workspace';

test('knowledge access follows publication, audience and editorial ownership across all read paths', async ({ request, operator }) => {
  const admin = operator.headers;
  const roles = (await json(await request.get('/v1/roles', { headers: admin }))).data;
  const permissions = (await json(await request.get('/v1/roles/' + roles.find((r: { name: string }) => r.name === 'admin').id, { headers: admin }))).permissions;
  async function customRole(name: string, rights: string[]) {
    const ids = permissions.filter((p: { resource: string; action: string }) => rights.includes(p.resource + ':' + p.action)).map((p: { id: string }) => p.id);
    expect(ids).toHaveLength(rights.length);
    return (await json(await request.post('/v1/roles', { headers: admin, data: { name, displayName: name, permissionIds: ids } }), 201)).id;
  }
  async function user(name: string, role: string) {
    const email = name + '@example.test';
    const password = randomUUID() + 'Aa1!';
    const account = await json(await request.post('/v1/users', { headers: admin, data: { name, email, password, roleIds: [role] } }), 201);
    const login = await json(await request.post('/v1/auth/login', { data: { email, password, tenant: operator.slug } }));
    return { id: account.id, headers: { Authorization: 'Bearer ' + login.accessToken } };
  }
  const readRole = await customRole('reader', ['kb:read', 'issues:read', 'problems:read']);
  const reviewRole = await customRole('reviewer', ['kb:read', 'kb:review']);
  const reader = await user('reader', readRole);
  const requester = await user('requester', roles.find((r: { name: string }) => r.name === 'requester').id);
  const author = await user('writer', roles.find((r: { name: string }) => r.name === 'agent').id);
  const reviewer = await user('reviewer', reviewRole);
  const category = (await json(await request.get('/v1/kb/categories', { headers: admin }))).categories[0];
  const issue = await json(await request.post('/v1/issues', { headers: admin, data: { title: 'Service interruption' } }), 201);
  const problem = await json(await request.post('/v1/problems', { headers: admin, data: { title: 'Related service problem' } }), 201);
  const subjects = { relatedIssueId: issue.id, relatedProblemId: problem.id };
  const create = async (title: string, visibility: string, status: string) =>
    json(await request.post('/v1/kb', { headers: admin, data: { title: 'Handbook ' + title, content: title, visibility, status, categoryId: category.id, ...subjects } }), 201);
  const publicArticle = await create('public guide','public','published');
  const internal = await create('internal guide','internal','published');
  const restricted = await create('restricted guide','restricted','published');
  const draft = await create('draft guide','public','draft');
  const review = await create('review guide','restricted','review');
  const own = await json(await request.post('/v1/kb', { headers: author.headers, data: { title: 'Handbook author notes', content: 'Working notes', visibility: 'restricted' } }), 201);
  await json(await request.put('/v1/kb/' + draft.id, { headers: admin, data: { reviewerId: reviewer.id } }));
  const read = (path: string, headers = reader.headers) => request.get(path, { headers });
  const ids = (rows: { id: string }[]) => rows.map(row => row.id).sort();
  for (const path of ['/v1/kb?q=handbook','/v1/kb/search?q=handbook','/v1/kb/issue/' + issue.id, '/v1/kb/problem/' + problem.id]) {
    expect(ids((await json(await read(path))).data), path).toEqual([publicArticle.id]);
  }
  const extraIssue = await json(await request.post('/v1/issues', { headers: admin, data: { title: 'Additional linked interruption' } }), 201);
  for (const item of [publicArticle, restricted]) {
    await json(await request.post('/v1/kb/' + item.id + '/link', { headers: admin, data: { issueId: extraIssue.id } }));
  }
  expect(ids((await json(await read('/v1/kb/issue/' + extraIssue.id))).data)).toEqual([publicArticle.id]);
  expect((await json(await read('/v1/kb?q=handbook', admin))).pagination.total).toBe(6);
  expect((await json(await read('/v1/kb?q=handbook'))).pagination.total).toBe(1);
  const filtered = await json(await request.post('/v1/search/query', { headers: reader.headers, data: {
    entityTypes: ['knowledge'], filters: { op: 'or', conditions: [
      { field: 'visibility', operator: 'eq', value: 'restricted' }, { field: 'status', operator: 'eq', value: 'draft' },
    ] },
  } }));
  expect(filtered).toMatchObject({ total: 0, results: [], facets: { status: [] } });
  const search = () => read('/v1/search?q=handbook&types=knowledge').then(response => json(response));
  expect((await search()).total).toBe(1);
  expect(ids((await search()).results)).toEqual([publicArticle.id]);
  expect(ids((await json(await read('/v1/search/suggest?q=handbo&limit=10'))).records)).toEqual([publicArticle.id]);
  expect((await json(await read('/v1/kb?status=draft'))).pagination.total).toBe(0);
  expect(Number((await json(await read('/v1/kb/categories'))).categories.find((c: { id: string }) => c.id === category.id).article_count)).toBe(1);

  const detail = '/v1/kb/' + publicArticle.id;
  expect((await read(detail, requester.headers)).status()).toBe(200);
  expect((await read('/v1/kb/' + internal.id, requester.headers)).status()).toBe(404);
  expect((await read('/v1/kb/' + internal.id, author.headers)).status()).toBe(200);
  for (const article of [draft, review, restricted, internal, own]) {
    for (const path of ['/v1/kb/' + article.id, '/v1/kb/slug/' + article.slug, '/v1/kb/' + article.id + '/history']) {
      expect((await read(path)).status(), path).toBe(404);
    }
    expect((await request.post('/v1/kb/' + article.id + '/feedback', { headers: reader.headers, data: { isHelpful: true } })).status()).toBe(404);
  }
  expect((await json(await read(detail + '/history')))[0]).not.toHaveProperty('content_snapshot');
  expect(await json(await request.post(detail + '/feedback', { headers: reader.headers, data: { isHelpful: true } }))).toMatchObject({ helpful_count: 1 });
  expect((await read('/v1/kb/' + own.id, author.headers)).status()).toBe(200);
  expect((await request.post('/v1/kb/' + own.id + '/feedback', { headers: author.headers, data: { isHelpful: true } })).status()).toBe(400);
  expect((await read('/v1/kb/' + restricted.id, author.headers)).status()).toBe(404);
  expect((await request.put('/v1/kb/' + restricted.id, { headers: author.headers, data: { reviewerId: author.id } })).status()).toBe(404);
  expect((await read('/v1/kb/' + draft.id, reviewer.headers)).status()).toBe(200);
  expect((await read('/v1/kb/' + review.id, reviewer.headers)).status()).toBe(200);
  expect((await read('/v1/kb/' + own.id, reviewer.headers)).status()).toBe(404);
  await json(await request.post('/v1/kb/' + own.id + '/submit-for-review', { headers: author.headers }));
  expect((await read('/v1/kb/' + own.id, reviewer.headers)).status()).toBe(200);
  await json(await request.post('/v1/kb/' + own.id + '/publish', { headers: admin }));
  expect((await read('/v1/kb/' + own.id, reviewer.headers)).status()).toBe(404);

  await json(await request.put(detail, { headers: admin, data: { visibility: 'restricted' } }));
  expect((await read(detail)).status()).toBe(404);
  expect((await search()).total).toBe(0);
  expect(ids((await json(await read('/v1/kb/search?q=handbook'))).data)).toEqual([]);
  const other = await register(request);
  expect((await read(detail, other.headers)).status()).toBe(404);
});
