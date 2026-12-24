import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const database = vi.hoisted(() => {
  const url = process.env.RELEASE_TEST_DATABASE_URL || process.env.APPROVAL_IT_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  if (process.env.RELEASE_TEST_REDIS_URL) process.env.REDIS_URL = process.env.RELEASE_TEST_REDIS_URL;
  return url;
});

type Approval = { id: string; status: string; step_number: number; can_decide: boolean; approver_id: string | null;
  approver_name: string | null; approver_group_name: string | null; delegated_to_name: string | null };

// Uses a newly provisioned tenant in an already migrated PostgreSQL database.
describe.skipIf(!database)('multi-step approvals and fulfillment tasks on PostgreSQL', () => {
  const tenant = 'plan-test-' + randomUUID().slice(0, 8);
  const schema = 'tenant_' + tenant.replaceAll('-', '_');
  let pool: typeof import('../../src/config/database.js').pool;
  let requests: typeof import('../../src/services/requests.js').requestService;
  let tasks: typeof import('../../src/services/request-tasks.js').requestTaskService;
  let catalog: typeof import('../../src/services/catalog.js').catalogItemService;
  let tenants: typeof import('../../src/services/tenant.js').tenantService;
  let tenantId: string;
  const user: Record<string, string> = {};
  const group: Record<string, string> = {};
  const formSchema = { fields: [{ name: 'env', label: 'Environment', type: 'text' }] };

  const sql = async <T = Record<string, string>>(text: string, values: unknown[] = []) =>
    (await pool.query(text.replaceAll('{s}', schema), values)).rows as T[];

  beforeAll(async () => {
    ({ pool } = await import('../../src/config/database.js'));
    ({ requestService: requests } = await import('../../src/services/requests.js'));
    ({ requestTaskService: tasks } = await import('../../src/services/request-tasks.js'));
    ({ catalogItemService: catalog } = await import('../../src/services/catalog.js'));
    ({ tenantService: tenants } = await import('../../src/services/tenant.js'));
    tenantId = (await tenants.create({ slug: tenant, name: tenant, adminEmail: 'admin@plan.test', adminName: 'Admin',
      adminPassword: randomUUID() })).id;
    user.admin = (await sql(`SELECT id FROM {s}.users`))[0].id;
    for (const [name, role] of [['requester', 'requester'], ['orphan', 'requester'], ['manager', 'manager'],
      ['owner', 'manager'], ['ann', 'manager'], ['ben', 'manager'], ['fay', 'manager'], ['outsider', 'manager'],
      ['worker', 'agent'], ['helper', 'agent']]) {
      user[name] = (await sql(`INSERT INTO {s}.users(name,email,password_hash) VALUES($1,$2,'x') RETURNING id`,
        [name, `${name}@plan.test`]))[0].id;
      await sql(`INSERT INTO {s}.user_roles(user_id,role_id) SELECT $1,id FROM {s}.roles WHERE name=$2`, [user[name], role]);
    }
    await sql(`UPDATE {s}.users SET manager_id=$1 WHERE id=$2`, [user.manager, user.requester]);
    for (const [name, members] of [['board', ['ann', 'ben']], ['fallback', ['fay']], ['override', ['outsider']],
      ['it', ['worker']], ['hr', ['helper']], ['empty', []]] as const) {
      group[name] = (await sql(`INSERT INTO {s}.groups(name) VALUES($1) RETURNING id`, [name]))[0].id;
      for (const member of members) {
        await sql(`INSERT INTO {s}.group_members(group_id,user_id) VALUES($1,$2)`, [group[name], user[member]]);
      }
    }
  });

  afterAll(async () => {
    if (tenantId) {
      await pool.query('DROP SCHEMA ' + schema + ' CASCADE');
      await pool.query('DELETE FROM public.tenants WHERE id=$1', [tenantId]);
    }
    await pool?.end();
  });

  const managerStep = { name: 'Manager', approverType: 'manager' as const };
  const userStep = (name: string) => ({ name: 'Owner', approverType: 'user' as const, approverUserId: user[name] });
  const groupStep = (name: string, mode: 'any' | 'all') =>
    ({ name: 'Board', approverType: 'group' as const, approverGroupId: group[name], mode });
  const taskPlan = () => [
    { key: 'laptop', name: 'Prepare laptop', groupId: group.it, dueOffsetDays: 2 },
    { key: 'account', name: 'Create account', groupId: group.hr },
    { key: 'handover', name: 'Hand over', groupId: group.it, dependsOn: ['laptop', 'account'] },
    { key: 'welcome', name: 'Welcome pack', groupId: group.hr, required: false },
  ];
  const item = (extra: Record<string, unknown>) =>
    catalog.create(tenant, { name: 'Item ' + randomUUID(), formSchema, ...extra }, user.admin);
  const submit = async (itemId: string, formData: Record<string, unknown> = {}, who = 'requester') =>
    requests.create(tenant, { catalogItemId: itemId, formData }, user[who]);
  const approvals = async (id: string, actor = user.admin) =>
    (await requests.getApprovals(tenant, id, actor)) as Approval[];
  const pending = async (id: string) => (await approvals(id)).filter((a) => a.status === 'pending');
  const inbox = async (who: string, id: string) =>
    ((await requests.getPendingApprovals(tenant, user[who])) as (Approval & { request_id: string })[])
      .filter((a) => a.request_id === id);
  const decide = async (who: string, id: string, decision: 'approve' | 'reject' = 'approve') => {
    const [mine] = await inbox(who, id);
    expect(mine, `${who} has a pending approval`).toBeDefined();
    return requests[decision](tenant, id, mine.id, '', user[who]);
  };
  const requestTasks = async (id: string) => {
    const rows = await sql<{ id: string; task_key: string; status: string; due_date: Date | null }>(
      `SELECT id,task_key,status,due_date FROM {s}.request_tasks WHERE request_id=$1`, [id]);
    return Object.fromEntries(rows.map((r) => [r.task_key, r]));
  };
  const work = async (who: string, id: string, key: string) =>
    tasks.act(tenant, (await requestTasks(id))[key].id, { userId: user[who], isAdmin: false }, { action: 'complete' });
  const stepStates = async (id: string) => (await tasks.getProgress(tenant, id)).steps.map((s) => s.state);

  it('asks the owner only after the manager approves, and shows each step', async () => {
    const request = await submit((await item({ approvalSteps: [managerStep, userStep('owner')] })).id);
    expect(request.status).toBe('pending_approval');
    expect(await inbox('manager', request.id)).toHaveLength(1);
    expect(await inbox('owner', request.id)).toHaveLength(0);
    expect(await stepStates(request.id)).toEqual(['current', 'upcoming']);
    await decide('manager', request.id);
    expect(await inbox('owner', request.id)).toHaveLength(1);
    expect(await stepStates(request.id)).toEqual(['completed', 'current']);
    expect((await decide('owner', request.id)).status).toBe('approved');
    expect(await stepStates(request.id)).toEqual(['completed', 'completed']);
  });

  it('moves on after one approval for "any one" and waits for everyone for "all"', async () => {
    const any = await submit((await item({ approvalSteps: [groupStep('board', 'any'), userStep('owner')] })).id);
    await decide('ann', any.id);
    expect(await inbox('ben', any.id)).toHaveLength(0);
    expect(await inbox('owner', any.id)).toHaveLength(1);

    const all = await submit((await item({ approvalSteps: [groupStep('board', 'all'), userStep('owner')] })).id);
    expect(await pending(all.id)).toHaveLength(2);
    expect((await decide('ann', all.id)).status).toBe('pending_approval');
    expect(await inbox('owner', all.id)).toHaveLength(0);
    await decide('ben', all.id);
    expect(await inbox('owner', all.id)).toHaveLength(1);
  });

  it('rejects the request at any step, closes the other approvals and creates no tasks', async () => {
    const plan = { approvalSteps: [groupStep('board', 'all'), userStep('owner')], tasks: taskPlan() };
    const first = await submit((await item(plan)).id);
    expect((await decide('ann', first.id, 'reject')).status).toBe('rejected');
    expect(await pending(first.id)).toHaveLength(0);
    expect(await inbox('owner', first.id)).toHaveLength(0);
    expect(await requestTasks(first.id)).toEqual({});

    const second = await submit((await item(plan)).id);
    await decide('ann', second.id);
    await decide('ben', second.id);
    expect((await decide('owner', second.id, 'reject')).status).toBe('rejected');
    expect(await requestTasks(second.id)).toEqual({});
  });

  it('skips a conditional step whose condition is false and records the skip', async () => {
    const id = (await item({
      price: 500,
      approvalSteps: [
        { ...userStep('owner'), name: 'Finance', condition: { source: 'cost', operator: 'greater_than', value: 1000 } },
        { ...groupStep('board', 'any'), condition: { source: 'field', field: 'env', operator: 'equals', value: 'prod' } },
      ],
    })).id;
    const dev = await submit(id, { env: 'dev' });
    expect(dev.status).toBe('approved');
    expect(await approvals(dev.id)).toHaveLength(0);
    expect(await stepStates(dev.id)).toEqual(['skipped', 'skipped']);
    const history = await requests.getStatusHistory(tenant, dev.id) as { reason: string | null }[];
    expect(history.filter((h) => h.reason?.startsWith('Skipped approval step'))).toHaveLength(2);

    const prod = await submit(id, { env: 'prod' });
    expect(await stepStates(prod.id)).toEqual(['skipped', 'current']);
    await expect(requests.update(tenant, prod.id, { formData: { env: 'dev' } }, user.requester))
      .rejects.toThrow('decide the approval steps');
  });

  it('cannot save an item without an approver, and routes an unresolved one to the fallback group', async () => {
    await expect(item({ approvalRequired: true })).rejects.toThrow('needs an approver');
    await expect(item({ approvalRequired: true, approvalSteps: [] })).rejects.toThrow('needs an approver');
    const legacy = await item({ approvalRequired: true, approvalGroupId: group.board });
    await expect(catalog.update(tenant, legacy.id, { approvalGroupId: null }, user.admin)).rejects.toThrow('needs an approver');
    await expect(catalog.update(tenant, legacy.id, { approvalSteps: [], approvalRequired: true }, user.admin))
      .rejects.toThrow('needs an approver');
    await catalog.update(tenant, legacy.id, { approvalGroupId: group.fallback }, user.admin);
    expect((await pending((await submit(legacy.id)).id))[0].approver_group_name).toBe('fallback');

    const managed = await item({ approvalSteps: [managerStep] });
    await expect(submit(managed.id, {}, 'orphan')).rejects.toThrow('fallback approval group');
    await tenants.updateSettings(tenant, { settings: { approvals: { fallbackGroupId: group.fallback } } });
    const routed = await submit(managed.id, {}, 'orphan');
    expect((await pending(routed.id))[0].approver_group_name).toBe('fallback');
    expect((await decide('fay', routed.id)).status).toBe('approved');

    // The item's own fallback group wins over the tenant's.
    await catalog.update(tenant, managed.id, { fallbackGroupId: group.override }, user.admin);
    expect((await pending((await submit(managed.id, {}, 'orphan')).id))[0].approver_group_name).toBe('override');

    // A later step is resolved at submission too.
    const later = await submit((await item({ approvalSteps: [userStep('owner'), managerStep] })).id, {}, 'orphan');
    await decide('owner', later.id);
    expect((await pending(later.id))[0].approver_group_name).toBe('fallback');
  });

  it('keeps every step when a client clears the unused approval group, and requires a deciding answer', async () => {
    const saved = await item({ approvalSteps: [groupStep('board', 'any'), userStep('owner')] });
    await catalog.update(tenant, saved.id, { approvalGroupId: null }, user.admin);
    expect(await sql(`SELECT 1 FROM {s}.catalog_item_approval_steps WHERE item_id=$1`, [saved.id])).toHaveLength(2);
    await expect(catalog.update(tenant, saved.id, { approvalGroupId: group.board }, user.admin))
      .rejects.toThrow('own approval steps');

    const conditional = await catalog.create(tenant, {
      name: 'Required answer',
      formSchema: { fields: [{ name: 'env', label: 'Environment', type: 'text', required: true }] },
      approvalSteps: [{ ...userStep('owner'), condition: { source: 'field', field: 'env', operator: 'equals', value: 'prod' } }],
    }, user.admin);
    await expect(submit(conditional.id, {})).rejects.toThrow('Environment is required');
  });

  it('returns 403 to anyone but the step approver or delegate', async () => {
    const request = await submit((await item({ approvalSteps: [groupStep('board', 'all'), userStep('owner')] })).id);
    const rows = await pending(request.id);
    const annRow = rows.find((r) => r.approver_id === user.ann)!;
    for (const who of ['outsider', 'owner', 'ben', 'admin']) {
      await expect(requests.approve(tenant, request.id, annRow.id, '', user[who]))
        .rejects.toMatchObject({ statusCode: 403 });
    }
    await decide('ann', request.id, 'reject');
    await expect(requests.approve(tenant, request.id, annRow.id, '', user.outsider))
      .rejects.toMatchObject({ statusCode: 403 });
  });

  it('delegates end to end and shows both people in the history', async () => {
    const request = await submit((await item({ approvalSteps: [userStep('owner')] })).id);
    const [mine] = await inbox('owner', request.id);
    await requests.delegateApproval(tenant, request.id, mine.id, user.ann, 'On leave', user.owner);
    await expect(requests.approve(tenant, request.id, (await inbox('ann', request.id))[0].id, '', user.owner))
      .rejects.toMatchObject({ statusCode: 403 });
    expect((await decide('ann', request.id)).status).toBe('approved');
    const rows = await approvals(request.id);
    expect(rows.find((r) => r.status === 'delegated')).toMatchObject({ approver_name: 'owner', delegated_to_name: 'ann' });
    expect(rows.find((r) => r.status === 'approved')).toMatchObject({ approver_name: 'ann' });
    const history = await requests.getStatusHistory(tenant, request.id) as Record<string, string>[];
    expect(history.find((h) => h.reason === 'Approval delegated to ann'))
      .toMatchObject({ changed_by_name: 'owner', notes: 'On leave' });
  });

  it('counts one decision when delegating to someone already on an "all" step', async () => {
    const request = await submit((await item({ approvalSteps: [groupStep('board', 'all')] })).id);
    const [mine] = await inbox('ann', request.id);
    await requests.delegateApproval(tenant, request.id, mine.id, user.ben, '', user.ann);
    expect(await inbox('ben', request.id)).toHaveLength(1);
    expect((await decide('ben', request.id)).status).toBe('approved');
  });

  it('opens independent tasks together, and a dependent task when its predecessors finish', async () => {
    const request = await submit((await item({ approvalSteps: [userStep('owner')], tasks: taskPlan() })).id);
    expect(await requestTasks(request.id)).toEqual({});
    await decide('owner', request.id);
    let rows = await requestTasks(request.id);
    expect([rows.laptop.status, rows.account.status, rows.welcome.status, rows.handover.status])
      .toEqual(['open', 'open', 'open', 'waiting']);
    expect(rows.laptop.due_date!.getTime() - Date.now()).toBeGreaterThan(47 * 3600_000);
    expect(await tasks.listMine(tenant, user.worker)).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: rows.laptop.id })]));
    await expect(work('helper', request.id, 'laptop')).rejects.toMatchObject({ statusCode: 403 });
    await expect(work('worker', request.id, 'handover')).rejects.toThrow('waiting');
    await work('worker', request.id, 'laptop');
    expect((await requestTasks(request.id)).handover.status).toBe('waiting');
    await work('helper', request.id, 'account');
    rows = await requestTasks(request.id);
    expect(rows.handover.status).toBe('open');
    await expect(requests.complete(tenant, request.id, user.admin)).rejects.toThrow('required tasks');
    expect((await requests.findById(tenant, request.id))!.status).toBe('in_progress');
    await work('worker', request.id, 'handover');
    expect((await requests.findById(tenant, request.id))!.status).toBe('completed');
    expect((await requestTasks(request.id)).welcome.status).toBe('cancelled');
  });

  it('shows an admin the task of a deleted group, so the request can still finish', async () => {
    const gone = (await sql(`INSERT INTO {s}.groups(name) VALUES('Gone') RETURNING id`))[0].id;
    const request = await submit((await item({ tasks: [{ key: 'a', name: 'Orphan', groupId: gone }] })).id);
    await sql(`DELETE FROM {s}.groups WHERE id=$1`, [gone]);
    const id = (await requestTasks(request.id)).a.id;
    const shown = expect.arrayContaining([expect.objectContaining({ id })]);
    expect(await tasks.listMine(tenant, user.admin, true)).toEqual(shown);
    expect(await tasks.listMine(tenant, user.worker)).not.toEqual(shown);
    await tasks.act(tenant, id, { userId: user.admin, isAdmin: true }, { action: 'complete' });
    expect((await requests.findById(tenant, request.id))!.status).toBe('completed');
  });

  it('cancels open tasks with the request', async () => {
    const request = await submit((await item({ tasks: taskPlan() })).id);
    expect(request.status).toBe('submitted');
    await work('worker', request.id, 'laptop');
    await requests.cancel(tenant, request.id, 'No longer needed', user.admin);
    const rows = await requestTasks(request.id);
    expect([rows.laptop.status, rows.account.status, rows.handover.status]).toEqual(['completed', 'cancelled', 'cancelled']);
    await expect(work('helper', request.id, 'account')).rejects.toThrow('cancelled');
  });

  it('completes once when the last two tasks finish together', async () => {
    const request = await submit((await item({ tasks: taskPlan().slice(0, 2) })).id);
    await Promise.all([work('worker', request.id, 'laptop'), work('helper', request.id, 'account')]);
    expect((await requests.findById(tenant, request.id))!.status).toBe('completed');
  });

  it('keeps a request in flight on the plan it was submitted with', async () => {
    const saved = await item({ approvalSteps: [userStep('owner')], tasks: taskPlan().slice(0, 1) });
    const request = await submit(saved.id);
    await catalog.update(tenant, saved.id, { approvalSteps: [userStep('outsider')], tasks: taskPlan().slice(1, 2) }, user.admin);
    expect((await decide('owner', request.id)).status).toBe('approved');
    expect(Object.keys(await requestTasks(request.id))).toEqual(['laptop']);
    expect((await pending((await submit(saved.id)).id))[0].approver_id).toBe(user.outsider);
  });

  it('rejects task dependencies that form a cycle', async () => {
    await expect(item({ tasks: [
      { key: 'a', name: 'A', groupId: group.it, dependsOn: ['b'] },
      { key: 'b', name: 'B', groupId: group.it, dependsOn: ['a'] },
    ] })).rejects.toThrow('cycle');
  });

  it('keeps one-group items and open requests without a plan working', async () => {
    // As rows written before this release: only approval_group_id, no steps, no plan.
    const legacyItem = (await sql(`INSERT INTO {s}.catalog_items(name,approval_required,approval_group_id)
      VALUES('Old',true,$1) RETURNING id`, [group.board]))[0].id;
    const request = await submit(legacyItem);
    await sql(`UPDATE {s}.service_requests SET plan=NULL WHERE id=$1`, [request.id]);
    expect(await stepStates(request.id)).toEqual(['current']);
    expect((await decide('ann', request.id)).status).toBe('approved');
    expect(await stepStates(request.id)).toEqual(['completed']);
  });

  it('records a manager set by an administrator or mapped from single sign-on', async () => {
    const { userService } = await import('../../src/services/users.js');
    await expect(userService.update(tenant, user.orphan, { managerId: user.orphan }, user.admin))
      .rejects.toThrow('own manager');
    expect(await userService.update(tenant, user.orphan, { managerId: user.owner }, user.admin))
      .toMatchObject({ manager_id: user.owner });
    const provider = (await sql(`INSERT INTO {s}.sso_providers(name,provider_type,provider_name,enabled,configuration)
      VALUES('IdP','oidc','generic',true,'{}') RETURNING id`))[0].id;
    const { issueSSOSession } = await import('../../src/services/sso/session.js');
    await issueSSOSession(tenant, provider, { subject: 's1', issuer: 'https://idp.test', email: 'orphan@plan.test',
      name: 'orphan', managerEmail: 'Manager@plan.test' }, () => 'token');
    expect((await sql(`SELECT manager_id FROM {s}.users WHERE id=$1`, [user.orphan]))[0].manager_id).toBe(user.manager);
  });
});
