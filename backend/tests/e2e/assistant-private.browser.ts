import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { register, json } from './workspace';

test('a signed-in operator uploads and downloads a private attachment through chat without connecting a provider', async ({
  page,
  playwright,
}) => {
  test.setTimeout(90_000);
  const api = await playwright.request.newContext({ baseURL: process.env.API_BASE_URL });
  try {
    const account = await register(api);
    const { headers } = account;
    const created = await json(
      await api.post('/v1/issues', { headers, data: { title: 'Ticket with private evidence' } }),
      201,
    );
    const id = created.id ?? created.issue.id;
    const attachmentList = '/v1/attachments/issue/' + id;
    const filename = 'evidence.png';
    const bytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/abyL3sAAAAASUVORK5CYII=',
      'base64',
    );
    const assistantRequests: string[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/v1/assistant/chat') assistantRequests.push(request.method());
    });
    await page.goto('/login');
    await page.getByLabel('Organization', { exact: true }).fill(account.slug);
    await page.getByLabel('Email address').fill(account.email);
    await page.getByLabel('Password', { exact: true }).fill(account.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.getByRole('button', { name: 'Open workspace assistant' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Message the assistant').fill('Attach a file');
    await dialog.getByRole('button', { name: 'Send message' }).click();
    await dialog.getByRole('button', { name: /Upload an attachment/i }).click();
    await dialog.getByLabel(/^Entity type/i).selectOption('issue');
    await dialog.getByLabel(/^Entity ID/i).fill(id);
    await dialog.getByLabel(/^File/).setInputFiles({ name: filename, mimeType: 'image/png', buffer: bytes });
    await dialog.getByRole('button', { name: 'Review action' }).click();
    await expect(dialog.getByLabel('Review private action')).toContainText(filename);
    expect((await json(await api.get(attachmentList, { headers }))).attachments).toHaveLength(0);
    const uploaded = page.waitForResponse(
      (r) => new URL(r.url()).pathname === attachmentList && r.request().method() === 'POST',
    );
    await dialog.getByRole('button', { name: 'Confirm and run' }).click();
    const response = await uploaded;
    expect(response.status()).toBe(200);
    expect(await response.request().headerValue('X-FireLater-Private-Action')).toBe(
      'POST /v1/attachments/:entityType/:entityId',
    );
    await expect(dialog.getByText('Action completed')).toBeVisible();
    const persisted = (await json(await api.get(attachmentList, { headers }))).attachments;
    expect(persisted).toHaveLength(1);
    expect(persisted[0].original_filename).toBe(filename);
    await dialog.getByRole('button', { name: 'Done' }).click();
    await dialog.getByRole('button', { name: /Download an attachment/i }).click();
    await dialog.getByLabel(/^ID\b/i).fill(persisted[0].id);
    const file = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Download file' }).click();
    const downloaded = await file;
    expect(downloaded.suggestedFilename()).toBe(filename);
    expect(await readFile((await downloaded.path())!)).toEqual(bytes);
    await dialog.getByRole('button', { name: 'Back to conversation' }).click();
    await expect(dialog.getByRole('log', { includeHidden: true })).toBeEmpty();
    expect(assistantRequests).toEqual([]);
  } finally {
    await api.dispose();
  }
});
