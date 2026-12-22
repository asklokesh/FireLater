import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';

const origin = new URL(process.env.PUBLISHED_WEB_ORIGIN);
assert.equal(origin.hostname, 'workspace.firelater.test');
assert.equal(origin.protocol, 'https:');
const browser = await chromium.launch({
  channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome',
  args: ['--host-resolver-rules=MAP workspace.firelater.test 127.0.0.1', '--no-proxy-server'],
});
try {
  // This disposable Compose project creates its own short-lived TLS certificate.
  const context = await browser.newContext({ baseURL: origin.origin, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const unexpected = new Set();
  const seen = new Set();
  const sockets = new Set();
  await context.route(/^https?:/, route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin.origin) {
      // Record only the origin. Session headers and form data stay in the browser.
      unexpected.add(url.origin);
      return route.abort();
    }
    seen.add(url.pathname);
    return route.continue();
  });
  page.on('websocket', socket => sockets.add(new URL(socket.url()).origin));

  await page.goto('/login');
  await page.getByLabel('Organization', { exact: true }).fill('package-test');
  await page.getByLabel('Email address', { exact: true }).fill('owner@example.test');
  await page.getByLabel('Password', { exact: true }).fill(process.env.PUBLISHED_FIXTURE_PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(origin.origin + '/dashboard');
  const cookie = (await context.cookies()).find(item => item.name === 'refreshToken');
  assert.ok(cookie?.httpOnly && cookie.secure && cookie.domain === origin.hostname);
  await page.goto('/issues/new');
  const title = 'Verified on published workspace hostname';
  await page.getByLabel('Title', { exact: true }).fill(title);
  await page.getByPlaceholder(/Detailed description/).fill('Published reverse proxy acceptance.');
  const created = page.waitForResponse(resp => resp.url() === origin.origin + '/v1/issues' && resp.request().method() === 'POST');
  await page.getByRole('button', { name: 'Create Issue', exact: true }).click();
  const response = await created;
  assert.equal(response.status(), 201);
  const { id } = await response.json();
  await expect(page).toHaveURL(origin.origin + '/issues');
  // A stale access token triggers the normal HttpOnly refresh-cookie exchange on reload.
  await page.evaluate(() => { localStorage.setItem('accessToken', 'expired-fixture-token'); });
  const refreshed = page.waitForResponse(resp => resp.url() === origin.origin + '/v1/auth/refresh' && resp.ok());
  await page.goto('/issues/' + id);
  await refreshed;
  await expect(page.getByText(title, { exact: true }).first()).toBeVisible();
  // A browser upgrade with no credentials must reach the workspace socket and receive its protocol reply.
  const socketReply = await page.evaluate(() => new Promise((resolve, reject) => {
    const socket = new WebSocket(location.origin.replace('https:', 'wss:') + '/v1/ws');
    const timer = setTimeout(() => { socket.close(); reject(new Error('WebSocket upgrade timed out')); }, 8000);
    socket.onmessage = event => { clearTimeout(timer); resolve(JSON.parse(event.data).type); socket.close(); };
    socket.onerror = () => { clearTimeout(timer); reject(new Error('Workspace WebSocket unavailable')); };
  }));
  assert.equal(socketReply, 'error');
  assert.ok(seen.has('/csrf-token'));
  assert.deepEqual([...unexpected], []);
  assert.deepEqual([...sockets], [origin.origin.replace('https:', 'wss:')]);
  console.log('Published browser verified HTTPS login, Secure HttpOnly refresh, CSRF and persisted issue on the workspace hostname.');
} finally {
  await browser.close();
}
