import { expect, test, type Page } from '@playwright/test';
import { json, register } from './workspace';

async function login(page: Page, slug: string, email: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Organization', {exact: true}).fill(slug);
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', {exact: true}).fill(password);
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

test('staff log problem work and read-only users can inspect the persisted plain text', async ({page, browser, playwright}) => {
  test.setTimeout(90_000);
  const api = await playwright.request.newContext({baseURL: process.env.API_BASE_URL});
  const readOnly = await browser.newContext({baseURL: process.env.WEB_BASE_URL});
  try {
    const staff = await register(api);
    const problem = await json(await api.post('/v1/problems', {
      headers: staff.headers, data: {title: 'Intermittent network packet loss'},
    }), 201);
    await login(page, staff.slug, staff.email, staff.password);
    const path = '/problems/' + problem.id;
    await page.goto(path);
    await page.getByRole('button', {name: 'Work log', exact: true}).click();
    await expect(page.getByText('No time logged yet.')).toBeVisible();
    await page.getByLabel('Time spent (minutes)').fill('35');
    await page.getByLabel('Work type').selectOption('investigation');
    const note = 'Measured R&D latency < 2 ms.\nPreserved literal <code> and **markers**.';
    await page.getByLabel('Work performed').fill(note);
    await page.getByRole('button', {name: 'Log work', exact: true}).click();
    await expect(page.getByRole('status').filter({hasText: 'Work entry saved'})).toBeVisible();
    await expect(page.getByRole('list', {name: 'Work entries'})).toContainText('35 min');
    await page.reload();
    await page.getByRole('button', {name: 'Work log', exact: true}).click();
    const saved = page.getByRole('list', {name: 'Work entries'});
    await expect(saved).toContainText(note);
    await expect(saved).toContainText('Test operator');
    await expect(saved.locator('code,strong').filter({hasText: 'markers'})).toHaveCount(0);
    const rows = await json(await api.get('/v1/problems/' + problem.id + '/worklogs', {headers: staff.headers}));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({time_spent: 35, work_type: 'investigation', user_id: staff.userId});
    expect(rows[0].description).toContain('&lt;code&gt;');

    const permissions = await json(await api.get('/v1/roles/permissions', {headers: staff.headers}));
    const permission = permissions.data.find((p: {resource: string; action: string}) => p.resource === 'problems' && p.action === 'read');
    expect(permission).toBeTruthy();
    const role = await json(await api.post('/v1/roles', {headers: staff.headers, data: {
      name: 'worklog_reader', displayName: 'Problem work log reader', permissionIds: [permission.id],
    }}), 201);
    const email = 'reader@example.test';
    await json(await api.post('/v1/users', {headers: staff.headers, data: {
      name: 'Read-only analyst', email, status: 'active', password: staff.password, roleIds: [role.id],
    }}), 201);
    const viewer = await readOnly.newPage();
    await login(viewer, staff.slug, email, staff.password);
    await viewer.goto(path);
    await viewer.getByRole('button', {name: 'Work log', exact: true}).click();
    await expect(viewer.getByRole('list', {name: 'Work entries'})).toContainText(note);
    await expect(viewer.getByRole('button', {name: 'Log work', exact: true})).toHaveCount(0);
    const session = await json(await api.post('/v1/auth/login', {data: {tenant: staff.slug, email, password: staff.password}}));
    const denied = await api.post('/v1/problems/' + problem.id + '/worklogs', {
      headers: {Authorization: 'Bearer ' + session.accessToken},
      data: {timeSpent: 12, workType: 'analysis', description: 'Read-only user attempt'},
    });
    expect(denied.status()).toBe(403);
  } finally {
    await Promise.all([readOnly.close(), api.dispose()]);
  }
});
