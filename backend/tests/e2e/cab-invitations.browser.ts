import { test, expect, type Page } from '@playwright/test';
import { register, json } from './workspace';

async function login(page: Page, slug: string, email: string, password: string, home = /\/dashboard$/) {
  await page.goto('/login');
  await page.getByLabel('Organization', { exact: true }).fill(slug);
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(home);
}

test('a CAB organizer invites a workspace requester who opens the inbox link and accepts the meeting', async ({
  page,
  browser,
  playwright,
}) => {
  test.setTimeout(90_000);
  const api = await playwright.request.newContext({ baseURL: process.env.API_BASE_URL });
  const recipient = await browser.newContext({ baseURL: process.env.WEB_BASE_URL });
  try {
    const chair = await register(api);
    const roles = await json(await api.get('/v1/roles', { headers: chair.headers }));
    const requester = (roles.data || roles).find((r: { name: string }) => r.name === 'requester');
    const email = 'attendee@example.test';
    const staff = await json(
      await api.post('/v1/users', {
        headers: chair.headers,
        data: {
          email,
          name: 'CAB attendee',
          password: chair.password,
          status: 'active',
          roleIds: [requester.id],
        },
      }),
      201,
    );
    await login(page, chair.slug, chair.email, chair.password);
    await page.goto('/changes/cab');
    await page.getByRole('button', { name: 'Schedule Meeting' }).first().click();
    await page.getByPlaceholder('e.g., Weekly CAB Meeting').fill('December deployment review');
    await page.getByLabel('Start date and time').fill('2030-12-15T10:30');
    await page.getByRole('button', { name: 'Create Meeting' }).click();
    await page.getByText('December deployment review', { exact: true }).click();
    await page.getByRole('button', { name: 'Attendees', exact: true }).click();
    await page.getByRole('button', { name: 'Add Attendee', exact: true }).click();
    await page.getByLabel('Attendee', { exact: true }).selectOption(staff.id);
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByText(email, { exact: true })).toBeVisible();
    const viewer = await recipient.newPage();
    await login(viewer, chair.slug, email, chair.password, /\/portal$/);
    await expect(viewer.getByRole('navigation', { name: 'Portal' })).toBeVisible();
    await expect(viewer.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
    await viewer.getByRole('button', { name: 'Notifications', exact: true }).click();
    const invitation = viewer
      .getByRole('listitem')
      .filter({ hasText: 'CAB invitation · December deployment review' });
    await invitation.getByRole('link', { name: 'View invitation' }).click();
    await expect(viewer.getByRole('heading', { name: 'December deployment review' })).toBeVisible();
    await viewer.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(viewer.getByRole('status').filter({ hasText: 'Your attendance · accepted' })).toBeVisible();
    const id = new URL(viewer.url()).pathname.split('/').at(-1);
    const attendance = await json(
      await api.get('/v1/changes/cab-meetings/' + id + '/attendees', { headers: chair.headers }),
    );
    expect(attendance.data.find((a: { user_id: string }) => a.user_id === staff.id).attendance_status).toBe(
      'accepted',
    );
    // An emailed workspace link survives sign-in in a fresh tab without accepting an arbitrary return URL.
    const fresh = await browser.newContext({ baseURL: process.env.WEB_BASE_URL });
    try {
      const incoming = await fresh.newPage();
      await incoming.goto('/my-work/cab/' + id);
      await expect(incoming).toHaveURL(/\/login$/);
      await incoming.getByLabel('Organization', { exact: true }).fill(chair.slug);
      await incoming.getByLabel('Email address').fill(email);
      await incoming.getByLabel('Password', { exact: true }).fill(chair.password);
      await incoming.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(incoming.getByRole('heading', { name: 'December deployment review' })).toBeVisible();
      await expect(
        incoming.getByRole('status').filter({ hasText: 'Your attendance · accepted' }),
      ).toBeVisible();
    } finally {
      await fresh.close();
    }
    const other = await register(api);
    expect((await api.get('/v1/changes/cab-invitations/' + id, { headers: other.headers })).status()).toBe(
      404,
    );
    const session = await json(
      await api.post('/v1/auth/login', { data: { tenant: chair.slug, email, password: chair.password } }),
    );
    expect(
      (
        await api.put('/v1/changes/cab-meetings/' + id + '/attendees/' + chair.userId, {
          headers: { Authorization: 'Bearer ' + session.accessToken },
          data: { status: 'declined' },
        })
      ).status(),
    ).toBe(403);
  } finally {
    await Promise.all([recipient.close(), api.dispose()]);
  }
});
