/**
 * Access recertification, segregation of duties, data security, privileged access
 * and maker-checker, through the real routes, services, database and daily jobs.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { servicesAvailable, startStack, type Stack } from '../../helpers/stack.js';
import { createFactories, type Actor } from '../../helpers/factories.js';

vi.unmock('../../../src/config/redis.js');

const NOWHERE = '00000000-0000-4000-8000-000000000000';

describe.skipIf(!servicesAvailable)('governance (PostgreSQL + Redis)', () => {
  let stack: Stack;
  let make: ReturnType<typeof createFactories>;
  let admin: Actor, second: Actor, agent: Actor, requester: Actor;
  let team: string;
  const schema = 'tenant_acme';

  beforeAll(async () => {
    stack = await startStack('governance');
    make = createFactories(stack);
    ({ admin } = await make.tenant('acme'));
    second = await make.user(admin, 'admin', 'second-admin');
    agent = await make.user(admin, 'agent');
    requester = await make.user(admin, 'requester');
    team = await make.group(admin, [agent, requester]);
  }, 180_000);

  afterAll(async () => {
    await stack?.close();
  }, 60_000);

  describe('access recertification', () => {
    const create = (fields: Record<string, unknown> = {}) =>
      make.ok(admin, 'POST', '/recertification/campaigns', {
        name: 'Quarterly review',
        scopeType: 'all_users',
        ownerId: admin.id,
        ownerEmail: admin.email,
        dueDate: new Date(Date.now() + 3 * 86_400_000).toISOString(),
        ...fields,
      }).then((body) => body.campaign);

    const itemsOf = async (id: string) =>
      (await make.ok(admin, 'GET', `/recertification/campaigns/${id}/items`)).items as Array<Record<string, any>>;

    /**
     * Launching is broken (below), so the review steps are reached by writing the
     * rows a launch would have written.
     */
    async function activeCampaign(reviewer: Actor, fields: Record<string, unknown> = {}) {
      const campaign = await create(fields);
      for (const user of [agent, requester]) {
        await stack.sql(
          `INSERT INTO ${schema}.recertification_items
             (campaign_id, user_id, user_email, resource_type, resource_id, resource_name, reviewer_id)
           VALUES ($1, $2, $3, 'group', $4, 'On call', $5)`,
          [campaign.id, user.id, user.email, team, reviewer.id]
        );
      }
      await stack.sql(
        `UPDATE ${schema}.recertification_campaigns SET status = 'active', total_items = 2 WHERE id = $1`,
        [campaign.id]
      );
      await stack.flushCache();
      return campaign;
    }

    // KNOWN DEFECT: services/recertification.ts `_buildCampaignItems` selects
    // users.role and users.manager_id, which do not exist, so every launch answers 500.
    it.fails.each([
      ['all_users', undefined],
      ['role', 'agent'],
      ['group', 'TEAM'],
      ['resource', 'billing-database'],
    ])('launches a %s campaign', async (scopeType, value) => {
      const campaign = await create({ scopeType, scopeValue: value === 'TEAM' ? team : value });
      const response = await make.api(admin, 'POST', `/recertification/campaigns/${campaign.id}/launch`);
      expect(response.statusCode).toBe(200);
    });

    it('records each decision against the campaign, and audits a revocation', async () => {
      const draft = await create({ description: 'SOX' });
      expect(draft).toMatchObject({ status: 'draft', total_items: 0, description: 'SOX' });

      const campaign = await activeCampaign(admin);
      const items = await itemsOf(campaign.id);
      const target = items.find((item) => item.user_id === agent.id)!;
      await make.ok(admin, 'POST', `/recertification/items/${target.id}/decide`, {
        decision: 'revoked',
        comment: 'left the team',
      });
      const kept = items.find((item) => item.user_id === requester.id)!;
      await make.ok(admin, 'POST', `/recertification/items/${kept.id}/decide`, { decision: 'approved' });

      const audit = await stack.sql<{ metadata: Record<string, unknown> }>(
        `SELECT metadata FROM ${schema}.audit_logs WHERE action = 'permission_revoked' AND entity_id = $1`,
        [team]
      );
      expect(audit.map((row) => row.metadata)).toEqual([
        expect.objectContaining({ target_user_id: agent.id, comment: 'left the team' }),
      ]);
      expect((await make.ok(admin, 'GET', `/recertification/campaigns/${campaign.id}`)).campaign.reviewed_items).toBe(2);

      const again = await make.api(admin, 'POST', `/recertification/items/${target.id}/decide`, { decision: 'approved' });
      expect(again.statusCode).toBe(400);

      const mine = await make.ok(admin, 'GET', `/recertification/my-items?campaignId=${campaign.id}`);
      expect(mine.items.map((item: { id: string }) => item.id).sort()).toEqual([target.id, kept.id].sort());
      expect((await make.ok(admin, 'GET', '/recertification/my-items')).items.length).toBeGreaterThanOrEqual(2);
    });

    it('only launches drafts and only completes active campaigns', async () => {
      const draft = await create();
      const early = await make.api(admin, 'POST', `/recertification/campaigns/${draft.id}/complete`);
      expect(early.statusCode).toBe(400);
      const campaign = await activeCampaign(admin);
      expect((await make.api(admin, 'POST', `/recertification/campaigns/${campaign.id}/launch`)).statusCode).toBe(400);
      const done = await make.ok(admin, 'POST', `/recertification/campaigns/${campaign.id}/complete`);
      expect(done.campaign.status).toBe('completed');

      const completed = await make.ok(admin, 'GET', '/recertification/campaigns?status=completed');
      expect(completed.campaigns.map((c: { id: string }) => c.id)).toEqual([campaign.id]);
      const all = await make.ok(admin, 'GET', '/recertification/campaigns');
      expect(all.campaigns.length).toBeGreaterThan(1);
    });

    it('summarises decisions, with and without a date window', async () => {
      const everything = (await make.ok(admin, 'GET', '/recertification/summary')).summary;
      expect(everything.total).toBeGreaterThan(0);
      expect(everything.revoked).toBeGreaterThanOrEqual(1);
      const future = (
        await make.ok(admin, 'GET', '/recertification/summary?from=2099-01-01T00:00:00Z&to=2099-02-01T00:00:00Z')
      ).summary;
      expect(future).toEqual({ total: 0, reviewed: 0, revoked: 0, approved: 0 });
    });

    it('answers 404 for unknown campaigns and items, and 400 for an unknown decision', async () => {
      expect((await make.api(admin, 'GET', `/recertification/campaigns/${NOWHERE}`)).statusCode).toBe(404);
      const item = await make.api(admin, 'POST', `/recertification/items/${NOWHERE}/decide`, { decision: 'approved' });
      expect(item.statusCode).toBe(404);
      const bad = await make.api(admin, 'POST', `/recertification/items/${NOWHERE}/decide`, { decision: 'maybe' });
      expect(bad.statusCode).toBe(400);
      expect((await make.api(requester, 'GET', '/recertification/campaigns')).statusCode).toBe(403);
    });

    it('the daily job reminds reviewers once, then escalates what is overdue', async () => {
      const { runRecertificationReminders, startRecertificationReminderJob, stopRecertificationReminderJob } =
        await import('../../../src/jobs/recertification-reminders.js');
      const campaign = await activeCampaign(second);
      const reminders = () =>
        stack.sql<{ reminder_type: string; sent_to: string }>(
          `SELECT reminder_type, sent_to FROM ${schema}.recertification_reminders WHERE campaign_id = $1
           ORDER BY sent_at`,
          [campaign.id]
        );

      await runRecertificationReminders();
      await runRecertificationReminders();
      expect(await reminders()).toEqual([{ reminder_type: 'due_soon', sent_to: second.id }]);

      await stack.sql(
        `UPDATE ${schema}.recertification_campaigns SET due_date = NOW() - INTERVAL '1 day' WHERE id = $1`,
        [campaign.id]
      );
      await runRecertificationReminders();
      expect((await reminders()).at(-1)).toEqual({ reminder_type: 'overdue_escalation', sent_to: admin.id });
      const open = await stack.sql(
        `SELECT 1 FROM ${schema}.recertification_items WHERE campaign_id = $1 AND status <> 'escalated'`,
        [campaign.id]
      );
      expect(open).toEqual([]);

      vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearInterval'] });
      try {
        startRecertificationReminderJob();
        startRecertificationReminderJob();
        expect(vi.getTimerCount()).toBe(2);
        stopRecertificationReminderJob();
        expect(vi.getTimerCount()).toBe(1);
        stopRecertificationReminderJob();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('segregation of duties', () => {
    const rule = {
      name: 'Requester cannot approve',
      conflicting_role_a: 'change_requester',
      conflicting_role_b: 'change_approver',
      entity_type: 'change',
    };

    it('creates, lists, edits and deletes a policy', async () => {
      const { policy } = await make.ok(admin, 'POST', '/sod/policies', rule);
      expect(policy).toMatchObject({ ...rule, description: null, is_active: true });

      const listed = await make.ok(admin, 'GET', '/sod/policies');
      expect(listed.policies.map((p: { id: string }) => p.id)).toContain(policy.id);

      const edited = await make.ok(admin, 'PUT', `/sod/policies/${policy.id}`, {
        description: 'four eyes',
        is_active: false,
      });
      expect(edited.policy).toMatchObject({ description: 'four eyes', is_active: false, name: rule.name });

      expect((await make.api(admin, 'PUT', `/sod/policies/${policy.id}`, {})).statusCode).toBe(400);
      expect((await make.api(admin, 'DELETE', `/sod/policies/${policy.id}`)).statusCode).toBeLessThan(300);
      expect((await make.api(admin, 'DELETE', `/sod/policies/${policy.id}`)).statusCode).toBe(404);
      expect((await make.api(admin, 'PUT', `/sod/policies/${NOWHERE}`, { name: 'x' })).statusCode).toBe(404);
    });

    it('denies the conflicting action, allows an unrelated one, and records both', async () => {
      const { policy } = await make.ok(admin, 'POST', '/sod/policies', { ...rule, name: 'Live rule' });
      const evaluate = (entityId: string, actorRoles: string[]) =>
        make.api(admin, 'POST', '/sod/evaluate', {
          actorId: agent.id,
          actorRoles,
          attemptedRole: 'change_approver',
          entityType: 'change',
          entityId,
          action: 'approve',
        });

      const denied = await evaluate('CHG-1', ['change_requester']);
      const allowed = await evaluate('CHG-2', ['observer']);
      expect(denied.json()).toEqual({ allowed: false, deniedByPolicy: 'Live rule', policyId: policy.id });
      expect(allowed.json()).toEqual({ allowed: true });

      const rows = await stack.sql<{ entity_id: string; decision: string; policy_id: string | null }>(
        `SELECT entity_id, decision, policy_id FROM ${schema}.sod_evaluations ORDER BY entity_id`
      );
      expect(rows.map((row) => row.entity_id)).toEqual(['CHG-1', 'CHG-2']);
      expect(rows.map((row) => row.decision)).toEqual(['deny', 'allow']);
      expect(rows[0].policy_id).toBe(policy.id);
    });

    it('is closed to requesters', async () => {
      expect((await make.api(requester, 'POST', '/sod/policies', rule)).statusCode).toBe(403);
    });
  });

  describe('data security', () => {
    it('updates only the settings that were sent', async () => {
      const before = await make.ok(admin, 'GET', '/data-security/settings');
      const updated = await make.ok(admin, 'PUT', '/data-security/settings', {
        data_residency_region: 'eu-west-1',
        encryption_key_id: 'kms-7',
        pii_masking_enabled: true,
        pci_tokenization_enabled: true,
      });
      expect(updated).toMatchObject({
        data_residency_region: 'eu-west-1',
        encryption_key_id: 'kms-7',
        pii_masking_enabled: true,
        pci_tokenization_enabled: true,
      });
      const partial = await make.ok(admin, 'PUT', '/data-security/settings', { pii_masking_enabled: false });
      expect(partial).toMatchObject({ data_residency_region: 'eu-west-1', pii_masking_enabled: false });
      expect(before.data_residency_region).not.toBe('eu-west-1');
      expect((await make.ok(admin, 'GET', '/data-security/settings')).pii_masking_enabled).toBe(false);
    });

    it('upserts a classification and records every unmask with who and why', async () => {
      const field = { table_name: 'users', field_name: 'national_id', classification: 'PII' };
      const first = await make.api(admin, 'POST', '/data-security/classifications', {
        ...field,
        masking_strategy: 'full',
      });
      expect(first.statusCode).toBe(201);
      expect(first.json()).toMatchObject({ unmask_permission: 'admin:write' });
      await make.ok(admin, 'POST', '/data-security/classifications', {
        ...field,
        masking_strategy: 'hash',
        unmask_permission: 'audit:read',
      });
      const { classifications } = await make.ok(admin, 'GET', '/data-security/classifications');
      expect(classifications.filter((c: { field_name: string }) => c.field_name === 'national_id')).toEqual([
        expect.objectContaining({ masking_strategy: 'hash', unmask_permission: 'audit:read' }),
      ]);

      const unmasked = await make.ok(admin, 'POST', '/data-security/unmask', {
        table_name: 'users',
        field_name: 'national_id',
        entity_id: agent.id,
        raw_value: 'AB-1234',
        reason: 'court order',
      });
      expect(unmasked.value).toBe('AB-1234');
      const events = await stack.sql(`SELECT actor_id, reason, field_name FROM ${schema}.unmask_events`);
      expect(events).toEqual([{ actor_id: admin.id, reason: 'court order', field_name: 'national_id' }]);
    });

    it('refuses to unmask a field nobody classified as sensitive', async () => {
      const response = await make.api(admin, 'POST', '/data-security/unmask', {
        table_name: 'issues',
        field_name: 'zzz_plain',
        entity_id: '1',
        raw_value: 'x',
      });
      expect(response.statusCode).toBe(404);
      expect((await make.api(agent, 'PUT', '/data-security/settings', {})).statusCode).toBe(403);
    });
  });

  describe('privileged access', () => {
    const ask = (actor: Actor, fields: Record<string, unknown> = {}) =>
      make.api(actor, 'POST', '/pam/grants', {
        privilegeType: 'db_admin',
        resource: 'orders',
        reason: 'Fix a corrupted row',
        durationHours: 2,
        ...fields,
      });

    const pending = async () => {
      const response = await ask(agent);
      expect(response.statusCode, response.body).toBe(201);
      return response.json();
    };

    it('needs a second person to activate, then logs activity until revoked', async () => {
      const grant = await pending();
      expect(grant).toMatchObject({ status: 'pending', requester_id: agent.id });

      const activity = { activityType: 'query', activityDetail: 'SELECT 1', ipAddress: '10.0.0.1' };
      const early = await make.api(agent, 'POST', `/pam/grants/${grant.id}/activity`, activity);
      expect(early.statusCode).toBe(400);

      const approved = await make.ok(admin, 'POST', `/pam/grants/${grant.id}/approve`, {});
      expect(approved).toMatchObject({ status: 'active', approver_id: admin.id, approver_email: admin.email });
      expect(new Date(approved.expires_at).getTime() - new Date(approved.granted_at).getTime()).toBe(2 * 3_600_000);
      expect((await make.api(admin, 'POST', `/pam/grants/${grant.id}/approve`, {})).statusCode).toBe(400);

      expect((await make.api(agent, 'POST', `/pam/grants/${grant.id}/activity`, activity)).statusCode).toBe(201);
      const logged = await make.ok(admin, 'GET', `/pam/grants/${grant.id}/activity`);
      expect(logged).toEqual([expect.objectContaining({ activity_type: 'query', user_id: agent.id })]);

      await make.ok(admin, 'POST', `/pam/grants/${grant.id}/revoke`, {});
      expect((await make.ok(admin, 'GET', `/pam/grants/${grant.id}`)).status).toBe('revoked');
      expect((await make.api(admin, 'POST', `/pam/grants/${grant.id}/revoke`, {})).statusCode).toBe(400);
    });

    it('refuses self-approval', async () => {
      const own = (await ask(admin)).json();
      const response = await make.api(admin, 'POST', `/pam/grants/${own.id}/approve`, {});
      expect(response.statusCode).toBe(400);
      expect(response.body).toContain('requester');
    });

    it('shows other people only to administrators, with filters', async () => {
      const grant = await pending();
      expect((await make.api(requester, 'GET', `/pam/grants/${grant.id}`)).statusCode).toBe(403);
      expect(await make.ok(requester, 'GET', `/pam/grants?requesterId=${agent.id}`)).toEqual([]);
      const filtered = await make.ok(
        admin,
        'GET',
        `/pam/grants?status=pending&privilegeType=db_admin&requesterId=${agent.id}`
      );
      expect(filtered.map((g: { id: string }) => g.id)).toContain(grant.id);
    });

    it('answers 404 for a grant that does not exist', async () => {
      for (const [method, url, payload] of [
        ['GET', `/pam/grants/${NOWHERE}`, undefined],
        ['POST', `/pam/grants/${NOWHERE}/approve`, {}],
        ['POST', `/pam/grants/${NOWHERE}/revoke`, {}],
        ['POST', `/pam/grants/${NOWHERE}/activity`, { activityType: 'query' }],
      ] as const) {
        expect((await make.api(admin, method, url, payload)).statusCode, url).toBe(404);
      }
    });

    it('stores per-privilege limits and totals the period', async () => {
      await make.ok(admin, 'PUT', '/pam/config/root_shell', {
        description: 'Break glass',
        maxDurationHours: 1,
        requiresApprover: true,
        autoApprove: false,
      });
      const config = await make.ok(admin, 'GET', '/pam/config');
      expect(config).toEqual(
        expect.arrayContaining([expect.objectContaining({ privilege_type: 'root_shell', max_duration_hours: 1 })])
      );
      const tooLong = await ask(agent, { privilegeType: 'root_shell', durationHours: 8 });
      expect(tooLong.statusCode).toBe(400);

      const summary = await make.ok(
        admin,
        'GET',
        '/pam/summary?from=2000-01-01T00:00:00.000Z&to=2099-01-01T00:00:00.000Z'
      );
      expect(summary).toMatchObject({ total: 3, approved: 1, revoked: 1, expired: 0 });
    });

    it('the expiry job ends grants whose time has passed', async () => {
      const { expirePamGrants } = await import('../../../src/jobs/pam-expiry.js');
      const grant = await pending();
      await make.ok(admin, 'POST', `/pam/grants/${grant.id}/approve`, {});
      await stack.sql(
        `UPDATE ${schema}.privileged_grants SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1`,
        [grant.id]
      );
      await expirePamGrants();
      const [row] = await stack.sql(`SELECT status FROM ${schema}.privileged_grants WHERE id = $1`, [grant.id]);
      expect(row).toEqual({ status: 'expired' });
    });
  });

  describe('maker-checker', () => {
    const submit = () =>
      make.ok(agent, 'POST', '/maker-checker/operations', {
        operationType: 'user.delete',
        entityType: 'user',
        entityId: requester.id,
        payload: { userId: requester.id },
        justification: 'offboarding',
      }).then((body) => body.operation ?? body);

    it('needs a different person to approve, once', async () => {
      const operation = await submit();
      expect(operation).toMatchObject({ status: 'pending', maker_id: agent.id });

      const approved = await make.ok(admin, 'POST', `/maker-checker/operations/${operation.id}/approve`, { comment: 'ok' });
      expect(approved.operation ?? approved).toMatchObject({ status: 'approved', checker_id: admin.id });
      for (const decision of ['approve', 'reject']) {
        const again = await make.api(second, 'POST', `/maker-checker/operations/${operation.id}/${decision}`, {});
        expect(again.statusCode).toBe(400);
      }
    });

    it('rejects with the checker comment, and shows operations only to their maker or an admin', async () => {
      const refused = await submit();
      const rejected = await make.ok(admin, 'POST', `/maker-checker/operations/${refused.id}/reject`, { comment: 'not yet' });
      expect(rejected.operation ?? rejected).toMatchObject({ status: 'rejected', checker_comment: 'not yet' });

      const own = await make.ok(agent, 'GET', '/maker-checker/operations');
      expect(JSON.stringify(own)).toContain(refused.id);
      const others = await make.ok(requester, 'GET', `/maker-checker/operations?all=true`);
      expect(JSON.stringify(others)).not.toContain(refused.id);
    });

    it('will not approve an expired operation', async () => {
      const operation = await submit();
      await stack.sql(
        `UPDATE ${schema}.pending_operations SET expires_at = NOW() - INTERVAL '1 hour' WHERE id = $1`,
        [operation.id]
      );
      const response = await make.api(admin, 'POST', `/maker-checker/operations/${operation.id}/approve`, {});
      expect(response.statusCode).toBe(400);
      expect(response.body).toContain('expired');

      const { makerCheckerService } = await import('../../../src/services/maker-checker.js');
      expect(await makerCheckerService.expireStale('acme')).toBe(1);
    });

    it('filters the list and keeps per-operation configuration', async () => {
      const list = await make.ok(admin, 'GET', '/maker-checker/operations?status=rejected&operationType=user.delete&all=true');
      const rows = list.operations ?? list;
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row: { status: string }) => row.status === 'rejected')).toBe(true);

      await make.ok(admin, 'PUT', '/maker-checker/config/role.grant', {});
      const saved = await make.ok(admin, 'PUT', '/maker-checker/config/role.grant', {
        description: 'Role changes',
        expiryHours: 4,
        isActive: false,
      });
      expect(saved.config).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ operation_type: 'role.grant', expiry_hours: 4, is_active: false }),
        ])
      );
      expect((await make.api(admin, 'GET', `/maker-checker/operations/${NOWHERE}`)).statusCode).toBe(404);
    });
  });
});
