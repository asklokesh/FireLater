import { expect, json, register, test } from './workspace';

test('change assignment persists the selected workspace group and active implementer', async ({ request, operator }) => {
  const { headers } = operator;
  const group = await json(await request.post('/v1/groups', { headers, data: { name: 'Release engineering' } }), 201);
  const roles = await json(await request.get('/v1/roles', { headers }));
  const agent = roles.data.find((row: { name: string }) => row.name === 'agent');
  const user = await json(await request.post('/v1/users', { headers, data: {
    name: 'Release lead', email: 'lead@example.test', roleIds: [agent.id],
  } }), 201);
  const selection = { assignedGroup: group.id, implementerId: user.id };
  const draft = { title: 'Assign workspace release lead', type: 'standard' };
  const created = await json(await request.post('/v1/changes', { headers, data: { ...draft, ...selection } }), 201);
  const path = '/v1/changes/' + created.id;
  const read = () => request.get(path, { headers }).then(response => json(response));
  expect(created).toMatchObject({ status: 'draft', assigned_group: group.id, implementer_id: user.id });
  expect(await read()).toMatchObject({ assigned_group_name: group.name, implementer_name: user.name });

  const foreign = await register(request);
  const otherGroup = await json(await request.post('/v1/groups', { headers: foreign.headers, data: { name: 'Other engineering' } }), 201);
  for (const data of [{ assignedGroup: otherGroup.id }, { implementerId: foreign.userId }]) {
    expect((await request.post('/v1/changes', { headers, data: { ...draft, ...data } })).status()).toBe(400);
    expect((await request.put(path, { headers, data })).status()).toBe(400);
  }
  expect((await request.get(path, { headers: foreign.headers })).status()).toBe(404);
  expect(await read()).toMatchObject({ assigned_group: group.id, implementer_id: user.id });
  const closed = await json(await request.post('/v1/users', { headers, data: {
    name: 'Inactive user', email: 'inactive@example.test', status: 'inactive',
  } }), 201);
  expect((await request.put(path, { headers, data: { implementerId: closed.id } })).status()).toBe(400);
  const activeUsers = await json(await request.get('/v1/users', { headers, params: { status: 'active', search: user.name } }));
  expect(activeUsers.data.map((row: { id: string }) => row.id)).toEqual([user.id]);

  await json(await request.put(path, { headers, data: { assignedGroup: null, implementerId: null } }));
  expect(await read()).toMatchObject({ assigned_group: null, implementer_id: null });
  await json(await request.put(path, { headers, data: selection }));
  await json(await request.post(path + '/submit', { headers }));
  await json(await request.post(path + '/approve', { headers }));
  await json(await request.post(path + '/schedule', { headers, data: {} }));
  await json(await request.post(path + '/start', { headers }));
  expect(await read()).toMatchObject({ status: 'implementing', assigned_group: group.id, implementer_id: user.id });
});
