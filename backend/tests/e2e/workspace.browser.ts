import { test as base, expect } from '@playwright/test';
import { register } from './workspace';

const test = base.extend<{ account: Awaited<ReturnType<typeof register>> }>({
  account: async ({ playwright }, use) => {
    const api = await playwright.request.newContext({ baseURL: process.env.API_BASE_URL });
    try {
      await use(await register(api));
    } finally {
      await api.dispose();
    }
  },
});
test.beforeEach(async ({ page, account }) => {
  await page.goto('/login');
  await page.getByLabel('Organization', { exact: true }).fill(account.slug);
  await page.getByLabel('Email address', { exact: true }).fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill(account.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
});
test('an operator can open assistant settings, navigate by chat, and use the queue on a phone', async ({
  page,
}) => {
  await expect(page.getByText('Priority distribution', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Open workspace assistant' }).click();
  await page.getByRole('button', { name: 'Provider settings' }).click();
  await expect(page.getByRole('heading', { name: 'Model connection' })).toBeVisible();
  await expect(page.getByLabel('Provider', { exact: true }).locator('option')).toHaveCount(3);
  await page.getByRole('button', { name: 'Back to conversation' }).click();
  await page.getByLabel('Message the assistant').fill('Open my approvals');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page).toHaveURL(/\/requests\/approvals$/);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/my-work');
  await expect(page.getByRole('heading', { name: 'My work', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(390);
});
test('an administrator can preview an import, execute it and find the imported issue', async ({
  page,
  playwright,
  account,
}) => {
  await page.goto('/admin/import');
  await page.getByLabel('Source file').setInputFiles({
    name: 'release.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('external_id,title,priority\nrelease-01,Warehouse checkout timeout,high\n'),
  });
  await page.getByRole('button', { name: 'Preview file' }).click();
  await expect(page.getByRole('cell', { name: 'Warehouse checkout timeout' })).toBeVisible();
  await page.getByRole('button', { name: 'Import records', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '1 imported' })).toBeVisible();
  const api = await playwright.request.newContext({
    baseURL: process.env.API_BASE_URL,
    extraHTTPHeaders: account.headers,
  });
  try {
    const result = await api.get('/v1/issues');
    expect((await result.json()).data.map((i: { title: string }) => i.title)).toContain(
      'Warehouse checkout timeout',
    );
  } finally {
    await api.dispose();
  }
});
test('enterprise sign-in offers both protocols, protects secrets, and explains an unconfigured organization', async ({
  page,
  account,
}) => {
  await page.goto('/admin/sso');
  await page.getByRole('button', { name: 'Add provider' }).click();
  await expect(page.getByLabel('Client secret')).toHaveAttribute('type', 'password');
  await page.getByLabel('Protocol').selectOption('saml');
  await expect(page.getByLabel('Signing certificate (PEM)')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.goto('/login');
  await page.getByLabel('Organization', { exact: true }).fill(account.slug);
  await page.getByRole('button', { name: 'Enterprise sign-in' }).click();
  await expect(page.getByRole('status')).toHaveText(/No enabled identity provider/);
});

// Walk every static signed-in page in the current build. Detail pages need real records and have their own journeys.
const groups = {
  operations: [
    '/dashboard',
    '/my-work',
    '/issues',
    '/issues/new',
    '/problems',
    '/problems/new',
    '/changes',
    '/changes/new',
    '/changes/cab',
    '/changes/calendar',
  ],
  delivery: [
    '/requests',
    '/requests/approvals',
    '/catalog',
    '/applications',
    '/applications/new',
    '/assets',
    '/cloud',
    '/cloud/accounts/new',
    '/knowledge-base',
    '/knowledge-base/new',
  ],
  insights: [
    '/oncall',
    '/oncall/schedules/new',
    '/reports',
    '/reports/builder',
    '/search',
    '/search/analytics',
  ],
  administration: [
    '/admin/users',
    '/admin/users/new',
    '/admin/groups',
    '/admin/roles',
    '/admin/settings',
    '/admin/workflows',
    '/admin/sla',
    '/admin/email',
    '/admin/integrations',
    '/admin/import',
    '/admin/sso',
  ],
  governance: [
    '/admin/audit-logs',
    '/admin/access-recertification',
    '/admin/compliance-reports',
    '/admin/data-security',
    '/admin/maker-checker',
    '/admin/pam',
    '/admin/sod-policies',
    '/admin/vendor-risk',
  ],
};
for (const [area, paths] of Object.entries(groups)) {
  test('signed-in ' + area + ' pages render with working API reads', async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('response', (r) => {
      const url = new URL(r.url());
      if (url.pathname.startsWith('/v1/') && r.status() >= 400) errors.push(r.status() + ' ' + url.pathname);
    });
    for (const path of paths) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(200);
      await expect(page.getByRole('main')).toBeVisible();
      if (path === '/applications') {
        await page.getByText('Fleet health distribution', { exact: true }).click();
        await expect(page.getByText('Health score distribution', { exact: true })).toBeVisible();
      }
      await expect(page.getByRole('button', { name: 'Open workspace assistant' })).toBeVisible();
      await page.waitForLoadState('networkidle');
    }
    expect(errors, area + ' route failures').toEqual([]);
  });
}

test('save, reorder, reopen and remove a shared dashboard view', async ({ page }) => {
  await page.getByRole('button', { name: 'New view' }).click();
  const editor = page.getByRole('dialog');
  await editor.getByLabel('View name').fill('Release desk');
  await editor.getByLabel('Priority distribution', { exact: true }).uncheck();
  await editor.getByRole('button', { name: 'Move Recent activity up' }).click();
  await editor.getByLabel('Volume data source').selectOption('changes');
  await editor.getByLabel('Recent activity data source').selectOption('request');
  await editor.getByLabel('Default volume period').selectOption('30');
  await editor.getByLabel('Share with workspace').check();
  await editor.getByRole('button', { name: 'Save view' }).click();
  await expect(page.getByRole('heading', { name: 'Release desk' })).toBeVisible();
  await expect(page).toHaveURL(/view=[0-9a-f-]+/);
  await page.reload();
  await expect(page.getByLabel('Change volume period')).toHaveValue('30');
  await expect(page.getByLabel('Filter activity type')).toHaveValue('request');
  await expect(page.locator('.overview-grid h2')).toHaveText([
    'Recent activity',
    'Change volume',
    'Change schedule',
  ]);
  await page.getByRole('button', { name: 'Edit view' }).click();
  await editor.getByLabel('View name').fill('Morning review');
  await editor.getByRole('button', { name: 'Save view' }).click();
  await expect(page.getByRole('heading', { name: 'Morning review' })).toBeVisible();
  await page.getByRole('button', { name: 'Edit view' }).click();
  await editor.getByRole('button', { name: 'Delete view' }).click();
  await editor.getByRole('button', { name: 'Confirm delete' }).click();
  await expect(page.getByRole('heading', { name: 'Operations overview' })).toBeVisible();
});
