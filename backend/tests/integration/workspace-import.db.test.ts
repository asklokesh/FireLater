import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import jwt from '@fastify/jwt';

const url = vi.hoisted(() => {
  const db = process.env.RELEASE_TEST_DATABASE_URL;
  if (db) process.env.DATABASE_URL = db;
  return db;
});
describe.skipIf(!url)('workspace imports with authenticated HTTP and PostgreSQL', () => {
  const slug = 'import-test-' + randomUUID().slice(0, 8),
    schema = 'tenant_' + slug.replaceAll('-', '_');
  const other = slug + '-other';
  const app = Fastify();
  const tenants: { slug: string; id: string }[] = [];
  let token: string, foreign: string, ordinary: string, actor: string;
  let pool: typeof import('../../src/config/database.js').pool;
  beforeAll(async () => {
    ({ pool } = await import('../../src/config/database.js'));
    const { tenantService } = await import('../../src/services/tenant.js');
    const routes = (await import('../../src/routes/migration.js')).default;
    await app.register(jwt, { secret: 'isolated-import-integration-signing-key' });
    await app.register((await import('../../src/routes/attachments.js')).default, {
      prefix: '/v1/attachments',
    });
    await app.register((await import('../../src/routes/issues.js')).default, { prefix: '/v1/issues' });
    await app.register((await import('../../src/routes/changes.js')).default, { prefix: '/v1/changes' });
    await app.register((await import('../../src/routes/requests.js')).default, { prefix: '/v1/requests' });
    await app.register(routes, { prefix: '/v1/migration' });
    await app.ready();
    for (const org of [slug, other]) {
      const t = await tenantService.create({
        name: org,
        slug: org,
        adminEmail: 'operator@example.test',
        adminName: 'Operator',
        adminPassword: randomUUID(),
      });
      tenants.push({ slug: org, id: t.id });
      const s = tenantService.getSchemaName(org);
      const user = (await pool.query(`SELECT id FROM ${s}.users WHERE email='operator@example.test'`)).rows[0]
        .id;
      const signed = app.jwt.sign({ userId: user, tenantSlug: org, roles: ['admin'] });
      if (org === slug) {
        token = signed;
        actor = user;
      } else foreign = signed;
    }
    const u = (
      await pool.query(
        `INSERT INTO ${schema}.users(name,email,password_hash) VALUES('Viewer','viewer@example.test','test') RETURNING id`,
      )
    ).rows[0].id;
    await pool.query(
      `INSERT INTO ${schema}.user_roles(user_id,role_id) SELECT $1,id FROM ${schema}.roles WHERE name='requester'`,
      [u],
    );
    ordinary = app.jwt.sign({ userId: u, tenantSlug: slug, roles: [] });
  });
  afterAll(async () => {
    await app.close();
    for (const t of tenants) {
      await pool.query('DROP SCHEMA tenant_' + t.slug.replaceAll('-', '_') + ' CASCADE');
      await pool.query('DELETE FROM public.tenants WHERE id=$1', [t.id]);
    }
    await pool?.end();
  });
  function upload(
    content: string | Buffer,
    entity = 'incident',
    bearer = token,
    fields: Record<string, string> = {},
  ) {
    const boundary = 'firelater-' + randomUUID();
    let body = '';
    for (const [name, value] of Object.entries({
      sourceSystem: 'generic_csv',
      entityType: entity,
      ...fields,
    }))
      body +=
        '--' + boundary + '\r\nContent-Disposition: form-data; name="' + name + '"\r\n\r\n' + value + '\r\n';
    body +=
      '--' +
      boundary +
      '\r\nContent-Disposition: form-data; name="file"; filename="test.csv"\r\nContent-Type: text/csv\r\n\r\n' +
      '';
    const payload = Buffer.concat([
      Buffer.from(body),
      Buffer.from(content),
      Buffer.from('\r\n--' + boundary + '--\r\n'),
    ]);
    return app.inject({
      method: 'POST',
      url: '/v1/migration/upload',
      headers: {
        authorization: 'Bearer ' + bearer,
        'content-type': 'multipart/form-data; boundary=' + boundary,
      },
      payload,
    });
  }
  const run = (id: string, bearer = token, partial = false) =>
    app.inject({
      method: 'POST',
      url: '/v1/migration/' + id + '/execute',
      headers: { authorization: 'Bearer ' + bearer },
      payload: { continueOnError: partial },
    });
  it('previews durable CSV input, isolates jobs and commits once across concurrent executions', async () => {
    const r = await upload('id,title,priority\nEXT1,Database import smoke,high\nEXT2,,high\n');
    expect(r.statusCode, r.body).toBe(200);
    const { job, preview } = r.json();
    expect(preview.validRecords).toBe(1);
    expect(preview.errors[0].row).toBe(2);
    expect(
      (
        await pool.query('SELECT octet_length(source_data) AS n FROM public.migration_jobs WHERE id=$1', [
          job.id,
        ])
      ).rows[0].n,
    ).toBeGreaterThan(0);
    expect(
      (await app.inject({ url: '/v1/migration/' + job.id, headers: { authorization: 'Bearer ' + foreign } }))
        .statusCode,
    ).toBe(404);
    expect((await run(job.id, foreign)).statusCode).toBe(404);
    expect((await run(job.id)).statusCode).toBe(400);
    const both = await Promise.all([run(job.id, token, true), run(job.id, token, true)]);
    expect(
      both.map((b) => b.statusCode),
      both[0].body,
    ).toEqual([200, 200]);
    expect(both[0].json()).toMatchObject({ successfulRecords: 1, failedRecords: 1, status: 'completed' });
    expect(
      (await pool.query(`SELECT title FROM ${schema}.issues WHERE reporter_id=$1`, [actor])).rows,
    ).toEqual([{ title: 'Database import smoke' }]);
    const again = await upload('id,title\nEXT1,Duplicate\n');
    expect((await run(again.json().job.id)).json().skippedRecords).toBe(1);
  });
  it('rejects cross-tenant overrides, nonadministrators, and other tenants’ mapping templates', async () => {
    const denied = await upload('id,title\na,Issue', 'incident', token, { tenantSlug: other });
    expect(denied.statusCode).toBe(403);
    expect((await upload('id,title\na,Issue', 'incident', ordinary)).statusCode).toBe(403);
    expect(
      (
        await app.inject({
          url: '/v1/migration?tenantSlug=' + other,
          headers: { authorization: 'Bearer ' + token },
        })
      ).statusCode,
    ).toBe(403);
    const template = await app.inject({
      method: 'POST',
      url: '/v1/migration/templates',
      headers: { authorization: 'Bearer ' + foreign },
      payload: {
        name: 'External CSV',
        sourceSystem: 'generic_csv',
        entityType: 'incident',
        fieldMappings: [{ sourceField: 'ID', targetField: 'external_id' }],
      },
    });
    expect(template.statusCode, template.body).toBe(201);
    expect(
      (
        await upload('id,title\na,Issue', 'incident', token, {
          mappingTemplateId: template.json().templateId,
        })
      ).statusCode,
    ).toBe(404);
  });
  it('creates native service requests with their requester and source metadata', async () => {
    const r = await upload(
      'id,title,requester_email,status\nSR01,Equipment request,operator@example.test,completed\n',
      'request',
    );
    expect(r.statusCode, r.body).toBe(200);
    const completed = await run(r.json().job.id);
    expect(completed.statusCode, completed.body).toBe(200);
    expect(
      (
        await pool.query(
          `SELECT request_number,requester_id,status,form_data FROM ${schema}.service_requests`,
        )
      ).rows[0],
    ).toMatchObject({
      status: 'completed',
      requester_id: actor,
      form_data: { title: 'Equipment request', external_id: 'SR01' },
    });
  });
  it('deduplicates Jira JSON and CSV by key and creates a native service request from a Remedy export', async () => {
    const jira = {
      issues: [
        {
          key: 'OPS-954',
          id: '10954',
          fields: { summary: 'Restore checkout', priority: { name: 'Highest' }, status: { name: 'Done' } },
        },
      ],
    };
    const first = await upload(JSON.stringify(jira), 'incident', token, { sourceSystem: 'jira' });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json().preview.sampleRecords[0]).toMatchObject({
      externalId: 'OPS-954',
      priority: 'critical',
      status: 'resolved',
    });
    expect((await run(first.json().job.id)).json().successfulRecords).toBe(1);
    const duplicate = await upload(
      'Issue key,Issue id,Summary,Status\nOPS-954,10954,Second export,Done',
      'incident',
      token,
      { sourceSystem: 'jira' },
    );
    expect((await run(duplicate.json().job.id)).json().skippedRecords).toBe(1);
    const remedy = await upload(
      'Request Number,Summary,Priority,Status,Customer Email\nRMD-42,Provide headset,2-High,Completed,operator@example.test',
      'request',
      token,
      { sourceSystem: 'bmc_remedy' },
    );
    expect(remedy.statusCode, remedy.body).toBe(200);
    expect((await run(remedy.json().job.id, foreign)).statusCode).toBe(404);
    expect((await run(remedy.json().job.id)).json().successfulRecords).toBe(1);
    expect(
      (
        await pool.query(
          `SELECT priority,status,requester_id FROM ${schema}.service_requests WHERE form_data->>'external_id'='RMD-42'`,
        )
      ).rows,
    ).toEqual([{ priority: 'high', status: 'completed', requester_id: actor }]);
  });
  it.each([
    ['servicenow', 'change', 'CHG0042', 'changes', 'change', 3, 'binary1'],
    ['jira', 'incident', 'OPS-502', 'issues', 'issue', 2, '31'],
    ['bmc_remedy', 'request', 'REQ900', 'requests', 'request', 1, 'proof.gz'],
    ['generic_csv', 'incident', 'GEN-7', 'issues', 'issue', 1, 'proof.gz'],
  ] as const)(
    'packages and migrates %s historical events and byte-exact attachments',
    async (source, entity, external, area, type, count, original) => {
      const tmp = mkdtempSync(join(tmpdir(), 'firelater-source-package-'));
      const fixture = resolve('tests/fixtures/import', source);
      const archive = join(tmp, 'fixture.zip');
      try {
        execFileSync('python3', ['../scripts/package-import.py', source, entity, fixture, archive]);
        const bytes = readFileSync(archive);
        const r = await upload(bytes, entity, token, { sourceSystem: source });
        expect(r.statusCode, r.body).toBe(200);
        expect(r.json().preview).toMatchObject({
          validRecords: 1,
          historyCount: count,
          attachmentCount: 1,
          errors: [],
        });
        expect(r.body).not.toContain('sourceData');
        const result = await run(r.json().job.id);
        expect(result.statusCode, result.body).toBe(200);
        expect(result.json().summary).toMatchObject({
          historyImported: count,
          attachmentsImported: 1,
          imported: 1,
        });
        const id = (
          await pool.query(
            'SELECT target_id FROM public.migration_imported_records WHERE tenant_id=$1 AND source_id=$2',
            [tenants[0].id, external],
          )
        ).rows[0].target_id;
        const get = (url: string, bearer = token) =>
          app.inject({ url, headers: { authorization: 'Bearer ' + bearer } });
        const historyUrl = '/v1/' + area + '/' + id + '/import-history';
        const hist = await get(historyUrl);
        expect(hist.statusCode, hist.body).toBe(200);
        expect(hist.json().events).toHaveLength(count);
        expect(hist.json().events[0]).toMatchObject({ source, occurredAt: '2025-05-18T07:04:12.000Z' });
        expect(hist.json().events.every((x: { author: string }) => x.author && x.author !== 'Operator')).toBe(
          true,
        );
        expect((await get(historyUrl, foreign)).statusCode).toBe(404);
        const filesUrl = '/v1/attachments/' + type + '/' + id;
        const attachments = await get(filesUrl);
        expect(attachments.statusCode, attachments.body).toBe(200);
        const [file] = attachments.json().attachments;
        expect(file).toMatchObject({
          uploaded_at: '2025-05-18T07:04:12.000Z',
          metadata: { legacyImport: { source, sourceRecordId: external } },
        });
        const download = '/v1/attachments/file/' + file.id + '/download';
        expect((await get(download)).rawPayload).toEqual(readFileSync(join(fixture, 'files', original)));
        expect((await get(download, foreign)).statusCode).toBe(404);
        if (source === 'jira') {
          const change = hist.json().events.find((e: { kind: string }) => e.kind === 'field');
          expect(change).toMatchObject({
            field: 'status',
            fromValue: 'Open',
            toValue: 'Done',
            author: 'Owner',
          });
          const limited = await get(historyUrl, ordinary);
          expect(limited.statusCode, limited.body).toBe(200);
          expect(limited.json().events).toHaveLength(0);
          expect((await get(filesUrl, ordinary)).json().attachments).toHaveLength(0);
          expect((await get(download, ordinary)).statusCode).toBe(404);
        }
        if (source === 'servicenow') {
          expect(
            (
              await pool.query(
                'SELECT status,type,risk_level,implementation_plan FROM ' +
                  schema +
                  '.change_requests WHERE id=$1',
                [id],
              )
            ).rows[0],
          ).toEqual({
            status: 'closed',
            type: 'normal',
            risk_level: 'high',
            implementation_plan: 'Deploy billing release',
          });
        }
        const again = await upload(bytes, entity, token, { sourceSystem: source });
        const repeated = await run(again.json().job.id);
        expect(repeated.json().summary).toMatchObject({
          skipped: 1,
          historyImported: 0,
          attachmentsImported: 0,
        });
        expect((await get(filesUrl)).json().attachments).toHaveLength(1);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    },
  );

  it('appends new items to existing parents and rolls back changed or corrupted item rows', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'firelater-partial-package-'));
    const fixture = resolve('tests/fixtures/import/generic_csv');
    const base = join(tmp, 'base.zip');
    const rewrite = (mode: string) => {
      const dest = join(tmp, mode + '.zip');
      execFileSync('python3', [
        '-c',
        [
          'import sys,zipfile,json',
          'with zipfile.ZipFile(sys.argv[1]) as source: entries={n:source.read(n) for n in source.namelist()}',
          'mode=sys.argv[3]',
          'm=json.loads(entries["manifest.json"])',
          'e=m["history"][0]; a=m["attachments"][0]',
          'for x in [e,a]: x["recordId"]="REPLAY-1"',
          'entries["records.csv"]=b"id,title\\nREPLAY-1,Archival row\\n"',
          'if mode=="append": m["history"].append(dict(e,id="next",kind="comment",body="Additional historical comment"))',
          'if mode=="conflict": m["history"].append(dict(e,id="rollback",kind="comment",body="Must roll back")); a["author"]="Different author"; m["attachments"].insert(0,dict(a,id="rollback-file"))',
          'if mode=="bad-hash": a["sha256"]="0"*64; entries["records.csv"]+=b"REPLAY-2,Valid second row\\n"',
          'if mode=="unsafe-path": entries["../bad"]=b"bad"',
          'entries["manifest.json"]=json.dumps(m).encode()',
          'with zipfile.ZipFile(sys.argv[2],"w") as out:',
          ' for name,data in entries.items():out.writestr(name,data)',
        ].join('\n'),
        base,
        dest,
        mode,
      ]);
      return readFileSync(dest);
    };
    try {
      execFileSync('python3', ['../scripts/package-import.py', 'generic_csv', 'incident', fixture, base]);
      const start = await upload(rewrite('first'));
      expect((await run(start.json().job.id)).json().summary).toMatchObject({
        imported: 1,
        historyImported: 1,
        attachmentsImported: 1,
      });
      const add = await upload(rewrite('append'));
      expect((await run(add.json().job.id)).json().summary).toMatchObject({
        skipped: 1,
        historyImported: 1,
        attachmentsImported: 0,
      });
      const changed = await upload(rewrite('conflict'));
      expect((await run(changed.json().job.id)).statusCode).toBe(400);
      const partial = await run(changed.json().job.id, token, true);
      expect(partial.json()).toMatchObject({
        failedRecords: 1,
        summary: { historyImported: 0, attachmentsImported: 0 },
        errors: [{ row: 1, message: expect.stringContaining('has changed') }],
      });
      const items = await pool.query(
        'SELECT i.source_id FROM public.migration_record_items i JOIN public.migration_imported_records r ON r.id=i.imported_record_id WHERE r.source_id=$1 AND r.tenant_id=$2 ORDER BY i.source_id',
        ['REPLAY-1', tenants[0].id],
      );
      expect(items.rows.map((r) => r.source_id)).toEqual(['file1', 'next', 'orig1']);
      const invalid = await upload(rewrite('bad-hash'));
      expect(invalid.json().preview).toMatchObject({
        validRecords: 1,
        errors: [{ row: 1, message: expect.stringContaining('altered attachment') }],
      });
      expect((await run(invalid.json().job.id)).statusCode).toBe(400);
      expect((await run(invalid.json().job.id, token, true)).json().summary).toMatchObject({
        imported: 1,
        failed: 1,
      });
      expect((await upload(rewrite('unsafe-path'))).statusCode).toBe(400);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
