import { test, expect } from '@playwright/test';
import { register } from './workspace';

test('an administrator connects Entra SCIM, sees provisioning counts, and revokes access', async ({
  page,
  playwright,
}) => {
  const api = await playwright.request.newContext({ baseURL: process.env.API_BASE_URL });
  try {
    const account = await register(api);
    await page.goto('/login');
    await page.getByLabel('Organization', { exact: true }).fill(account.slug);
    await page.getByLabel('Email address', { exact: true }).fill(account.email);
    await page.getByLabel('Password', { exact: true }).fill(account.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto('/admin/directory');
    await expect(page.getByRole('heading', { name: 'Directory provisioning' })).toBeVisible();
    const scim = new URL(await page.getByLabel('SCIM tenant URL').inputValue()).pathname;
    await page.getByRole('button', { name: 'Generate token' }).click();
    const token = await page.getByLabel('New secret token').inputValue();
    const response = await api.post(scim + '/Users', {
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/scim+json' },
      data: {
        userName: 'browser-entra@example.test',
        displayName: 'Browser Entra user',
        externalId: 'browser-person',
        active: true,
      },
    });
    expect(response.status()).toBe(201);
    await page.getByRole('button', { name: 'Dismiss token' }).click();
    await page.reload();
    await expect(page.getByText('Provisioning token enabled · 1 user · 0 groups')).toBeVisible();
    await expect(page.getByLabel('New secret token')).toHaveCount(0);
    await page.getByRole('button', { name: 'Revoke token' }).click();
    await page.getByRole('button', { name: 'Confirm revocation' }).click();
    await expect(page.getByText('Provisioning token revoked.')).toBeVisible();
    expect((await api.get(scim + '/Users', { headers: { authorization: 'Bearer ' + token } })).status()).toBe(
      401,
    );
  } finally {
    await api.dispose();
  }
});
