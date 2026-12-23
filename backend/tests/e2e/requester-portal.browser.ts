import { randomUUID } from 'node:crypto';
import { test as base, expect, type Locator, type Page } from '@playwright/test';
import { json, register } from './workspace';

// A phone, and the keyboard only: nothing here clicks or taps.
const test = base.extend<{ portal: Awaited<ReturnType<typeof setUp>> }>({
  portal: async ({ playwright }, use) => {
    const api = await playwright.request.newContext({ baseURL: process.env.API_BASE_URL });
    try {
      await use(await setUp(api));
    } finally {
      await api.dispose();
    }
  },
});
test.use({ viewport: { width: 375, height: 812 } });

async function setUp(api: import('@playwright/test').APIRequestContext) {
  const operator = await register(api);
  const { headers } = operator;
  const roles = await json(await api.get('/v1/roles', { headers }));
  const requester = roles.data.find((r: { name: string }) => r.name === 'requester');
  const password = randomUUID() + 'Aa1!';
  const email = 'employee@example.test';
  await json(
    await api.post('/v1/users', { headers, data: { email, password, name: 'Erin Employee', roleIds: [requester.id] } }),
    201,
  );
  await json(
    await api.post('/v1/catalog/items', { headers, data: { name: 'Replacement headset', shortDescription: 'USB headset', formSchema: { fields: [{ name: 'note', label: 'Note', type: 'text' }] } } }),
    201,
  );
  return { api, slug: operator.slug, email, password, headers };
}

/** Tab until the element has focus, then it can be used from the keyboard. */
async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let presses = 0; presses < 80; presses++) {
    if (await target.evaluate((node) => node === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('Not reachable with the keyboard: ' + target);
}
async function press(page: Page, target: Locator) {
  await tabTo(page, target);
  await page.keyboard.press('Enter');
}
async function type(page: Page, target: Locator, text: string) {
  await tabTo(page, target);
  await page.keyboard.type(text);
}
async function fits(page: Page) {
  const width = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));
  expect(width, page.url()).toBeLessThanOrEqual(375);
}

test('an employee reports, orders, replies, cancels and reopens on a phone with the keyboard', async ({
  page,
  portal,
}) => {
  await page.goto('/login');
  await type(page, page.getByLabel('Organization', { exact: true }), portal.slug);
  await type(page, page.getByLabel('Email address', { exact: true }), portal.email);
  await type(page, page.getByLabel('Password', { exact: true }), portal.password);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/portal$/);
  await expect(page.getByRole('heading', { name: 'How can we help?' })).toBeVisible();
  for (const name of ['Problems', 'On-Call', 'Cloud', 'Reports', 'Administration', 'Changes']) {
    await expect(page.getByRole('link', { name, exact: true })).toHaveCount(0);
  }
  await fits(page);

  // The workspace sends a requester back to the portal.
  await page.goto('/problems');
  await expect(page).toHaveURL(/\/portal$/);
  await page.goto('/admin/users');
  await expect(page).toHaveURL(/\/portal$/);

  const nav = page.getByRole('navigation', { name: 'Portal' });
  // The notification inbox is here too, and stays on screen.
  await press(page, page.getByRole('button', { name: 'Notifications', exact: true }));
  const inbox = page.getByRole('region', { name: 'Notifications' });
  await expect(inbox).toBeVisible();
  const box = (await inbox.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(375);
  await page.keyboard.press('Escape');
  await expect(inbox).toHaveCount(0);

  await press(page, nav.getByRole('link', { name: 'Report an issue' }));
  await type(page, page.getByLabel('What is wrong?'), 'Screen flickers after waking');
  await type(page, page.getByLabel('Details (optional)'), 'Started this morning.');
  await page.getByLabel('Screenshots or files (optional)').setInputFiles({
    name: 'flicker.png',
    mimeType: 'image/png',
    buffer: Buffer.from('89504e470d0a1a0a', 'hex'),
  });
  await fits(page);
  await press(page, page.getByRole('button', { name: 'Submit' }));
  await expect(page).toHaveURL(/\/portal\/items\/issue\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { name: 'Screen flickers after waking' })).toBeVisible();
  await expect(page.getByText('flicker.png')).toBeVisible();
  const issueUrl = page.url();
  const issueId = issueUrl.split('/').pop()!;
  await fits(page);

  // The service desk answers, and keeps a note to itself.
  const { api, headers } = portal;
  for (const data of [
    { content: 'Is the dock connected?' },
    { content: 'INTERNAL: probably the dock firmware', isInternal: true },
  ]) {
    await json(await api.post(`/v1/issues/${issueId}/comments`, { headers, data }), 201);
  }
  await page.reload();
  await expect(page.getByText('Is the dock connected?')).toBeVisible();
  await expect(page.getByText('INTERNAL:')).toHaveCount(0);
  await type(page, page.getByLabel('Your reply'), 'Yes, it is in the dock.');
  await press(page, page.getByRole('button', { name: 'Send reply' }));
  await expect(page.getByText('Yes, it is in the dock.')).toBeVisible();
  const chooser = page.waitForEvent('filechooser');
  await press(page, page.getByRole('button', { name: 'Add file' }));
  await (await chooser).setFiles({ name: 'dock.png', mimeType: 'image/png', buffer: Buffer.from('89504e47', 'hex') });
  await expect(page.getByText('dock.png')).toBeVisible();
  await fits(page);

  await press(page, page.getByRole('button', { name: 'Cancel this issue' }));
  await press(page, page.getByRole('button', { name: 'Yes, cancel it' }));
  await expect(page.getByText('Closed', { exact: true })).toBeVisible();
  await press(page, page.getByRole('button', { name: 'Reopen' }));
  await expect(page.getByText('Being worked on', { exact: true })).toBeVisible();

  await press(page, nav.getByRole('link', { name: 'Request something' }));
  await press(page, page.getByRole('link', { name: /Replacement headset/ }));
  await expect(page.getByRole('heading', { name: 'Replacement headset' })).toBeVisible();
  await fits(page);
  await press(page, page.getByRole('button', { name: 'Submit Request' }));
  await expect(page.getByRole('heading', { name: 'Request Submitted!' })).toBeVisible();
  await press(page, page.getByRole('link', { name: 'Track this request' }));
  await expect(page.getByText('Received', { exact: true })).toBeVisible();
  await press(page, page.getByRole('button', { name: 'Cancel this request' }));
  await type(page, page.getByLabel('Why?'), 'Found the old one');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Cancelled', { exact: true })).toBeVisible();
  await fits(page);

  await press(page, nav.getByRole('link', { name: 'My items' }));
  const open = page.getByRole('list', { name: 'Open items' });
  await expect(open.getByRole('link')).toHaveCount(1);
  await expect(open.getByRole('link', { name: /Screen flickers/ })).toBeVisible();
  await press(page, page.getByRole('button', { name: 'Closed' }));
  await expect(page.getByRole('list', { name: 'Closed items' }).getByRole('link', { name: /Replacement headset/ })).toBeVisible();
  await fits(page);

  await press(page, nav.getByRole('link', { name: 'Home' }));
  await type(page, page.getByRole('searchbox', { name: 'Search services and my items' }), 'headset');
  await page.keyboard.press('Enter');
  const results = page.getByRole('region', { name: 'Search results' });
  await expect(results.getByRole('link', { name: 'Replacement headset', exact: true })).toBeVisible();
  await expect(results.getByRole('list', { name: 'Matching items' }).getByRole('link')).toHaveCount(1);
  await fits(page);
});
