import { randomUUID } from 'node:crypto';
import { expect, json, test } from './workspace';

test('change decisions, terminal outcomes and history commit together', async ({ request, operator }) => {
  const { headers } = operator;
  const change = await json(await request.post('/v1/changes', { headers, data: { title: 'Maintenance', cabRequired: true } }), 201);
  const path = '/v1/changes/' + change.id;
  const post = (action: string, data: Record<string, string> = {}, actor = headers) =>
    request.post(path + '/' + action, { headers: actor, data });
  const read = () => request.get(path, { headers }).then(response => json(response));
  const history = async () => (await json(await request.get(path + '/history', { headers }))).data;
  expect((await post('rollback', { outcomeNotes: 'Too early' })).status()).toBe(400);
  expect(await read()).toMatchObject({ status: 'draft', actual_start: null, actual_end: null, outcome: null });
  expect((await history()).length).toBe(1);
  await json(await post('submit'));
  expect((await json(await post('approve'))).status).toBe('review');
  expect((await post('schedule')).status()).toBe(400);
  expect((await post('approve')).status()).toBe(400);

  const roles = (await json(await request.get('/v1/roles', { headers }))).data;
  const email = 'second@example.test', password = randomUUID() + 'Aa1!';
  await json(await request.post('/v1/users', { headers, data: { name: 'Second reviewer', email, password, roleIds: [roles.find((r: { name: string }) => r.name === 'admin').id] } }), 201);
  const login = await json(await request.post('/v1/auth/login', { data: { tenant: operator.slug, email, password } }));
  expect((await json(await post('approve', {}, { Authorization: 'Bearer ' + login.accessToken }))).status).toBe('approved');
  expect((await post('schedule', { plannedStart: '2027-01-07T10:00:00Z', plannedEnd: '2027-01-07T09:00:00Z' })).status()).toBe(400);
  expect(await read()).toMatchObject({ status: 'approved', planned_start: null });
  await json(await post('schedule'));
  await json(await post('start'));
  const outcomes = await Promise.all([post('rollback', { outcomeNotes: 'Restored' }), post('rollback', { outcomeNotes: 'Restored' })]);
  expect(outcomes.map(r => r.status()).sort()).toEqual([200, 400]);
  expect((await post('complete')).status()).toBe(400);
  expect(await read()).toMatchObject({ status: 'rolled_back', outcome: 'rolled_back', outcome_notes: 'Restored', approval_count: 2 });
  expect((await history()).map((item: { to_status: string }) => item.to_status)).toEqual([
    'draft', 'submitted', 'review', 'approved', 'scheduled', 'implementing', 'rolled_back',
  ]);
});

test('change planning validates both dates on create and partial updates', async ({ request, operator }) => {
  const headers = operator.headers;
  const earlier = '2027-03-10T08:00:00.000Z';
  const later = '2027-03-10T09:00:00.000Z';
  const create = (plannedStart: string, plannedEnd: string) => request.post('/v1/changes', {
    headers, data: { title: 'Planned maintenance', plannedStart, plannedEnd },
  });
  expect((await create(later, earlier)).status()).toBe(400);
  const record = await json(await create(earlier, later), 201);
  const path = '/v1/changes/' + record.id;
  const update = (data: Record<string, string | null>) => request.put(path, { headers, data });
  expect((await update({ plannedStart: later })).status()).toBe(400);
  expect((await update({ plannedEnd: earlier })).status()).toBe(400);
  expect(await json(await request.get(path, { headers }))).toMatchObject({ planned_start: earlier, planned_end: later });
  expect(await json(await update({ plannedStart: null, plannedEnd: null }))).toMatchObject({ planned_start: null, planned_end: null });
});
