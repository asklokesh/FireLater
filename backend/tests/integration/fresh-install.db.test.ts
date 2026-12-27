/**
 * From nothing: an empty database, the repository's own migrations, then the
 * sign-up page's request, a sign-in and the first ticket.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { migrate, servicesAvailable, startStack, type Stack } from '../helpers/stack.js';
import { createFactories } from '../helpers/factories.js';

vi.unmock('../../src/config/redis.js');

describe.skipIf(!servicesAvailable)('fresh install (PostgreSQL + Redis)', () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await startStack('fresh');
  }, 180_000);

  afterAll(async () => {
    await stack?.close();
  }, 60_000);

  it('accepts a first workspace, account and ticket, and survives re-running the migrations', async () => {
    const make = createFactories(stack);
    expect(await stack.sql('SELECT id FROM public.tenants')).toEqual([]);

    const { admin } = await make.tenant('first');
    const issue = await make.issue(admin, { title: 'The very first ticket' });
    migrate();

    expect((await make.ok(admin, 'GET', `/issues/${issue.id}`)).title).toBe('The very first ticket');
  }, 120_000);
});
