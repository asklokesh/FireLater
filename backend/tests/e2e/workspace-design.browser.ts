import { test as base, expect, type Page } from '@playwright/test';
import { register, json } from './workspace';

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

async function signIn(page: Page, account: { slug: string; email: string; password: string }) {
  await page.getByLabel('Organization', { exact: true }).fill(account.slug);
  await page.getByLabel('Email address', { exact: true }).fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill(account.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

test('appearance follows the system, persists an override, and reaches auth, workspace and assistant', async ({
  page,
  account,
}) => {
  test.setTimeout(90_000);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/login');
  const appearance = page.getByRole('combobox', { name: 'Color scheme' });
  await expect(appearance).toHaveValue('system');
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  await page.waitForLoadState('networkidle');
  await appearance.focus();
  await page.keyboard.press('l');
  await page.keyboard.press('Tab');
  await expect(appearance).toHaveValue('light');
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'light');
  await page.reload();
  await expect(appearance).toHaveValue('light');
  await signIn(page, account);
  await appearance.selectOption('dark');
  await expect(page.getByRole('banner')).toHaveCSS('background-color', 'rgb(24, 41, 53)');
  await page.getByRole('button', { name: 'Open workspace assistant' }).click();
  await expect(page.locator('dialog[open]')).toHaveCSS('background-color', 'rgb(24, 41, 53)');
  await page.keyboard.press('Escape');
  await appearance.selectOption('system');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'light');
});

test('an on-call manager can schedule a Sunday handoff, add its first member and reopen edited settings from mobile', async ({
  page,
  account,
}) => {
  test.setTimeout(90_000);
  await page.goto('/login');
  await signIn(page, account);
  await page.goto('/oncall');
  await page.getByRole('link', { name: 'New Schedule' }).first().click();
  await page.getByLabel('Schedule name').fill('Release coverage');
  await page.getByLabel('Timezone').selectOption('Europe/London');
  await page.getByLabel('Rotation length').fill('3');
  await page.getByLabel('Handoff Time').fill('06:45');
  await page.getByLabel('Handoff Day').selectOption('0');
  await page.getByRole('button', { name: 'Create schedule' }).click();
  const nav = page.getByRole('navigation', { name: 'Breadcrumb' });
  await expect(nav.getByText('Release coverage', { exact: true })).toHaveAttribute('aria-current', 'page');
  await page.getByRole('button', { name: 'Add rotation member' }).click();
  await page.getByLabel('Select User').selectOption(account.userId);
  await page.getByRole('button', { name: 'Add Member', exact: true }).last().click();
  await expect(page.getByText(account.email, { exact: true }).last()).toBeVisible();
  await page.getByRole('button', { name: 'Add shift', exact: true }).click();
  const booking = page.getByRole('dialog', { name: 'Schedule shift' });
  await booking.getByLabel('User', { exact: true }).selectOption(account.userId);
  const dates = await page.evaluate(() =>
    [-1, 1].map((offset) => {
      const d = new Date();
      d.setDate(d.getDate() + offset);
      return (
        d.getFullYear() +
        '-' +
        String(d.getMonth() + 1).padStart(2, '0') +
        '-' +
        String(d.getDate()).padStart(2, '0')
      );
    }),
  );
  await booking.getByLabel('Start Date').fill(dates[0]);
  await booking.getByLabel('End Date').fill(dates[1]);
  await booking.getByRole('button', { name: 'Schedule shift' }).click();
  await expect(booking).toBeHidden();
  await expect(page.getByText('No one currently on-call')).toHaveCount(0);
  await page.getByRole('button', { name: 'Next week' }).click();
  await expect(
    page.getByRole('region', { name: 'Weekly coverage' }).getByText('Rotation', { exact: true }).first(),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Edit Schedule' }).click();
  await expect(page.getByLabel('Handoff Day')).toHaveValue('0');
  await expect(page.getByLabel('Rotation length')).toHaveValue('3');
  await expect(page.getByLabel('Handoff Time')).toHaveValue('06:45');
  await page.getByLabel('Schedule name').fill('Weekend coverage');
  await page.getByLabel('Rotation Type').selectOption('bi_weekly');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(nav.getByText('Weekend coverage')).toBeVisible();
  const detail = page.url();
  await nav.getByRole('link', { name: 'On-call' }).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/oncall$/);
  await page.goto(detail);
  await page.getByRole('button', { name: 'Edit Schedule' }).click();
  await expect(page.getByLabel('Rotation Type')).toHaveValue('bi_weekly');
  await expect(page.getByLabel('Timezone')).toHaveValue('Europe/London');
  expect(await page.locator('main').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy();
});

test('an assigned group member can approve a request and see the persisted decision', async ({
  page,
  playwright,
  account,
}) => {
  test.setTimeout(90_000);
  const api = await playwright.request.newContext({
    baseURL: process.env.API_BASE_URL,
    extraHTTPHeaders: account.headers,
  });
  try {
    const group = await json(await api.post('/v1/groups', { data: { name: 'Review team' } }), 201);
    await json(
      await api.post('/v1/groups/' + group.id + '/members', { data: { userId: account.userId } }),
      201,
    );
    const item = await json(
      await api.post('/v1/catalog/items', {
        data: {
          name: 'Archive access',
          approvalRequired: true,
          approvalGroupId: group.id,
          formSchema: { fields: [{ name: 'reason', label: 'Reason', type: 'text' }] },
        },
      }),
      201,
    );
    const request = await json(
      await api.post('/v1/requests', { data: { catalogItemId: item.id, formData: { reason: 'Audit' } } }),
      201,
    );
    await page.goto('/login');
    await signIn(page, account);
    await page.goto('/requests/approvals');
    const row = page.getByRole('row').filter({ hasText: 'Archive access' });
    await row.getByTitle('Approve', { exact: true }).click();
    const dialog = page.getByRole('dialog', { name: /approve request/i });
    await dialog.getByLabel('Comments').fill('Approved for the audit');
    await dialog.getByRole('button', { name: /approve/i }).click();
    await expect(page.getByText('All caught up!')).toBeVisible();
    const result = await json(await api.get('/v1/requests/' + request.id));
    expect(result.status).toBe('approved');
  } finally {
    await api.dispose();
  }
});

test('a user without schedule management permission cannot create a schedule through the UI or API', async ({
  page,
  playwright,
  account,
}) => {
  const api = await playwright.request.newContext({
    baseURL: process.env.API_BASE_URL,
    extraHTTPHeaders: account.headers,
  });
  const viewer = {
    email: 'viewer@example.test',
    name: 'Viewer',
    password: account.password,
    status: 'active',
  };
  try {
    // A workspace account without the permission. A user created with no role becomes a requester,
    // and requester-only accounts use the portal instead of these pages.
    const role = await json(
      await api.post('/v1/roles', { data: { name: 'viewer', displayName: 'Viewer', permissionIds: [] } }),
      201,
    );
    await json(await api.post('/v1/users', { data: { ...viewer, roleIds: [role.id] } }), 201);
    const viewerSession = await json(
      await api.post('/v1/auth/login', {
        data: { tenant: account.slug, email: viewer.email, password: viewer.password },
      }),
    );
    const blocked = await api.post('/v1/oncall/schedules', {
      headers: { Authorization: 'Bearer ' + viewerSession.accessToken },
      data: { name: 'Unauthorized schedule' },
    });
    expect(blocked.status()).toBe(403);
    await page.goto('/login');
    await signIn(page, { ...viewer, slug: account.slug });
    await page.goto('/oncall/schedules/new');
    await expect(
      page.getByRole('alert').filter({ hasText: 'Schedule management permission is required' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create schedule' })).toHaveCount(0);
  } finally {
    await api.dispose();
  }
});
