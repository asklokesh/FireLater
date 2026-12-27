/**
 * Vendor risk, compliance reports, regulatory clocks and audit alerts, through the
 * real routes, services, database and scheduled jobs.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { servicesAvailable, startStack, type Stack } from '../../helpers/stack.js';
import { createFactories, type Actor } from '../../helpers/factories.js';

vi.unmock('../../../src/config/redis.js');

const NOWHERE = '00000000-0000-4000-8000-000000000000';
const DAY = 86_400_000;
const isoDay = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);

/** Run a daily job's start and stop against fake timers, so no real timer outlives the test. */
function timersOf(start: () => void, stop: () => void) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] });
  try {
    start();
    start();
    const running = vi.getTimerCount();
    stop();
    stop();
    return { running, stopped: vi.getTimerCount() };
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
}

describe.skipIf(!servicesAvailable)('risk and compliance (PostgreSQL + Redis)', () => {
  let stack: Stack;
  let make: ReturnType<typeof createFactories>;
  let admin: Actor, agent: Actor;
  let appId: string;
  const schema = 'tenant_acme';

  beforeAll(async () => {
    stack = await startStack('risk');
    make = createFactories(stack);
    ({ admin } = await make.tenant('acme'));
    agent = await make.user(admin, 'agent');
    appId = (await make.ok(admin, 'POST', '/applications', { name: 'Ledger', tier: 'P1' })).id;
  }, 180_000);

  afterAll(async () => {
    await stack?.close();
  }, 60_000);

  describe('vendor risk', () => {
    const vendor = async (fields: Record<string, unknown> = {}) =>
      (await make.ok(admin, 'POST', '/vendor-risk/vendors', { name: 'Initech', ...fields })).vendor;

    it('creates, filters, updates and deletes vendors', async () => {
      const created = await vendor({
        riskTier: 'critical',
        criticality: 'mission_critical',
        description: 'Payments',
        website: 'https://initech.example.test',
        contractReviewDate: isoDay(10),
        assessmentReviewDate: isoDay(20),
        primaryContactName: 'Bill',
        primaryContactEmail: 'bill@initech.example.test',
        notes: 'n',
      });
      expect(created).toMatchObject({ name: 'Initech', risk_tier: 'critical', created_by: admin.email });

      const critical = await make.ok(admin, 'GET', '/vendor-risk/vendors?riskTier=critical&isActive=true');
      expect(critical.vendors.map((v: { id: string }) => v.id)).toEqual([created.id]);
      expect((await make.ok(admin, 'GET', '/vendor-risk/vendors?riskTier=low')).vendors).toEqual([]);

      const updated = await make.ok(admin, 'PUT', `/vendor-risk/vendors/${created.id}`, {
        riskTier: 'high',
        name: 'Initrode',
        description: 'Payroll',
        website: 'https://initrode.example.test',
        criticality: 'important',
        contractReviewDate: isoDay(40),
        assessmentReviewDate: isoDay(50),
        primaryContactName: 'Peter',
        primaryContactEmail: 'peter@initrode.example.test',
        isActive: true,
        notes: 'renamed',
      });
      expect(updated.vendor).toMatchObject({ name: 'Initrode', risk_tier: 'high', notes: 'renamed' });
      expect((await make.ok(admin, 'GET', `/vendor-risk/vendors/${created.id}`)).vendor.name).toBe('Initrode');

      expect((await make.api(admin, 'DELETE', `/vendor-risk/vendors/${created.id}`)).statusCode).toBe(204);
      expect((await make.api(admin, 'GET', `/vendor-risk/vendors/${created.id}`)).statusCode).toBe(404);
      expect((await make.api(agent, 'GET', '/vendor-risk/vendors')).statusCode).toBe(403);
    });

    it('links applications once and reports which vendors a change would touch', async () => {
      const supplier = await vendor({ name: 'Globex', riskTier: 'high' });
      const link = { applicationId: appId, dependencyType: 'hosting', notes: 'primary DC' };
      expect((await make.api(admin, 'POST', `/vendor-risk/vendors/${supplier.id}/applications`, link)).statusCode).toBe(201);

      const linked = await make.ok(admin, 'GET', `/vendor-risk/vendors/${supplier.id}/applications`);
      expect(JSON.stringify(linked.applications)).toContain('hosting');
      const impact = await make.ok(admin, 'GET', `/vendor-risk/applications/${appId}/vendors`);
      expect(JSON.stringify(impact.changeImpact)).toContain('Globex');

      expect((await make.api(admin, 'DELETE', `/vendor-risk/vendors/${supplier.id}/applications/${appId}`)).statusCode).toBe(204);
      expect((await make.ok(admin, 'GET', `/vendor-risk/vendors/${supplier.id}/applications`)).applications).toEqual([]);
      expect((await make.api(admin, 'DELETE', `/vendor-risk/vendors/${supplier.id}/applications/${appId}`)).statusCode).toBe(404);
    });

    // KNOWN DEFECT: vendor_application_links has no unique constraint, so the
    // "already linked" refusal in services/vendor-risk.ts linkApplication never happens.
    it.fails('refuses to link the same application twice', async () => {
      const supplier = await vendor({ name: 'Hooli' });
      const link = () =>
        make.api(admin, 'POST', `/vendor-risk/vendors/${supplier.id}/applications`, { applicationId: appId });
      expect((await link()).statusCode).toBe(201);
      expect((await link()).statusCode).toBe(400);
    });

    it('tracks reviews, and the daily job marks the late ones overdue', async () => {
      const supplier = await vendor({ name: 'Umbrella', riskTier: 'medium' });
      const schedule = async (reviewType: string, dueDate: string) =>
        (await make.ok(admin, 'POST', `/vendor-risk/vendors/${supplier.id}/reviews`, {
          reviewType,
          dueDate,
          reviewerId: admin.id,
          reviewerEmail: admin.email,
        })).review;
      const late = await schedule('contract', isoDay(-5));
      const soon = await schedule('annual_review', isoDay(5));

      const done = await make.ok(admin, 'PUT', `/vendor-risk/vendors/reviews/${soon.id}`, {
        status: 'in_progress',
        findings: 'two gaps',
        riskScore: 7,
        completedDate: isoDay(0),
      });
      expect(done.review).toMatchObject({ status: 'in_progress', findings: 'two gaps', risk_score: 7 });
      expect((await make.api(admin, 'PUT', `/vendor-risk/vendors/reviews/${NOWHERE}`, { status: 'completed' })).statusCode).toBe(404);

      const jobs = await import('../../../src/jobs/vendor-review-reminders.js');
      await jobs.scheduleVendorReviewReminders();
      const reviews = (await make.ok(admin, 'GET', `/vendor-risk/vendors/${supplier.id}/reviews`)).reviews;
      expect(reviews).toHaveLength(2);
      const rows = await stack.sql<{ id: string; status: string }>(
        `SELECT id, status FROM ${schema}.vendor_reviews WHERE vendor_id = $1`,
        [supplier.id]
      );
      expect(Object.fromEntries(rows.map((r) => [r.id, r.status]))).toEqual({
        [late.id]: 'overdue',
        [soon.id]: 'in_progress',
      });
      expect(timersOf(jobs.startVendorReviewReminderJob, jobs.stopVendorReviewReminderJob)).toMatchObject({
        running: 2,
      });
    });

    it('summarises and exports the register', async () => {
      const summary = await make.api(admin, 'GET', '/vendor-risk/vendors/summary');
      expect(summary.statusCode, summary.body).toBe(200);
      expect(summary.body).toMatch(/byRiskTier/);
      const exported = await make.api(admin, 'GET', '/vendor-risk/vendors/export');
      expect(exported.statusCode, exported.body).toBe(200);
      expect(exported.body).toContain('Umbrella');
    });
  });

  describe('compliance reports', () => {
    const base = '/compliance-reports';
    const window = () => ({
      from: new Date(Date.now() - 30 * DAY).toISOString(),
      to: new Date(Date.now() + DAY).toISOString(),
    });
    const generate = async (reportType: string) =>
      (await make.ok(admin, 'POST', `${base}/generate`, { reportType, ...window() })).report;

    beforeAll(async () => {
      for (const [number, status, type] of [
        ['CHG-T1', 'completed', 'normal'],
        ['CHG-T2', 'failed', 'emergency'],
      ]) {
        await stack.sql(
          `INSERT INTO ${schema}.change_requests (change_number, title, type, status, requester_id, is_emergency, post_review_status, post_review_due_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, NOW() - INTERVAL '1 day')`,
          [number, `${number} title`, type, status, admin.id, type === 'emergency', type === 'emergency' ? 'pending' : null]
        );
      }
    });

    it('describes every report type', async () => {
      const { types } = await make.ok(admin, 'GET', `${base}/types`);
      expect(types.map((t: { type: string }) => t.type)).toContain('change_success_rate');
      expect(types).toHaveLength(8);
      // The previously published double-prefixed address still answers.
      expect((await make.ok(admin, 'GET', `${base}/compliance-reports/types`)).types).toHaveLength(8);
    });

    it('computes the change success rate', async () => {
      const rate = await generate('change_success_rate');
      expect(rate.summary).toMatchObject({ total: 2, successful: 1, failed: 1, successRate: 50 });
    });

    // KNOWN DEFECT: services/compliance-reports.ts selects change_requests.approved_at,
    // approved_by and implemented_at, which do not exist. The error is caught, so both
    // reports come back empty, telling an auditor there is nothing to see.
    it.fails.each([
      ['unauthorized_changes', 2],
      ['emergency_change_usage', 1],
    ])('lists the changes in %s', async (reportType, count) => {
      expect((await generate(reportType)).data).toHaveLength(count);
    });

    it.each(['sla_breach_evidence', 'access_recertification_status', 'sod_violation_attempts', 'audit_trail_soc2', 'audit_trail_iso27001'])(
      'generates %s',
      async (reportType) => {
        const report = await generate(reportType);
        expect(report.reportType).toBe(reportType);
        expect(report.summary).toBeTypeOf('object');
        expect(Array.isArray(report.data)).toBe(true);
      }
    );

    it('downloads a report as CSV and records each run', async () => {
      const response = await make.api(admin, 'POST', `${base}/generate`, {
        reportType: 'change_success_rate',
        format: 'csv',
        ...window(),
      });
      expect(response.headers['content-type']).toContain('text/csv');
      expect(response.headers['content-disposition']).toContain('compliance-change_success_rate-');
      expect(response.body).toContain('completed');
      const { runs } = await make.ok(admin, 'GET', `${base}/runs`);
      expect(runs.length).toBeGreaterThanOrEqual(5);
    });

    it('runs due schedules from the daily job and pushes their next run out', async () => {
      const made: Record<string, string> = {};
      for (const cadence of ['daily', 'weekly', 'monthly', 'quarterly']) {
        const response = await make.api(admin, 'POST', `${base}/schedules`, {
          reportType: 'change_success_rate',
          name: `${cadence} changes`,
          cadence,
          recipients: ['audit@acme.test'],
        });
        expect(response.statusCode, response.body).toBeLessThan(300);
        const body = response.json();
        made[cadence] = (body.schedule ?? body).id;
      }
      await stack.sql(`UPDATE ${schema}.compliance_report_schedules SET next_run_at = NOW() - INTERVAL '1 hour'`);

      const { scheduleComplianceReports } = await import('../../../src/jobs/compliance-report-scheduler.js');
      expect(await scheduleComplianceReports()).toBe(4);
      const runs = await stack.sql<{ status: string; schedule_id: string }>(
        `SELECT status, schedule_id FROM ${schema}.compliance_report_runs WHERE schedule_id IS NOT NULL`
      );
      expect(runs.map((r) => r.status)).toEqual(['completed', 'completed', 'completed', 'completed']);

      const updated = await make.ok(admin, 'PUT', `${base}/schedules/${made.daily}`, {
        cadence: 'weekly',
        recipients: [],
        isActive: false,
        description: 'paused',
      });
      expect(updated.schedule ?? updated).toMatchObject({ cadence: 'weekly', is_active: false, description: 'paused' });
      const listed = await make.ok(admin, 'GET', `${base}/schedules`);
      expect(listed.schedules).toHaveLength(4);
    });

    it('records a schedule whose report cannot be built as failed', async () => {
      await stack.sql(
        `INSERT INTO ${schema}.compliance_report_schedules (report_type, name, cadence, next_run_at)
         VALUES ('no_such_report', 'broken', 'daily', NOW() - INTERVAL '1 hour')`
      );
      const { scheduleComplianceReports } = await import('../../../src/jobs/compliance-report-scheduler.js');
      await scheduleComplianceReports();
      const [run] = await stack.sql<{ status: string; error_message: string }>(
        `SELECT status, error_message FROM ${schema}.compliance_report_runs WHERE report_type = 'no_such_report'`
      );
      expect(run.status).toBe('failed');
      expect(run.error_message).toContain('Unknown report type');
    });

    it('the escalation job picks up emergency changes whose review is overdue', async () => {
      const { escalateOverdueEmergencyReviews } = await import('../../../src/jobs/emergency-change-escalation.js');
      const { emergencyChangeService } = await import('../../../src/services/emergency-change.js');
      const spy = vi.spyOn(emergencyChangeService, 'escalateOverdueReviews');
      await escalateOverdueEmergencyReviews();
      expect(await spy.mock.results[0].value).toBe(1);
      spy.mockRejectedValueOnce(new Error('tenant unavailable'));
      await expect(escalateOverdueEmergencyReviews()).resolves.toBeUndefined();
      spy.mockRestore();
    });
  });

  describe('regulatory clocks', () => {
    let frameworkId: string;
    let incidentId: string;

    beforeAll(async () => {
      incidentId = (await make.issue(admin)).id;
      const framework = await make.ok(admin, 'POST', '/regulatory-sla/frameworks', {
        code: 'DORA-T',
        name: 'DORA test',
        description: 'd',
      });
      frameworkId = framework.id;
      for (const hours of [4, 72]) {
        await make.ok(admin, 'POST', `/regulatory-sla/frameworks/${frameworkId}/deadlines`, {
          deadlineType: `report_${hours}h`,
          incidentClassification: 'major_test',
          hoursFromDetection: hours,
        });
      }
    });

    it('lists frameworks and their deadlines soonest first', async () => {
      const { frameworks } = await make.ok(admin, 'GET', '/regulatory-sla/frameworks');
      expect(frameworks.map((f: { code: string }) => f.code)).toContain('DORA-T');
      const { deadlines } = await make.ok(admin, 'GET', `/regulatory-sla/frameworks/${frameworkId}/deadlines`);
      expect(deadlines.map((d: { hours_from_detection: number }) => d.hours_from_detection)).toEqual([4, 72]);
      const missing = await make.api(admin, 'POST', `/regulatory-sla/frameworks/${NOWHERE}/deadlines`, {
        deadlineType: 'x',
        hoursFromDetection: 1,
      });
      expect(missing.statusCode).toBe(404);
    });

    it('starts one clock per matching deadline, including those that apply to every incident', async () => {
      const started = await make.ok(admin, 'POST', `/regulatory-sla/incidents/${incidentId}/classify`, {
        classification: 'major_test',
        detectedAt: new Date().toISOString(),
      });
      // The two above, plus the 72 hour breach notification every workspace has for all incidents.
      expect(started.clocks).toHaveLength(3);
      const none = await make.ok(admin, 'POST', `/regulatory-sla/incidents/${incidentId}/classify`, {
        classification: 'nothing',
      });
      expect(none.clocks).toHaveLength(1);
      expect((await make.ok(admin, 'GET', `/regulatory-sla/incidents/${incidentId}/clocks`)).clocks).toHaveLength(4);
    });

    it('escalates at 75% and 90%, breaches past the deadline, and escalates each step once', async () => {
      const ids = (
        await stack.sql<{ id: string }>(`SELECT id FROM ${schema}.regulatory_clocks ORDER BY deadline_at`)
      ).map((r) => r.id);
      const extra = (await make.ok(admin, 'POST', `/regulatory-sla/incidents/${incidentId}/classify`, {
        classification: 'major_test',
      })).clocks.map((c: { id: string }) => c.id);
      const age = (id: string, elapsed: number, total: number) =>
        stack.sql(
          `UPDATE ${schema}.regulatory_clocks
           SET detected_at = NOW() - make_interval(mins => $2), deadline_at = NOW() + make_interval(mins => $3)
           WHERE id = $1`,
          [id, elapsed, total - elapsed]
        );
      await age(ids[0], 80, 100);
      await age(ids[1], 95, 100);
      await age(extra[0], 110, 100);

      const { checkRegulatoryClocks } = await import('../../../src/jobs/regulatory-clock-checker.js');
      expect(await checkRegulatoryClocks()).toEqual({ tenantsChecked: 1, totalEscalated: 2, totalBreached: 1 });
      expect(await checkRegulatoryClocks()).toEqual({ tenantsChecked: 1, totalEscalated: 0, totalBreached: 0 });
      const escalations = await stack.sql<{ clock_id: string; escalation_type: string }>(
        `SELECT clock_id, escalation_type FROM ${schema}.regulatory_clock_escalations`
      );
      expect(Object.fromEntries(escalations.map((e) => [e.clock_id, e.escalation_type]))).toEqual({
        [ids[0]]: '75pct',
        [ids[1]]: '90pct',
        [extra[0]]: 'breach',
      });
    });

    it('stops a clock when the notification is recorded, and reports adherence', async () => {
      const { clocks } = await make.ok(admin, 'GET', `/regulatory-sla/incidents/${incidentId}/clocks`);
      const running = clocks.find((c: { status: string }) => c.status === 'running');
      await make.ok(admin, 'POST', `/regulatory-sla/clocks/${running.id}/notify`, {
        actorId: admin.id,
        recipient: 'regulator@example.test',
        evidence: 'ref 123',
      });
      const [stored] = await stack.sql<{ status: string; notification_evidence: string }>(
        `SELECT status, notification_evidence FROM ${schema}.regulatory_clocks WHERE id = $1`,
        [running.id]
      );
      expect(stored.status).toBe('met');
      expect(stored.notification_evidence).toContain('ref 123');

      const summary = await make.ok(
        admin,
        'GET',
        '/regulatory-sla/summary?from=2000-01-01T00:00:00.000Z&to=2099-01-01T00:00:00.000Z'
      );
      expect(summary).toEqual({ total: 7, met: 1, breached: 1, running: 5 });
      const unknown = await make.api(admin, 'POST', `/regulatory-sla/clocks/${NOWHERE}/notify`, {
        actorId: admin.id,
        recipient: 'r',
        evidence: 'e',
      });
      expect(unknown.statusCode).toBe(404);
    });

    it('runs the checker at once and then hourly until stopped', async () => {
      const checker = await import('../../../src/jobs/regulatory-clock-checker.js');
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      try {
        checker.startRegulatoryClockChecker();
        checker.startRegulatoryClockChecker();
        expect(vi.getTimerCount()).toBe(1);
        checker.stopRegulatoryClockChecker();
        checker.stopRegulatoryClockChecker();
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
      // The start above ran a check; let it finish before the database goes away.
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
  });

  describe('audit alert rules', () => {
    const rule = { name: 'Failed logins', actions: ['login_failed'], threshold: 2, windowMinutes: 10 };

    it('manages rules, raising one alert per actor and window, acknowledged once', async () => {
      const created = (await make.ok(admin, 'POST', '/audit/alert-rules', rule)).rule;
      expect(created).toMatchObject({ threshold: 2, group_by: 'user', severity: 'medium', enabled: true });
      expect((await make.api(admin, 'POST', '/audit/alert-rules', rule)).statusCode).toBe(400);

      const { auditAlertService } = await import('../../../src/services/audit-alerts.js');
      const event = { action: 'login_failed', entityType: 'user', outcome: 'failure', userEmail: 'mallory@x.test' };
      const record = () =>
        stack.sql(
          `INSERT INTO ${schema}.audit_logs (action, entity_type, user_email) VALUES ('login_failed', 'user', 'mallory@x.test')`
        );
      // Creating the rule is itself audited, and that write evaluates rules in the background. If it
      // read the rule list before the insert, it can re-cache the old list after the invalidation
      // (recorded in docs/TESTING.md). Let it settle, then start from an empty cache.
      await new Promise((resolve) => setTimeout(resolve, 250));
      (auditAlertService as unknown as { rulesCache: Map<string, unknown> }).rulesCache.clear();
      await record();
      expect(await auditAlertService.evaluate('acme', event)).toEqual([]);
      await record();
      const raised = await auditAlertService.evaluate('acme', event);
      expect(raised).toEqual([expect.objectContaining({ group_key: 'mallory@x.test', event_count: 2 })]);
      expect(await auditAlertService.evaluate('acme', event)).toEqual([]);
      expect(await auditAlertService.evaluate('acme', { ...event, userEmail: undefined })).toEqual([]);
      expect(await auditAlertService.evaluate('acme', { ...event, action: 'login' })).toEqual([]);

      const [notified] = await stack.sql<{ body: string }>(
        `SELECT body FROM ${schema}.notifications WHERE event_type = 'audit_alert' AND user_id = $1`,
        [admin.id]
      );
      expect(notified.body).toContain('mallory@x.test');

      const open = await make.ok(admin, 'GET', '/audit/alerts?status=open&severity=medium&limit=5&offset=0');
      expect(open.total).toBe(1);
      const ack = await make.ok(admin, 'POST', `/audit/alerts/${raised[0].id}/acknowledge`);
      expect(ack.alert).toMatchObject({ status: 'acknowledged', acknowledged_by: admin.id });
      expect((await make.api(admin, 'POST', `/audit/alerts/${raised[0].id}/acknowledge`)).statusCode).toBe(404);
    });

    it('updates every field of a rule and deletes it', async () => {
      const { rules } = await make.ok(admin, 'GET', '/audit/alert-rules');
      const id = rules.find((r: { name: string }) => r.name === rule.name).id;
      const patched = await make.ok(admin, 'PATCH', `/audit/alert-rules/${id}`, {
        name: 'Failed logins by address',
        description: 'd',
        actions: [],
        entityTypes: ['user'],
        outcome: 'failure',
        threshold: 9,
        windowMinutes: 60,
        groupBy: 'ip',
        severity: 'high',
        enabled: false,
      });
      expect(patched.rule).toMatchObject({
        name: 'Failed logins by address',
        entity_types: ['user'],
        outcome: 'failure',
        threshold: 9,
        window_minutes: 60,
        group_by: 'ip',
        severity: 'high',
        enabled: false,
      });
      expect((await make.ok(admin, 'PATCH', `/audit/alert-rules/${id}`, {})).rule.threshold).toBe(9);
      expect((await make.api(admin, 'PATCH', `/audit/alert-rules/${NOWHERE}`, { threshold: 1 })).statusCode).toBe(404);
      expect((await make.api(admin, 'DELETE', `/audit/alert-rules/${id}`)).statusCode).toBe(204);
      expect((await make.api(admin, 'DELETE', `/audit/alert-rules/${id}`)).statusCode).toBe(404);
    });
  });
});
