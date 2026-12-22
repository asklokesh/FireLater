import assert from 'node:assert/strict';
import { verifyModelProtocols } from './lab/verify-models.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
const apiUrl = new URL(process.env.API_BASE_URL || 'http://127.0.0.1:3001');
assert.ok(
  apiUrl.protocol === 'http:' &&
    loopback.has(apiUrl.hostname) &&
    !apiUrl.username &&
    !apiUrl.password &&
    apiUrl.pathname === '/' &&
    !apiUrl.search &&
    !apiUrl.hash,
  'Set API_BASE_URL to the loopback HTTP origin published by the Compose backend',
);
const api = apiUrl.origin;
const docker = (args, opts = {}) =>
  execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...opts }).trim();
const ids = (...filters) =>
  docker(['ps', ...filters.flatMap((v) => ['--filter', v]), '--format', '{{.ID}}'])
    .split('\n')
    .filter(Boolean);
const ports = (id, internal) =>
  JSON.parse(
    docker(['inspect', '--format', '{{json (index .NetworkSettings.Ports "' + internal + '/tcp")}}', id]),
  ) ?? [];
const acceptsLoopback = (b) => ['127.0.0.1', '0.0.0.0', '::1', '::'].includes(b.HostIp);
const backends = ids('label=com.docker.compose.service=backend').filter((id) =>
  ports(id, 3001).some((b) => acceptsLoopback(b) && b.HostPort === (apiUrl.port || '80')),
);
assert.equal(backends.length, 1, 'Expected exactly one Compose backend at API_BASE_URL');
const container = backends[0];
const project = docker([
  'inspect',
  '--format',
  '{{index .Config.Labels "com.docker.compose.project"}}',
  container,
]);
const stores = ids('label=com.docker.compose.project=' + project, 'label=com.docker.compose.service=storage');
assert.equal(stores.length, 1, 'Expected the backend project’s object store');
const s3Ports = new Set(
  ports(stores[0], 8333)
    .filter(acceptsLoopback)
    .map((b) => b.HostPort),
);
assert.ok(s3Ports.size, 'Object store must publish a loopback-accessible port');
const slug = 'storage-qa-' + randomUUID().slice(0, 8);
let token, tenantId, issueId;
const keys = [];
const digest = (b) => createHash('sha256').update(b).digest('hex');
const request = async (path, options = {}) =>
  fetch(api + path, {
    redirect: 'error',
    ...options,
    headers: { ...(token && { authorization: 'Bearer ' + token }), ...options.headers },
  });
async function json(path, method = 'GET', body) {
  const response = await request(path, {
    method,
    ...(body && { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
  });
  assert.ok(response.ok, method + ' ' + path + ' ' + response.status);
  return response.json();
}
function privateKey(key) {
  assert.ok(key.startsWith(slug + '/issue/' + issueId + '/'), 'Unexpected test object location');
  return key;
}
function signed(input) {
  const url = new URL(input);
  assert.ok(
    loopback.has(url.hostname) &&
      s3Ports.has(url.port || '80') &&
      url.protocol === 'http:' &&
      !url.username &&
      !url.password,
    'Unexpected signed destination',
  );
  assert.ok(url.searchParams.has('X-Amz-Signature'), 'Missing signature');
  return url;
}
async function verify(id, bytes, filename) {
  const path = '/v1/attachments/file/' + id;
  const meta = await json(path);
  assert.equal(meta.storage_provider, 's3');
  assert.equal(meta.original_filename, filename);
  assert.equal(Number(meta.file_size), bytes.length);
  assert.equal(meta.checksum, digest(bytes));
  const res = await request(path + '/download');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(bytes), 'API download bytes');
  const url = signed((await json(path + '/download-url')).url);
  const direct = await fetch(url);
  assert.equal(direct.status, 200);
  assert.ok(Buffer.from(await direct.arrayBuffer()).equals(bytes), 'Object store download bytes');
  assert.ok(direct.headers.get('etag'));
  const bare = new URL(url);
  bare.search = '';
  const denied = await fetch(bare);
  assert.ok([401, 403].includes(denied.status), 'Anonymous object status ' + denied.status);
  const auth = await fetch(api + path + '/download');
  assert.equal(auth.status, 401);
  console.log(
    JSON.stringify({
      file: filename,
      bytes: bytes.length,
      sha256: digest(bytes),
      store: direct.headers.get('server'),
      etag: direct.headers.get('etag'),
      authDownload: res.status,
      signedDownload: direct.status,
      unsignedObject: denied.status,
      unsignedApi: auth.status,
    }),
  );
}
const cleanup = String.raw`
import {readFileSync} from 'node:fs';
import {S3Client,HeadObjectCommand,DeleteObjectCommand} from '@aws-sdk/client-s3';
import {tenantService} from './dist/services/tenant.js';
import {pool} from './dist/config/database.js';
import {closeRedis} from './dist/config/redis.js';
const {slug,tenantId,issueId,keys}=JSON.parse(readFileSync(0,'utf8'));
if(!/^storage-qa-[a-f0-9]{8}$/.test(slug))throw Error('QA tenant guard');
const {rows}=await pool.query('SELECT id FROM public.tenants WHERE slug=$1',[slug]);
if(rows[0]?.id!==tenantId)throw Error('QA identity guard');
const env=process.env;
const client=new S3Client({region:env.S3_REGION,endpoint:env.S3_ENDPOINT,forcePathStyle:true,credentials:{accessKeyId:env.S3_ACCESS_KEY,secretAccessKey:env.S3_SECRET_KEY}});
const schema=tenantService.getSchemaName(slug);
const records=await pool.query('SELECT storage_key FROM '+schema+'.attachments');
for(const key of new Set([...keys,...records.rows.map(r=>r.storage_key)])){
 if(!key.startsWith(slug+'/'))throw Error('QA object guard');
 const params={Bucket:env.S3_BUCKET,Key:key};
 await client.send(new DeleteObjectCommand(params));
 try {await client.send(new HeadObjectCommand(params));throw Error('QA object remains');}catch(error){if(error.$metadata?.httpStatusCode!==404)throw error;}
}
await tenantService.delete(slug);
if((await pool.query('SELECT id FROM public.tenants WHERE id=$1',[tenantId])).rowCount)throw Error('QA tenant remains');
await pool.end();await closeRedis();client.destroy();console.log('QA_CLEANUP_OK');`;
try {
  const password = randomUUID() + 'Qa1!';
  const reg = await json('/v1/auth/register', 'POST', {
    tenantSlug: slug,
    tenantName: 'Disposable storage QA',
    adminName: 'Storage QA',
    adminEmail: 'qa@example.test',
    adminPassword: password,
  });
  tenantId = reg.tenant.id;
  token = (await json('/v1/auth/login', 'POST', { tenant: slug, email: 'qa@example.test', password })).accessToken;
  const assigned = 'Disposable storage verification ' + slug;
  const created = await json('/v1/issues', 'POST', { title: assigned, assignedTo: reg.user.id });
  issueId = (created.issue ?? created).id;
  const route = '/v1/attachments/issue/' + issueId;
  const a = gzipSync(Buffer.from('FireLater multipart binary attachment\n'.repeat(88)));
  const b = gzipSync(Buffer.from('FireLater signed binary attachment\n'.repeat(127)));
  const form = new FormData();
  form.append('file', new Blob([a], { type: 'application/gzip' }), 'multipart.gz');
  const uploaded = await request(route, { method: 'POST', body: form });
  assert.equal(uploaded.status, 200);
  const one = await uploaded.json();
  keys.push(privateKey(one.storageKey));
  await verify(one.id, a, 'multipart.gz');
  assert.equal((await json(route)).attachments.length, 1);
  assert.equal((await json('/v1/attachments/usage')).totalFiles, 1);
  const details = {
    entityType: 'issue',
    entityId: issueId,
    filename: 'direct.gz',
    mimeType: 'application/gzip',
    fileSize: b.length,
  };
  const link = await json('/v1/attachments/upload-url', 'POST', details);
  keys.push(privateKey(link.storageKey));
  const put = await fetch(signed(link.uploadUrl), {
    method: 'PUT',
    headers: { 'content-type': details.mimeType },
    body: b,
  });
  if (!put.ok)
    throw Error(
      'Signed PUT ' + put.status + ' ' + ((await put.text()).match(/<Code>([\w]+)<\/Code>/)?.[1] ?? ''),
    );
  const two = await json('/v1/attachments/confirm-upload', 'POST', {
    ...details,
    storageKey: link.storageKey,
    checksum: digest(b),
  });
  await verify(two.id, b, 'direct.gz');
  assert.equal((await json(route)).attachments.length, 2, 'Stale file list');
  const usage = await json('/v1/attachments/usage');
  assert.equal(usage.totalFiles, 2, 'Stale usage');
  assert.equal(usage.totalSize, a.length + b.length, 'Incorrect file size total');
  console.log('Immediate attachment list and storage totals passed');
  if (process.argv.includes('--models')) {
    await verifyModelProtocols({ json, request, assigned, slug });
  }
  if (process.argv.includes('--migration')) {
    const folder = mkdtempSync(join(tmpdir(), 'firelater-live-archive-'));
    const repository = fileURLToPath(new URL('../', import.meta.url));
    try {
      for (const [source, entity, recordId, originFile, name, history] of [
        ['servicenow', 'change', 'CHG0042', 'binary1', 'evidence.gz', 3],
        ['jira', 'incident', 'OPS-502', '31', 'backup.gz', 2],
        ['bmc_remedy', 'request', 'REQ900', 'proof.gz', 'proof.gz', 1],
        ['generic_csv', 'incident', 'GEN-7', 'proof.gz', 'proof.gz', 1],
      ]) {
        const fixture = resolve(repository, 'backend/tests/fixtures/import', source),
          zip = join(folder, source + '.zip');
        execFileSync('python3', [
          join(repository, 'scripts/package-import.py'),
          source,
          entity,
          fixture,
          zip,
        ]);
        const payload = new FormData();
        payload.set('sourceSystem', source);
        payload.set('entityType', entity);
        payload.set('file', new Blob([readFileSync(zip)], { type: 'application/zip' }), source + '.zip');
        const preview = await request('/v1/migration/upload', { method: 'POST', body: payload });
        assert.equal(preview.status, 200, source + ' ZIP upload');
        const job = (await preview.json()).job;
        assert.equal(job.preview.historyCount, history);
        assert.equal(job.preview.attachmentCount, 1);
        const result = await json('/v1/migration/' + job.id + '/execute', 'POST', { continueOnError: false });
        assert.equal(result.summary.historyImported, history);
        assert.equal(result.summary.attachmentsImported, 1);
        const link = result.recordLinks.find((r) => r.externalId === recordId);
        const parts = link.href.split('/');
        assert.ok(['issues', 'requests', 'changes'].includes(parts[1]));
        assert.match(parts[2], /^[a-f0-9-]{36}$/);
        const sourceHistory = await json('/v1/' + parts[1] + '/' + parts[2] + '/import-history');
        assert.equal(sourceHistory.events.length, history);
        const type = entity === 'incident' ? 'issue' : entity;
        const imported = (await json('/v1/attachments/' + type + '/' + parts[2])).attachments[0];
        assert.equal(imported.metadata.legacyImport.source, source);
        assert.equal(imported.metadata.legacyImport.sourceRecordId, recordId);
        await verify(imported.id, readFileSync(join(fixture, 'files', originFile)), name);
        console.log(
          source + ' ZIP imported with ' + history + ' original history entries and a verified S3 file',
        );
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }
  if (process.argv.includes('--coverage')) {
    const coverage = await json('/v1/assistant/coverage');
    const area = {},
      mode = {};
    for (const route of coverage.routes) {
      const item = (area[route.area] ??= {});
      item[route.mode] = (item[route.mode] ?? 0) + 1;
      mode[route.mode] = (mode[route.mode] ?? 0) + 1;
    }
    console.log(
      JSON.stringify({
        routes: coverage.routes.length,
        mode,
        area,
        privatePresets: coverage.routes.filter((r) => r.mode === 'private' || r.privateForm).length,
        destinations: Object.keys(coverage.destinations).length,
        destinationTemplates: new Set(Object.values(coverage.destinations)).size,
      }),
    );
  }
} finally {
  if (tenantId) {
    const result = docker(['exec', '-i', container, 'node', '--input-type=module', '-e', cleanup], {
      input: JSON.stringify({ slug, tenantId, issueId, keys }),
    });
    assert.ok(result.includes('QA_CLEANUP_OK'));
    console.log('Temporary workspace and object cleanup verified');
  }
}
