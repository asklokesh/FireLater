import { expect, json, test } from './workspace';

test('work queues search before pagination and enforce native filters', async ({ request, operator }) => {
  const { headers, userId } = operator;
  const list = (path: string, params: Record<string, string | number>) =>
    request.get('/v1/' + path, { headers, params }).then((response) => json(response));
  const create = (path: string, data: Record<string, unknown>) =>
    request.post('/v1/' + path, { headers, data }).then((response) => json(response, 201));

  const application = await create('applications', { name: 'Site network', tier: 'P1' });
  const change = await create('changes', {
    applicationId: application.id,
    title: 'Network rollover',
    riskLevel: 'critical',
    plannedStart: '2027-01-01T12:00:00Z',
    plannedEnd: '2027-01-09T12:00:00Z',
  });
  await create('changes', { title: 'Network upgrade', riskLevel: 'low' });
  await create('changes', { title: 'Data center move', riskLevel: 'critical' });
  const filtered = await list('changes', { search: 'netWORK', risk_level: 'critical', per_page: 1 });
  expect(filtered.data).toHaveLength(1);
  expect(filtered.data[0].id).toBe(change.id);
  expect(filtered.pagination).toMatchObject({ total: 1, totalPages: 1, perPage: 1 });
  expect((await list('changes', { search: change.change_number, per_page: 1 })).data[0].id).toBe(change.id);
  expect(
    (await list('changes', { start_date: '2027-01-06', end_date: '2027-01-06' })).data.map(
      (r: { id: string }) => r.id,
    ),
  ).toEqual([change.id]);
  expect((await list('changes', { start_date: '2027-02-06', end_date: '2027-02-06' })).pagination.total).toBe(
    0,
  );

  const assigned = await create('issues', {
    title: 'Assigned workstation issue',
    assignedTo: userId,
    applicationId: application.id,
  });
  const available = await create('issues', { title: 'Unassigned workstation issue' });
  expect(
    (await list('issues', { assigned_to: 'me', search: 'workstation' })).data.map(
      (r: { id: string }) => r.id,
    ),
  ).toEqual([assigned.id]);
  expect(
    (await list('issues', { assigned_to: 'unassigned', search: 'workstation' })).data.map(
      (r: { id: string }) => r.id,
    ),
  ).toEqual([available.id]);

  for (const [queue, id] of [
    ['issues', assigned.id],
    ['changes', change.id],
  ]) {
    const scoped = await list(queue, { application_id: application.id, active_only: 'true', per_page: 1 });
    expect(scoped.data[0].id).toBe(id);
    expect(scoped.pagination.total).toBe(1);
  }

  await create('problems', { title: 'Cooling reactive fault', problemType: 'reactive' });
  const proactive = await create('problems', { title: 'Cooling fan inspection', problemType: 'proactive' });
  const problems = await list('problems', { search: 'cooling', per_page: 1 });
  expect(problems.pagination).toMatchObject({ total: 2, totalPages: 2 });
  expect(problems.summary.open).toBe(2);
  expect((await list('problems', { problem_type: 'proactive' })).data[0].id).toBe(proactive.id);
  const item = await create('catalog/items', {
    name: 'Hardware diagnostics',
    formSchema: { fields: [{ name: 'device', label: 'Device', type: 'text' }] },
    isActive: true,
  });
  const record = await create('requests', { catalogItemId: item.id, formData: { device: 'workstation' } });
  const requests = await list('requests', { search: 'hardware DIAGNOSTICS', per_page: 1 });
  expect(requests.data[0].id).toBe(record.id);
  expect(requests.pagination.total).toBe(1);
});
