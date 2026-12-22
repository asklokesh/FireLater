import { expect, test, type Page } from '@playwright/test';
import { createCommentRecords } from './record-activity';
import { json, register } from './workspace';

async function signIn(page: Page, account: Awaited<ReturnType<typeof register>>) {
  await page.goto('/login');
  await page.getByLabel('Organization', { exact: true }).fill(account.slug);
  await page.getByLabel('Email address', { exact: true }).fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill(account.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

test('existing and newly posted comments display formatted text across record types', async ({ playwright, page }) => {
  test.setTimeout(90_000);
  const api = await playwright.request.newContext({ baseURL: process.env.API_BASE_URL });
  try {
    const account = await register(api);
    const records = await createCommentRecords(api, account.headers);
    await signIn(page, account);
    for (const [type, id] of Object.entries(records)) {
      await test.step(type, async () => {
        const path = '/' + type + '/' + id;
        const posts = '/v1' + path + '/comments';
        await json(await api.post(posts, { headers: account.headers, data: { content: 'Existing **handoff**' } }), 201);
        await page.goto(path);
        if (type === 'requests') await page.getByRole('button', { name: /^Comments/ }).click();
        await expect(page.getByText('handoff', { exact: true }).locator('xpath=self::strong | self::b')).toBeVisible();
        const input = page.getByPlaceholder('Add a comment...');
        await input.fill('Verified **owner** & status\n\nUse `<p>` in the example.');
        await input.locator('xpath=ancestor::form').getByRole('button', { name: 'Send', exact: true }).click();
        await expect(page.locator('strong, b').filter({ hasText: /^owner$/ })).toBeVisible();
        await expect(page.locator('code').filter({ hasText: /^<p>$/ })).toBeVisible();
        await page.reload();
        if (type === 'requests') await page.getByRole('button', { name: /^Comments/ }).click();
        await expect(page.locator('strong, b').filter({ hasText: /^owner$/ })).toBeVisible();
        await expect(page.getByText('<p>Verified', { exact: false })).toHaveCount(0);
      });
    }
  } finally {
    await api.dispose();
  }
});

test('issue edits survive a comment, merge independent edits, and ask before replacing a competing title', async ({ playwright, page }) => {
  test.setTimeout(90_000);
  const api = await playwright.request.newContext({ baseURL: process.env.API_BASE_URL });
  try {
    const account = await register(api);
    const headers = account.headers;
    const issue = await json(await api.post('/v1/issues', { headers, data: { title: 'Operations handoff' } }), 201);
    const path = '/issues/' + issue.id;
    const endpoint = '/v1' + path;
    const read = async () => json(await api.get(endpoint, { headers }));
    const change = async (data: Record<string, string>) => json(await api.put(endpoint, { headers, data }));
    const save = page.getByRole('button', { name: 'Save', exact: true });
    const edit = page.getByRole('button', { name: 'Edit', exact: true });
    const title = page.getByLabel('Title', { exact: true });
    await signIn(page, account);
    await page.goto(path + '/edit');
    await title.fill('Assigned operations handoff');
    await json(await api.post(endpoint + '/comments', { headers, data: { content: 'Initial assignment' } }), 201);
    await save.click();
    await expect(edit).toBeVisible();
    expect((await read()).title).toBe('Assigned operations handoff');

    await edit.click();
    await title.fill('Local handoff');
    await change({ priority: 'high' });
    await save.click();
    await expect(edit).toBeVisible();
    expect(await read()).toMatchObject({ title: 'Local handoff', priority: 'high' });

    for (const choice of ['Use latest', 'Keep my']) {
      await edit.click();
      const mine = 'My handoff ' + choice;
      const theirs = 'Other handoff ' + choice;
      await title.fill(mine);
      await change({ title: theirs });
      await save.click();
      await expect(title).toHaveValue(mine);
      await expect(save).toBeDisabled();
      expect((await read()).title).toBe(theirs);
      await page.getByRole('button', { name: choice + ' title', exact: true }).click();
      await save.click();
      await expect(edit).toBeVisible();
      expect((await read()).title).toBe(choice === 'Keep my' ? mine : theirs);
    }
  } finally {
    await api.dispose();
  }
});

test('application saves merge independent metadata keys and resolve a competing version', async ({ playwright, page }) => {
  const api = await playwright.request.newContext({ baseURL: process.env.API_BASE_URL });
  try {
    const account = await register(api);
    const headers = account.headers;
    const original = { short_name: 'CATALOG', version: '1', imported: { reference: 24, cleared: null } };
    const app = await json(await api.post('/v1/applications', { headers, data: { name: 'Catalog system', tier: 'P3', metadata: original } }), 201);
    const path = '/applications/' + app.id;
    const endpoint = '/v1' + path;
    const change = (metadataPatch: Record<string, unknown>) => api.put(endpoint, { headers, data: { metadataPatch } }).then(response => json(response));
    await signIn(page, account);
    await page.goto(path + '/edit');
    const version = page.getByLabel('Version', { exact: true });
    const save = page.getByRole('button', { name: 'Save Changes' });
    await version.fill('2');
    await change({ parallel: 'saved' });
    await save.click();
    await expect(page).toHaveURL(new RegExp(path + '$'));
    expect((await json(await api.get(endpoint, { headers }))).metadata).toEqual({ ...original, parallel: 'saved', version: '2' });
    await page.goto(path + '/edit');
    await version.fill('');
    await change({ version: '3' });
    await save.click();
    await expect(save).toBeDisabled();
    await expect(version).toHaveValue('');
    await page.getByRole('button', { name: 'Keep my version' }).click();
    await save.click();
    await expect(page).toHaveURL(new RegExp(path + '$'));
    const result = await json(await api.get(endpoint, { headers }));
    expect(result.metadata).toEqual({ short_name: 'CATALOG', imported: original.imported, parallel: 'saved' });
  } finally {
    await api.dispose();
  }
});

test('change edits preserve local time, merge independent edits and protect competing titles', async ({ playwright, page }) => {
  const api = await playwright.request.newContext({ baseURL: process.env.API_BASE_URL });
  try {
    const account = await register(api);
    const headers = account.headers;
    const change = await json(await api.post('/v1/changes', { headers, data: { title: 'Maintenance window', type: 'standard' } }), 201);
    const path = '/changes/' + change.id;
    const endpoint = '/v1' + path;
    const update = (data: Record<string,string>) => api.put(endpoint, { headers, data }).then(response => json(response));
    const read = () => api.get(endpoint, { headers }).then(response => json(response));
    await signIn(page, account);
    await page.goto(path);
    const edit = page.getByRole('button', { name: 'Edit', exact: true });
    const save = page.getByRole('button', { name: 'Save', exact: true });
    const start = page.getByLabel('Planned start');
    const end = page.getByLabel('Planned end');
    const date = '2027-06-07T14:25';
    await edit.click();
    await start.fill(date);
    await end.fill('2027-06-07T15:25');
    await update({ title: 'Coordinated maintenance' });
    await save.click();
    await expect(edit).toBeVisible();
    const expected = await page.evaluate(value => new Date(value).toISOString(), date);
    expect(await read()).toMatchObject({ title: 'Coordinated maintenance', planned_start: expected });
    await edit.click();
    await expect(start).toHaveValue(date);
    await page.getByPlaceholder('Change title').fill('My edited title');
    await end.fill('');
    await update({ title: 'Other edited title' });
    await save.click();
    await expect(save).toBeDisabled();
    await page.getByRole('button', { name: 'Use latest title' }).click();
    await save.click();
    await expect(edit).toBeVisible();
    expect(await read()).toMatchObject({ title: 'Other edited title', planned_start: expected, planned_end: null });
  } finally {
    await api.dispose();
  }
});
