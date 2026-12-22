import { test, expect } from '@playwright/test';
import { json, register } from './workspace';

test('an administrator configures a workflow, revises its ordered actions and sees it run on the matching issue', async ({
  page,
  playwright,
}) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(12_000);
  const api = await playwright.request.newContext({ baseURL: process.env.API_BASE_URL });
  try {
    const admin = await register(api);
    await page.goto('/login');
    await page.getByLabel('Organization', { exact: true }).fill(admin.slug);
    await page.getByLabel('Email address').fill(admin.email);
    await page.getByLabel('Password', { exact: true }).fill(admin.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto('/admin/workflows');
    await page.getByRole('button', { name: 'Create Rule', exact: true }).first().click();
    const editor = page.getByRole('dialog');
    await editor.getByLabel('Rule Name').fill('Critical issue triage');
    await editor.getByLabel('Entity Type').selectOption('issue');
    await editor.getByLabel('Trigger').selectOption('on_create');
    await editor.getByRole('button', { name: 'Add Condition' }).click();
    await editor.getByLabel('Condition field').selectOption('priority');
    await editor.getByLabel('Comparison', { exact: true }).selectOption('equals');
    await editor.getByLabel('Comparison value').selectOption('critical');
    await editor.getByRole('button', { name: 'Add Action' }).click();
    await editor.getByLabel('Action type').selectOption('add_comment');
    await editor.getByLabel('Comment text').fill('Initial draft note');
    await editor.getByLabel('Internal note').check();
    await editor.getByRole('button', { name: 'Add Action' }).click();
    await editor.getByLabel('Action type').nth(1).selectOption('assign_to_user');
    await editor.getByLabel('Assignee').selectOption(admin.userId);
    await editor.getByRole('button', { name: 'Move action 2 up' }).click();
    await editor.getByLabel('Execution order').fill('42');
    await editor.getByRole('button', { name: 'Create Rule', exact: true }).click();
    await expect(editor).toHaveCount(0);
    await page.getByRole('button', { name: 'Edit Critical issue triage' }).click();
    await expect(editor.getByLabel('Action type').first()).toHaveValue('assign_to_user');
    await expect(editor.getByLabel('Assignee')).toHaveValue(admin.userId);
    await expect(editor.getByLabel('Execution order')).toHaveValue('42');
    await editor.getByLabel('Comment text').fill('**Workflow triage** requires an investigation.');
    await editor.getByRole('button', { name: 'Update Rule' }).click();
    await expect(editor).toHaveCount(0);
    const rules = await json(await api.get('/v1/workflows/rules', { headers: admin.headers }));
    const saved = rules.data.find((row: { name: string }) => row.name === 'Critical issue triage');
    expect(saved.conditions[0]).toMatchObject({ field: 'priority', value: 'critical', operator: 'equals' });
    expect(saved.actions.map((action: { action_type: string }) => action.action_type)).toEqual([
      'assign_to_user',
      'add_comment',
    ]);
    const issue = await json(
      await api.post('/v1/issues', {
        headers: admin.headers,
        data: { title: 'Critical workflow test incident', priority: 'critical' },
      }),
      201,
    );
    await expect
      .poll(
        async () => {
          const notes = await json(
            await api.get('/v1/issues/' + issue.id + '/comments', { headers: admin.headers }),
          );
          return notes.data.filter(
            (comment: { content: string; is_internal: boolean }) =>
              comment.is_internal && comment.content.includes('Workflow triage'),
          ).length;
        },
        { timeout: 25_000 },
      )
      .toBe(1);
    const updated = await json(await api.get('/v1/issues/' + issue.id, { headers: admin.headers }));
    expect(updated.assigned_to).toBe(admin.userId);
    await page.getByRole('button', { name: /Execution Logs/ }).click();
    await page.reload();
    await page.getByRole('button', { name: /Execution Logs/ }).click();
    await expect(
      page.getByRole('row').filter({ hasText: 'Critical issue triage' }).filter({ hasText: 'Executed' }),
    ).toBeVisible();
  } finally {
    await api.dispose();
  }
});
