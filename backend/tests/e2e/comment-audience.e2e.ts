import { randomUUID } from 'node:crypto';
import { expect, json, test } from './workspace';
import { createCommentRecords } from './record-activity';

test('public comments and staff notes retain their intended audience on every record type', async ({ request, operator }) => {
  const headers = operator.headers;
  const records = await createCommentRecords(request, headers);
  const roles = await json(await request.get('/v1/roles', { headers }));
  const adminRole = roles.data.find((r: { name: string }) => r.name === 'admin');
  const admin = await json(await request.get('/v1/roles/' + adminRole.id, { headers }));
  const readRights = admin.permissions.filter((p: { resource: string; action: string }) => p.action === 'read' && p.resource in records);
  expect(readRights).toHaveLength(4);
  const role = await json(await request.post('/v1/roles', { headers, data: {
    name: 'activity_reader', displayName: 'Activity reader', permissionIds: readRights.map((p: { id: string }) => p.id),
  } }), 201);
  const email = 'reader@example.test', password = randomUUID() + 'Aa1!';
  await json(await request.post('/v1/users', { headers, data: { email, password, name: 'Activity reader', roleIds: [role.id] } }), 201);
  const login = await json(await request.post('/v1/auth/login', { data: { tenant: operator.slug, email, password } }));
  const reader = { Authorization: 'Bearer ' + login.accessToken };
  for (const [type, id] of Object.entries(records)) {
    const path = '/v1/' + type + '/' + id + '/comments';
    for (const isInternal of [true, false]) {
      await json(await request.post(path, { headers, data: { content: isInternal ? 'Staff handoff' : 'Public progress', isInternal } }), 201);
    }
    for (const [viewer, expected] of [[headers, [true, false]], [reader, [false]], [headers, [true, false]]] as const) {
      const response = await json(await request.get(path, { headers: viewer }));
      const rows = response.data ?? response;
      expect(rows.map((c: { is_internal: boolean }) => c.is_internal).sort(), type).toEqual([...expected].sort());
    }
  }
});
