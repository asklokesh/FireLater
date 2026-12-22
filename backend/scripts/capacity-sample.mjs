// Run only via scripts/test-local.py capacity, which owns the disposable database.
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { Agent, request } from 'node:http';
import { Pool } from 'pg';

const db = new URL(process.env.RELEASE_TEST_DATABASE_URL);
const base = new URL(process.env.API_BASE_URL);
assert.equal(db.hostname, '127.0.0.1');
assert.match(db.pathname, /^\/acceptance_[a-f0-9]+$/);
assert.equal(base.hostname, '127.0.0.1');
const pool = new Pool({ connectionString: db.href });
const users = 10_000;
const individualConnections = process.env.CAPACITY_KEEPALIVE_USERS === '1';
const clients = new Map();
const liveSockets = new Set();
let peakSockets = 0;
function httpRequest(target, options, userId) {
  let agent = clients.get(userId);
  if (!agent) {
    agent = new Agent({ keepAlive: true, maxSockets: 1 });
    clients.set(userId, agent);
  }
  return new Promise((resolve, reject) => {
    const req = request(target, { ...options, agent }, (res) => {
      res.on('error', reject);
      res.on('end', () => resolve(res.statusCode));
      res.resume();
    });
    req.on('socket', (socket) => {
      if (liveSockets.has(socket)) return;
      liveSockets.add(socket);
      peakSockets = Math.max(peakSockets, liveSockets.size);
      socket.once('close', () => liveSockets.delete(socket));
    });
    req.on('error', reject);
    req.end(options.body);
  });
}
const rate = Number(process.env.CAPACITY_RATE || 1000);
const seconds = Number(process.env.CAPACITY_SECONDS || 10);
const concurrency = Number(process.env.CAPACITY_CONCURRENCY || 256);
for (const v of [rate, seconds, concurrency]) assert.ok(Number.isInteger(v) && v > 0);
const slug = 'capacity-' + randomUUID().slice(0, 8);
const schema = 'tenant_' + slug.replaceAll('-', '_');
const secret = process.env.JWT_SECRET;
function token(id, email, tenantId) {
  const jwt = [
    { alg: 'HS256', typ: 'JWT' },
    {
      userId: id,
      email,
      tenantId,
      tenantSlug: slug,
      roles: ['agent'],
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
  ]
    .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
    .join('.');
  return jwt + '.' + createHmac('sha256', secret).update(jwt).digest('base64url');
}
function percentile(sorted, p) {
  return Math.round(sorted[Math.ceil(p * sorted.length) - 1] * 10) / 10;
}
try {
  const signup = await fetch(new URL('/v1/auth/register', base), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      tenantSlug: slug,
      tenantName: 'Capacity acceptance',
      adminName: 'Test owner',
      adminEmail: 'owner@example.test',
      adminPassword: randomUUID(),
    }),
  });
  assert.equal(signup.status, 201);
  const account = await signup.json();
  await pool.query(
    'INSERT INTO ' +
      schema +
      ".users (name,email) SELECT 'Load user '||n, 'user'||n||'@example.test' FROM generate_series(1,$1::int) n",
    [users],
  );
  await pool.query(
    'INSERT INTO ' +
      schema +
      '.user_roles(user_id,role_id) SELECT u.id,r.id FROM ' +
      schema +
      '.users u CROSS JOIN ' +
      schema +
      ".roles r WHERE u.email LIKE 'user%@example.test' AND r.name='agent'",
  );
  await pool.query(
    'INSERT INTO ' +
      schema +
      ".issues(issue_number,title,assigned_to,reporter_id) SELECT 'LOAD-'||row_number() OVER (ORDER BY email),'Fixture handoff',id,id FROM " +
      schema +
      ".users WHERE email LIKE 'user%@example.test'",
  );
  await pool.query('ANALYZE ' + schema + '.issues');
  const actors = (
    await pool.query(
      'SELECT u.id,u.email,i.id AS issue FROM ' +
        schema +
        '.users u JOIN ' +
        schema +
        '.issues i ON i.assigned_to=u.id ORDER BY u.email',
    )
  ).rows;
  for (const user of actors) user.token = token(user.id, user.email, account.tenant.id);
  const requests = rate * seconds;
  const active = new Set(),
    durations = [],
    observed = [],
    status = {},
    identities = new Set();
  const start = performance.now();
  async function hit(index, planned) {
    const user = actors[index % actors.length];
    identities.add(user.id);
    const distribution = index % 20;
    const path =
      distribution === 19
        ? '/v1/issues/' + user.issue + '/comments'
        : distribution < 8
          ? '/v1/my-work?type=issue'
          : distribution < 14
            ? '/v1/issues/' + user.issue
            : '/v1/auth/me';
    const write = distribution === 19;
    const began = performance.now();
    try {
      const target = new URL(path, base);
      const options = {
        method: write ? 'POST' : 'GET',
        signal: AbortSignal.timeout(30_000),
        headers: {
          authorization: 'Bearer ' + user.token,
          ...(write ? { 'content-type': 'application/json' } : {}),
        },
        body: write ? JSON.stringify({ content: 'Capacity sample' }) : undefined,
      };
      let code;
      if (individualConnections) {
        code = await httpRequest(target, options, user.id);
      } else {
        const response = await fetch(target, options);
        await response.arrayBuffer();
        code = response.status;
      }
      status[code] = (status[code] || 0) + 1;
    } catch {
      status.network = (status.network || 0) + 1;
    }
    const end = performance.now();
    durations.push(end - began);
    observed.push(end - planned);
  }
  for (let index = 0; index < requests; index++) {
    const planned = start + (index * 1000) / rate;
    const delay = planned - performance.now();
    if (delay > 0) await pause(Math.ceil(delay));
    if (active.size >= concurrency) await Promise.race(active);
    const task = hit(index, planned).finally(() => active.delete(task));
    active.add(task);
  }
  await Promise.all(active);
  const elapsed = (performance.now() - start) / 1000;
  durations.sort((a, b) => a - b);
  observed.sort((a, b) => a - b);
  const latency = (values) => ({
    p50: percentile(values, 0.5),
    p95: percentile(values, 0.95),
    p99: percentile(values, 0.99),
  });
  const successful = (status[200] || 0) + (status[201] || 0);
  const summary = {
    accounts: users,
    ...(individualConnections ? { peakOpenClientSockets: peakSockets } : {}),
    distinctActiveUsers: identities.size,
    seededIssues: actors.length,
    targetRps: rate,
    requests,
    concurrencyCap: concurrency,
    durationSeconds: +elapsed.toFixed(2),
    achievedRps: Math.round(requests / elapsed),
    httpStatus: status,
    serviceMs: latency(durations),
    latencyIncludingQueueMs: latency(observed),
  };
  console.log('CAPACITY ' + JSON.stringify(summary));
  assert.equal(successful, requests, 'All scheduled authenticated requests must succeed');
  assert.equal(status[201] || 0, Math.floor(requests / 20));
  if (individualConnections && requests >= users) assert.equal(peakSockets, users);
} finally {
  for (const agent of clients.values()) agent.destroy();
  await pool.end();
}
