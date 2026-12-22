import { Pool } from 'pg';
import { test, json, expect } from './workspace';

test('a refresh cookie can be consumed only once across concurrent requests', async ({
  operator,
  request,
}) => {
  const state = await request.storageState();
  const cookie = state.cookies.find((item) => item.name === 'refreshToken')!;
  const result = await Promise.all(
    [0, 1].map(() =>
      request.post('/v1/auth/refresh', {
        headers: { cookie: 'refreshToken=' + cookie.value },
        data: { tenant: operator.slug },
      }),
    ),
  );
  expect(result.map((r) => r.status()).sort()).toEqual([200, 401]);
});

test('assigned incidents retain binary attachments and asset relationships', async ({
  operator,
  request,
}) => {
  const { headers } = operator;
  const incident = await json(
    await request.post('/v1/issues', {
      headers,
      data: { title: 'Network handoff', assignedTo: operator.userId },
    }),
    201,
  );
  const issueId = (incident.issue ?? incident).id;
  const work = await json(await request.get('/v1/my-work?type=issue', { headers }));
  expect(work.items.map((row: { id: string }) => row.id)).toContain(issueId);
  const body = Buffer.from('Verified handoff');
  const file = await json(
    await request.post('/v1/attachments/issue/' + issueId, {
      headers,
      multipart: { file: { name: 'report.txt', mimeType: 'text/plain', buffer: body } },
    }),
  );
  const path = '/v1/attachments/file/' + file.id;
  expect(await (await request.get(path + '/download', { headers })).body()).toEqual(body);
  expect((await json(await request.get('/v1/attachments/usage', { headers }))).totalFiles).toBe(1);
  expect((await json(await request.delete(path, { headers }))).success).toBe(true);
  const asset = await json(
    await request.post('/v1/assets', {
      headers,
      data: { name: 'Desk router', assetType: 'network', category: 'network_device' },
    }),
    201,
  );
  const assetPath = '/v1/assets/' + asset.id;
  expect(
    (await json(await request.patch(assetPath, { headers, data: { status: 'maintenance' } }))).status,
  ).toBe('maintenance');
  expect((await request.post(assetPath + '/issues/' + issueId, { headers, data: {} })).status()).toBe(204);
  expect((await json(await request.get(assetPath + '/issues', { headers }))).data[0].id).toBe(issueId);
  expect((await request.delete(assetPath, { headers })).status()).toBe(204);
});

test('a due report produces exactly one delivered, persisted execution', async ({ operator, request }) => {
  test.skip(
    !process.env.RELEASE_TEST_DATABASE_URL,
    'A disposable database is required to advance the schedule clock.',
  );
  const db = new Pool({ connectionString: process.env.RELEASE_TEST_DATABASE_URL });
  const { headers, slug } = operator;
  const schema = 'tenant_' + slug.replaceAll('-', '_');
  try {
    const templates = await json(await request.get('/v1/reports/templates', { headers }));
    const saved = await json(
      await request.post('/v1/reports/schedules', {
        headers,
        data: {
          name: 'History report',
          templateId: templates.data[0].id,
          scheduleType: 'daily',
          deliveryMethod: 'workspace',
          outputFormat: 'json',
          recipients: [],
        },
      }),
      201,
    );
    const id = saved.schedule.id,
      path = '/v1/reports/schedules/' + id;
    await db.query(
      'UPDATE ' + schema + ".scheduled_reports SET next_run_at=now()-interval '10 seconds' WHERE id=$1",
      [id],
    );
    await Promise.all(
      [0, 1].map(async () =>
        expect((await request.post(path + '/dispatch-due', { headers, data: {} })).ok()).toBe(true),
      ),
    );
    await expect
      .poll(async () => (await json(await request.get(path, { headers }))).schedule.last_run_status, {
        timeout: 20_000,
      })
      .toBe('completed');
    const result = await db.query(
      'SELECT count(*) FROM ' + schema + '.report_executions WHERE scheduled_id=$1 AND delivered',
      [id],
    );
    expect(result.rows[0].count).toBe('1');
  } finally {
    await db.end();
  }
});

test('application filters search the entire registry before paginating', async ({ request, operator }) => {
  const { headers } = operator;
  for (const [name, tier] of [
    ['Inventory service', 'P1'],
    ['Billing service', 'P3'],
  ]) {
    const saved = await request.post('/v1/applications', {
      headers,
      data: { name, tier, description: 'Release fixture' },
    });
    expect(saved.status(), await saved.text()).toBe(201);
  }
  const result = await json(
    await request.get('/v1/applications?search=Inventory&tier=P1&lifecycle_stage=production&per_page=1', {
      headers,
    }),
  );
  expect(result.pagination).toMatchObject({ total: 1, perPage: 1 });
  expect(result.data[0].name).toBe('Inventory service');
  expect(
    (await json(await request.get('/v1/applications?lifecycle_stage=sunset', { headers }))).data,
  ).toEqual([]);
});

test('report executions download signed-in snapshots as CSV, Excel and PDF', async ({
  request,
  operator,
}) => {
  const { headers } = operator;
  const templates = await json(await request.get('/v1/reports/templates', { headers }));
  const template =
    templates.data.find((item: { report_type: string }) => item.report_type === 'issues') ??
    templates.data[0];
  for (const format of ['csv', 'xlsx', 'pdf']) {
    const run = await request.post('/v1/reports/execute', {
      headers,
      data: { templateId: template.id, outputFormat: format },
    });
    expect(run.ok(), await run.text()).toBe(true);
    const { execution } = await run.json();
    const response = await request.get('/v1/reports/executions/' + execution.id + '/download', { headers });
    expect(response.status(), await response.text().then((v) => v.slice(0, 140))).toBe(200);
    expect(response.headers()['content-disposition']).toContain('.' + format);
    const bytes = await response.body();
    if (format === 'xlsx') expect(bytes.subarray(0, 2).toString()).toBe('PK');
    if (format === 'pdf') expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    if (format === 'csv') expect(response.headers()['content-type']).toContain('text/csv');
  }
});
