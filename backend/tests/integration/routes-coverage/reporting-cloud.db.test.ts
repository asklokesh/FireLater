/**
 * Reports, dashboards and cloud inventory over HTTP against a real database.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { servicesAvailable, startStack, type Stack } from '../../helpers/stack.js';
import { createFactories, type Actor } from '../../helpers/factories.js';

vi.unmock('../../../src/config/redis.js');

const MISSING = '00000000-0000-4000-8000-000000000000';

describe.skipIf(!servicesAvailable)('reporting, dashboard and cloud routes', () => {
  let stack: Stack;
  let make: ReturnType<typeof createFactories>;
  let admin: Actor, agent: Actor, requester: Actor;
  let applicationId: string;
  const schema = 'tenant_acme';

  beforeAll(async () => {
    stack = await startStack('reporting');
    make = createFactories(stack);
    ({ admin } = await make.tenant('acme'));
    agent = await make.user(admin, 'agent');
    requester = await make.user(admin, 'requester');
    applicationId = (await make.ok(admin, 'POST', '/applications', { name: 'Ledger', tier: 'P1' })).id;
    await make.issue(requester, { title: 'Ledger will not open', priority: 'critical' });
    await make.issue(agent, { title: 'Ledger export is slow', priority: 'low' });
    await make.ok(agent, 'POST', '/changes', {
      title: 'Upgrade the ledger',
      plannedStart: new Date(Date.now() + 86_400_000).toISOString(),
      plannedEnd: new Date(Date.now() + 90_000_000).toISOString(),
    });
  }, 180_000);

  afterAll(async () => {
    await stack?.close();
  }, 60_000);

  describe('report templates, runs and schedules', () => {
    let templateId: string;

    it('defines a template, previews and runs it, and downloads the result', async () => {
      const { template } = await make.ok(admin, 'POST', '/reports/templates', {
        name: 'Open issues by priority',
        description: 'Weekly',
        reportType: 'issues',
        outputFormat: 'csv',
        isPublic: true,
      });
      templateId = template.id;
      expect((await make.ok(admin, 'GET', '/reports/templates?type=issues&is_public=true')).data.map((row: { id: string }) => row.id)).toContain(templateId);
      expect((await make.ok(agent, 'GET', `/reports/templates/${templateId}`)).template.name).toBe('Open issues by priority');
      const renamed = await make.ok(admin, 'PUT', `/reports/templates/${templateId}`, { name: 'Issues by priority' });
      expect(renamed.template.name).toBe('Issues by priority');

      const preview = await make.ok(admin, 'POST', `/reports/templates/${templateId}/preview`, {});
      expect(JSON.stringify(preview)).toContain('critical');
      // A preview that names no data source has nothing to show.
      expect((await make.api(admin, 'POST', '/reports/templates/custom/preview', { parameters: {} })).statusCode).toBe(400);

      const run = await make.ok(admin, 'POST', '/reports/execute', {
        templateId,
        outputFormat: 'csv',
        dateRangeStart: '2020-01-01T00:00:00.000Z',
        dateRangeEnd: '2099-01-01T00:00:00.000Z',
      });
      const executionId = run.execution?.id ?? run.id;
      const listed = await make.ok(admin, 'GET', `/reports/executions?template_id=${templateId}&status=completed`);
      expect(listed.data.map((row: { id: string }) => row.id)).toContain(executionId);
      expect((await make.ok(admin, 'GET', `/reports/executions/${executionId}`)).execution.status).toBe('completed');

      const file = await make.api(admin, 'GET', `/reports/executions/${executionId}/download`);
      expect(file.statusCode).toBe(200);
      expect(file.headers['content-disposition']).toContain('.csv');
      expect(file.body).toContain('critical');
    });

    it('schedules a template and queues it only when due', async () => {
      const created = await make.ok(admin, 'POST', '/reports/schedules', {
        templateId,
        name: 'Monday summary',
        scheduleType: 'weekly',
        deliveryMethod: 'workspace',
        recipients: [],
      });
      const id = created.schedule.id;
      const listed = await make.ok(admin, 'GET', '/reports/schedules');
      expect(listed.data.map((row: { id: string }) => row.id)).toContain(id);
      expect((await make.ok(admin, 'GET', `/reports/schedules/${id}`)).schedule.name).toBe('Monday summary');
      expect((await make.ok(admin, 'PUT', `/reports/schedules/${id}`, { scheduleType: 'daily' })).schedule.schedule_type).toBe('daily');

      expect(await make.ok(admin, 'POST', `/reports/schedules/${id}/dispatch-due`)).toEqual({ queued: false });
      await stack.sql(`UPDATE ${schema}.scheduled_reports SET next_run_at = now() - interval '1 minute' WHERE id = $1`, [id]);
      await stack.flushCache();
      expect(await make.ok(admin, 'POST', `/reports/schedules/${id}/dispatch-due`)).toEqual({ queued: true });

      expect((await make.api(admin, 'DELETE', `/reports/schedules/${id}`)).statusCode).toBeLessThan(300);
      expect((await make.api(admin, 'GET', `/reports/schedules/${id}`)).statusCode).toBe(404);
      expect((await make.api(admin, 'POST', `/reports/schedules/${id}/dispatch-due`)).statusCode).toBe(404);
    });

    it('answers 404 for unknown records and refuses a requester', async () => {
      expect((await make.api(admin, 'GET', `/reports/templates/${MISSING}`)).statusCode).toBe(404);
      expect((await make.api(admin, 'PUT', `/reports/templates/${MISSING}`, { name: 'x' })).statusCode).toBe(404);
      expect((await make.api(admin, 'GET', `/reports/executions/${MISSING}`)).statusCode).toBe(404);
      expect((await make.api(admin, 'GET', `/reports/executions/${MISSING}/download`)).statusCode).toBe(404);
      expect((await make.api(requester, 'POST', '/reports/templates', { name: 'Mine', reportType: 'issues' })).statusCode).toBe(403);
      expect((await make.api(admin, 'DELETE', `/reports/templates/${templateId}`)).statusCode).toBeLessThan(300);
    });

    it('keeps each user their saved reports', async () => {
      const { saved } = await make.ok(admin, 'POST', '/reports/saved', {
        name: 'My critical issues',
        reportType: 'issues',
        filters: { priority: 'critical' },
        groupings: ['priority'],
        dateRangeType: 'last_7_days',
        chartType: 'bar',
        sortBy: 'priority',
        sortOrder: 'asc',
      });
      expect((await make.ok(admin, 'GET', '/reports/saved')).saved.map((row: { id: string }) => row.id)).toEqual([saved.id]);
      expect((await make.ok(agent, 'GET', '/reports/saved')).saved).toEqual([]);
      expect((await make.api(admin, 'DELETE', `/reports/saved/${saved.id}`)).statusCode).toBe(204);
      expect((await make.ok(admin, 'GET', '/reports/saved')).saved).toEqual([]);
    });
  });

  describe('dashboards', () => {
    it('saves views and keeps private ones private', async () => {
      const { view } = await make.ok(admin, 'POST', '/reports/views', {
        name: 'Morning',
        widgets: ['volume', 'priorities'],
        days: 7,
      });
      expect((await make.ok(admin, 'GET', `/reports/views/${view.id}`)).view.name).toBe('Morning');
      expect((await make.api(agent, 'GET', `/reports/views/${view.id}`)).statusCode).toBe(404);
      await make.ok(admin, 'PUT', `/reports/views/${view.id}`, { shared: true, days: 30 });
      expect((await make.ok(agent, 'GET', '/reports/views')).views.map((row: { id: string }) => row.id)).toEqual([view.id]);
      expect((await make.api(admin, 'DELETE', `/reports/views/${view.id}`)).statusCode).toBe(204);
      expect((await make.api(admin, 'GET', `/reports/views/${view.id}`)).statusCode).toBe(404);
    });

    it('adds, edits and removes widgets', async () => {
      const { widget } = await make.ok(admin, 'POST', '/reports/widgets', {
        widgetType: 'stat',
        title: 'Open issues',
        dataSource: 'issues',
        width: 3,
      });
      expect((await make.ok(admin, 'GET', '/reports/widgets')).widgets.map((row: { id: string }) => row.id)).toContain(widget.id);
      const moved = await make.ok(admin, 'PUT', `/reports/widgets/${widget.id}`, { title: 'Open tickets', positionX: 4 });
      expect(moved.widget.title).toBe('Open tickets');
      expect((await make.api(admin, 'DELETE', `/reports/widgets/${widget.id}`)).statusCode).toBe(204);
      expect((await make.ok(admin, 'GET', '/reports/widgets')).widgets).toEqual([]);
    });

    it('summarises the workspace on every dashboard endpoint', async () => {
      const overview = await make.ok(admin, 'GET', '/dashboard');
      expect(overview).toBeTruthy();
      for (const url of [
        '/reports/dashboard/overview',
        '/reports/dashboard/issues/trends?days=7',
        '/reports/dashboard/issues/by-priority',
        '/reports/dashboard/issues/by-status',
        '/reports/dashboard/changes/success-rate?days=60',
        '/reports/dashboard/health/distribution',
        '/reports/dashboard/requests/by-item?limit=3',
        '/reports/dashboard/changes/upcoming?days=14',
        '/reports/dashboard/activity?limit=5',
        '/reports/dashboard/sla',
        '/reports/dashboard/costs/trends?months=3',
        '/reports/dashboard/mobile',
        '/dashboard/mobile',
        '/dashboard/trends/issues?days=7',
        '/dashboard/trends/issues',
        '/dashboard/issues/by-priority',
        '/dashboard/issues/by-status',
        '/dashboard/trends/changes?days=60',
        '/dashboard/health/distribution',
        '/dashboard/activity?limit=5',
        '/dashboard/changes/upcoming?days=14',
        '/dashboard/requests/by-item?limit=3',
        '/dashboard/sla/compliance',
        '/dashboard/cloud/costs?months=3',
      ]) {
        const response = await make.api(admin, 'GET', url);
        expect(response.statusCode, `${url}: ${response.body}`).toBe(200);
      }
      const byPriority = await make.ok(admin, 'GET', '/dashboard/issues/by-priority');
      expect(JSON.stringify(byPriority.data)).toContain('critical');
      expect((await make.api(admin, 'GET', '/dashboard/trends/issues?days=9999')).statusCode).toBe(400);
      expect((await make.api(requester, 'GET', '/dashboard')).statusCode).toBe(403);
    });
  });

  // KNOWN DEFECT: src/services/dashboard.ts _fetchHealthByTier and _fetchCriticalApplications select
  // h.* and a.tier into one CTE; app_health_scores has a tier column of its own, so "tier" is
  // ambiguous and these routes answer 500.
  it.fails.each([
    '/dashboard/health/by-tier',
    '/reports/dashboard/health/by-tier',
    '/dashboard/health/critical',
    '/reports/dashboard/health/critical',
  ])(
    'reports application health at %s',
    async (url) => {
      expect((await make.api(admin, 'GET', url)).statusCode).toBe(200);
    }
  );

  describe('cloud inventory', () => {
    let accountId: string;

    it('registers accounts for each provider without ever returning their secrets', async () => {
      const created: Array<{ id: string }> = [];
      for (const provider of ['aws', 'azure', 'gcp']) {
        const body = await make.ok(admin, 'POST', '/cloud/accounts', {
          provider,
          accountId: `${provider}-1`,
          name: `${provider} production`,
          credentialType: 'access_key',
          regions: ['eu-west-1'],
          syncInterval: 3600,
        });
        created.push(body.account ?? body);
      }
      accountId = created[0].id;
      // With no credentials stored, a connection test says so without calling the provider.
      for (const account of created) {
        const result = await make.ok(admin, 'POST', `/cloud/accounts/${account.id}/test`);
        expect(result.success).toBe(false);
      }
      const listed = await make.ok(admin, 'GET', '/cloud/accounts?provider=aws&status=active');
      expect(listed.data.map((row: { id: string }) => row.id)).toEqual([accountId]);

      await make.ok(admin, 'PUT', `/cloud/accounts/${accountId}`, {
        name: 'aws prod',
        description: 'main',
        syncEnabled: false,
        syncResources: true,
        syncCosts: true,
        syncMetrics: false,
        credentials: { accessKeyId: 'AKIAFIXTURE', secretAccessKey: 'super-secret-value' },
        regions: ['us-east-1'],
      });
      const read = await make.api(admin, 'GET', `/cloud/accounts/${accountId}`);
      expect(read.body).toContain('aws prod');
      expect(read.body).not.toContain('super-secret-value');
      const [row] = await stack.sql<{ credentials: unknown }>(`SELECT credentials FROM ${schema}.cloud_accounts WHERE id = $1`, [accountId]);
      expect(JSON.stringify(row.credentials)).not.toContain('super-secret-value');
    });

    it('lists resources, maps them to applications by hand and by rule, and totals cost', async () => {
      const resource = async (name: string, tags: object) =>
        (
          await stack.sql<{ id: string }>(
            `INSERT INTO ${schema}.cloud_resources (cloud_account_id, resource_id, resource_type, name, region, tags)
             VALUES ($1, $2, 'ec2_instance', $2, 'us-east-1', $3) RETURNING id`,
            [accountId, name, JSON.stringify(tags)]
          )
        )[0].id;
      const byHand = await resource('i-hand', {});
      const byRule = await resource('i-rule', { app: 'ledger-web' });
      await stack.sql(
        `INSERT INTO ${schema}.cloud_cost_reports (cloud_account_id, application_id, period_type, period_start, period_end, total_cost)
         VALUES ($1, $2, 'monthly', date_trunc('month', now()), now(), 125.50)`,
        [accountId, applicationId]
      );
      await stack.flushCache();

      const listed = await make.ok(
        admin,
        'GET',
        `/cloud/resources?cloud_account_id=${accountId}&resource_type=ec2_instance&region=us-east-1&is_deleted=false`
      );
      expect(listed.pagination.total).toBe(2);
      expect(JSON.stringify(await make.ok(admin, 'GET', '/cloud/resources/types'))).toContain('ec2_instance');
      expect((await make.ok(admin, 'GET', `/cloud/resources/${byHand}`)).resource.name).toBe('i-hand');

      const mapped = await make.ok(admin, 'POST', `/cloud/resources/${byHand}/map`, { applicationId });
      expect(mapped.resource.application_id).toBe(applicationId);
      const forApp = await make.ok(admin, 'GET', `/cloud/applications/${applicationId}/resources`);
      expect(forApp.resources.map((row: { id: string }) => row.id)).toEqual([byHand]);
      const unmapped = await make.ok(admin, 'DELETE', `/cloud/resources/${byHand}/map`);
      expect(unmapped.resource.application_id).toBeNull();

      const { rule } = await make.ok(admin, 'POST', '/cloud/mapping-rules', {
        name: 'Ledger by tag',
        provider: 'aws',
        resourceType: 'ec2_instance',
        tagKey: 'app',
        tagValuePattern: 'ledger.*',
        applicationId,
      });
      expect((await make.ok(admin, 'GET', '/cloud/mapping-rules')).rules.map((row: { id: string }) => row.id)).toContain(rule.id);
      await make.ok(admin, 'POST', '/cloud/mapping-rules/apply');
      const [row] = await stack.sql<{ application_id: string }>(`SELECT application_id FROM ${schema}.cloud_resources WHERE id = $1`, [byRule]);
      expect(row.application_id).toBe(applicationId);
      expect((await make.api(admin, 'DELETE', `/cloud/mapping-rules/${rule.id}`)).statusCode).toBe(204);
      expect((await make.ok(admin, 'GET', '/cloud/mapping-rules')).rules).toEqual([]);

      const costs = await make.ok(admin, 'GET', `/cloud/costs?cloud_account_id=${accountId}&period_type=monthly`);
      expect(JSON.stringify(costs.data)).toContain('125.5');
      const forApplication = await make.ok(admin, 'GET', `/cloud/applications/${applicationId}/costs`);
      expect(JSON.stringify(forApplication.costs)).toContain('125.5');
    });

    it('answers 404 for unknown records, deletes accounts and refuses a requester', async () => {
      expect((await make.api(admin, 'GET', `/cloud/accounts/${MISSING}`)).statusCode).toBe(404);
      expect((await make.api(admin, 'PUT', `/cloud/accounts/${MISSING}`, { name: 'x' })).statusCode).toBe(404);
      expect((await make.api(admin, 'POST', `/cloud/accounts/${MISSING}/test`)).statusCode).toBe(404);
      expect((await make.api(admin, 'GET', `/cloud/resources/${MISSING}`)).statusCode).toBe(404);
      expect((await make.api(admin, 'POST', `/cloud/resources/${MISSING}/map`, { applicationId })).statusCode).toBe(404);
      expect((await make.api(requester, 'GET', '/cloud/accounts')).statusCode).toBe(403);
      expect((await make.api(admin, 'DELETE', `/cloud/accounts/${accountId}`)).statusCode).toBeLessThan(300);
      expect((await make.api(admin, 'GET', `/cloud/accounts/${accountId}`)).statusCode).toBe(404);
    });
  });
});
