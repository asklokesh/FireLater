import { expect, json, test } from './workspace';

test('independent problem edits merge while stale text and analysis edits retain the winner', async ({
  request,
  operator,
}) => {
  const { headers } = operator;
  const issue = await json(
    await request.post('/v1/problems', { headers, data: { title: 'Original problem', priority: 'medium' } }),
    201,
  );
  const path = '/v1/problems/' + issue.id;
  const save = (data: Record<string, unknown>) => request.put(path, { headers, data });
  await json(await save({ title: 'Latest problem title', expectedFields: { title: 'Original problem' } }));
  await json(await save({ priority: 'high', expectedFields: { priority: 'medium' } }));
  expect(
    (
      await save({ title: 'Overwriting stale title', expectedFields: { title: 'Original problem' } })
    ).status(),
  ).toBe(409);
  const whys = [{ why: 'Cooling failed', answer: 'Thermostat tripped' }];
  await json(await save({ rcaPatch: { fiveWhys: whys }, expectedRca: { fiveWhys: null } }));
  await json(await save({ rcaPatch: { summary: 'Inspected thermostat' }, expectedRca: { summary: null } }));
  expect((await save({ rcaPatch: { fiveWhys: [] }, expectedRca: { fiveWhys: null } })).status()).toBe(409);
  const current = await json(await request.get(path, { headers }));
  expect(current).toMatchObject({
    title: 'Latest problem title',
    priority: 'high',
    rca_data: { fiveWhys: whys, summary: 'Inspected thermostat' },
  });
});

test('knowledge article revisions reject stale edits and accept an explicit retry', async ({
  request,
  operator,
}) => {
  const { headers } = operator;
  const article = await json(
    await request.post('/v1/kb', {
      headers,
      data: { title: 'Knowledge revision guard', content: 'Original notes', visibility: 'internal' },
    }),
    201,
  );
  const path = '/v1/kb/' + article.id;
  const write = (title: string, expectedVersion: number) =>
    request.put(path, { headers, data: { title, expectedVersion } });
  const updated = await json(await write('First writer title', article.version));
  expect((await write('Second writer title', article.version)).status()).toBe(409);
  expect((await json(await request.get(path, { headers }))).title).toBe('First writer title');
  const final = await json(await write('Second writer title', updated.version));
  expect(final.version).toBeGreaterThan(updated.version);
});
