/**
 * Background job processors against a real database. BullMQ is replaced so each
 * processor can be handed one job directly, and everything that would leave the
 * machine (cloud SDKs, Slack, webhooks, mail) is replaced too.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { servicesAvailable, startStack, type Stack } from '../../helpers/stack.js';
import { createFactories, type Actor } from '../../helpers/factories.js';

const fake = vi.hoisted(() => {
  const asyncList = (items: () => unknown[]) =>
    (async function* () {
      yield* items();
    })();
  return {
    processors: {} as Record<string, (job: any) => Promise<any>>,
    handlers: {} as Record<string, (...args: any[]) => void>,
    added: [] as Array<{ queue: string; name: string; data: any; opts: any }>,
    queueDown: false,
    failures: [] as string[],
    posts: [] as Array<{ url: string; body: any }>,
    webhookStatus: 200,
    slack: [] as Array<{ channel: string; text: string }>,
    cloud: {
      aws: { instances: [] as any[], vpcs: [] as any[], databases: [] as any[], functions: [] as any[], costPages: [] as any[] },
      azure: { resources: [] as any[], vms: [] as any[], costPages: [] as any[] },
      gcp: { instances: [] as any[], disks: [] as any[], rows: [] as any[] },
      broken: false,
    },
    asyncList,
  };
});

vi.unmock('../../../src/config/redis.js');

vi.mock('bullmq', () => ({
  Worker: class {
    constructor(private name: string, processor: (job: any) => Promise<any>) {
      fake.processors[name] = processor;
    }
    on(event: string, handler: (...args: any[]) => void) {
      fake.handlers[`${this.name}:${event}`] = handler;
    }
    async close() {}
  },
  Queue: class {
    constructor(public name: string) {}
    async add(name: string, data: unknown, opts: unknown) {
      if (fake.queueDown) throw new Error('redis is down');
      fake.added.push({ queue: this.name, name, data, opts });
      return { id: String(fake.added.length) };
    }
    async upsertJobScheduler() {}
    on() {}
    async close() {}
  },
  QueueEvents: class {
    on() {}
    async close() {}
  },
}));
vi.mock('../../../src/lib/jobErrors.js', () => ({
  captureJobFailure: (source: string) => fake.failures.push(source),
}));
vi.mock('../../../src/utils/public-webhook.js', () => {
  const send = async (url: string, options: { body: string }) => {
    fake.posts.push({ url, body: JSON.parse(options.body) });
    return new Response('', { status: fake.webhookStatus });
  };
  return { postPublicWebhook: send, requestPublicWebhook: send };
});
vi.mock('@slack/web-api', () => ({
  WebClient: class {
    chat = {
      postMessage: async (message: { channel: string; text: string }) => {
        fake.slack.push(message);
        return { ok: true };
      },
    };
  },
}));

vi.mock('@aws-sdk/client-ec2', () => ({
  EC2Client: class {},
  paginateDescribeInstances: () => fake.asyncList(() => {
    if (fake.cloud.broken) throw new Error('access denied');
    return [{ Reservations: [{ Instances: fake.cloud.aws.instances }] }, {}];
  }),
  paginateDescribeVpcs: () => fake.asyncList(() => [{ Vpcs: fake.cloud.aws.vpcs }, {}]),
}));
vi.mock('@aws-sdk/client-rds', () => ({
  RDSClient: class {},
  paginateDescribeDBInstances: () => fake.asyncList(() => [{ DBInstances: fake.cloud.aws.databases }, {}]),
}));
vi.mock('@aws-sdk/client-lambda', () => ({
  LambdaClient: class {},
  paginateListFunctions: () => fake.asyncList(() => [{ Functions: fake.cloud.aws.functions }, {}]),
}));
vi.mock('@aws-sdk/client-cost-explorer', () => ({
  GetCostAndUsageCommand: class {
    constructor(public input: unknown) {}
  },
  CostExplorerClient: class {
    private page = 0;
    async send() {
      if (fake.cloud.broken) throw new Error('access denied');
      return fake.cloud.aws.costPages[this.page++] ?? {};
    }
  },
}));
vi.mock('@azure/identity', () => ({ ClientSecretCredential: class {} }));
vi.mock('@azure/arm-resources', () => ({
  ResourceManagementClient: class {
    resources = {
      list: () => fake.asyncList(() => {
        if (fake.cloud.broken) throw new Error('access denied');
        return fake.cloud.azure.resources;
      }),
    };
  },
}));
vi.mock('@azure/arm-compute', () => ({
  ComputeManagementClient: class {
    virtualMachines = { listAll: () => fake.asyncList(() => fake.cloud.azure.vms) };
  },
}));
vi.mock('@azure/arm-costmanagement', () => ({
  CostManagementClient: class {
    private page = 0;
    query = {
      usage: async () => {
        if (fake.cloud.broken) throw new Error('access denied');
        return fake.cloud.azure.costPages[this.page++];
      },
    };
  },
}));
vi.mock('@google-cloud/compute', () => ({
  InstancesClient: class {
    aggregatedListAsync() {
      return fake.asyncList(() => {
        if (fake.cloud.broken) throw new Error('access denied');
        return [['zones/europe-west1-b', { instances: fake.cloud.gcp.instances }], ['zones/empty', {}]];
      });
    }
  },
  DisksClient: class {
    aggregatedListAsync() {
      return fake.asyncList(() => [['zones/europe-west1-b', { disks: fake.cloud.gcp.disks }], ['zones/empty', {}]]);
    }
  },
}));
vi.mock('@google-cloud/bigquery', () => ({
  BigQuery: class {
    async query() {
      if (fake.cloud.broken) throw new Error('access denied');
      return [fake.cloud.gcp.rows];
    }
  },
}));

describe.skipIf(!servicesAvailable)('job processors (PostgreSQL)', () => {
  let stack: Stack;
  let make: ReturnType<typeof createFactories>;
  let admin: Actor, agent: Actor;
  let appId: string;
  const schema = 'tenant_acme';
  const job = (name: string, data: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    id: 'job-1',
    name,
    data: { tenantSlug: 'acme', ...data },
    attemptsMade: 0,
    opts: { attempts: 1 },
    updateProgress: async () => {},
    ...extra,
  });
  const run = (queue: string, name: string, data: Record<string, unknown>, extra?: Record<string, unknown>) =>
    fake.processors[queue](job(name, data, extra));

  beforeAll(async () => {
    stack = await startStack('jobs');
    make = createFactories(stack);
    ({ admin } = await make.tenant('acme'));
    agent = await make.user(admin, 'agent');
    appId = (await make.ok(admin, 'POST', '/applications', { name: 'Ledger', tier: 'P1' })).id;
    await import('../../../src/jobs/processors/scheduledReports.js');
    await import('../../../src/jobs/processors/notifications.js');
    await import('../../../src/jobs/processors/cloudSync.js');
    await import('../../../src/jobs/processors/healthScores.js');
  }, 180_000);

  afterAll(async () => {
    await stack?.close();
  }, 60_000);

  beforeEach(() => {
    fake.added.length = 0;
    fake.posts.length = 0;
    fake.slack.length = 0;
    fake.failures.length = 0;
    fake.queueDown = false;
    fake.webhookStatus = 200;
    fake.cloud.broken = false;
  });

  it('reports failed jobs of every worker to error tracking', () => {
    for (const queue of ['scheduled-reports', 'notifications', 'cloud-sync', 'health-scores']) {
      fake.handlers[`${queue}:completed`]({ id: '1', name: 'x' });
      fake.handlers[`${queue}:failed`]({ id: '1', name: 'x' }, new Error('boom'));
    }
    expect(fake.failures).toEqual(['job.scheduledReports', 'job.notifications', 'job.cloudSync', 'job.healthScores']);
  });

  describe('health scores', () => {
    it('scores one application and all of them, and queues a run per workspace', async () => {
      const one = await run('health-scores', 'calculate-single', { applicationId: appId });
      expect(one.applicationId).toBe(appId);
      expect(one.overallScore).toBeGreaterThanOrEqual(0);
      const all = await run('health-scores', 'calculate-all', {});
      expect(all.processed).toBe(1);
      await expect(run('health-scores', 'calculate-single', { applicationId: '00000000-0000-4000-8000-000000000000' })).rejects.toThrow();
      await expect(run('health-scores', 'nonsense', {})).rejects.toThrow('Unknown job name');

      const { scheduleHealthScoreCalculation } = await import('../../../src/jobs/processors/healthScores.js');
      expect(await scheduleHealthScoreCalculation()).toBe(1);
      expect(fake.added).toEqual([expect.objectContaining({ name: 'calculate-all', data: { tenantSlug: 'acme' } })]);
      fake.queueDown = true;
      expect(await scheduleHealthScoreCalculation()).toBe(0);
    });
  });

  describe('notifications', () => {
    const titles = () =>
      stack.sql<{ title: string; body: string; entity_type: string | null }>(
        `SELECT title, body, entity_type FROM ${schema}.notifications WHERE user_id = $1 ORDER BY created_at`,
        [agent.id]
      );

    it.each([
      ['sla_breach', { issueNumber: 'ISS-1', breachType: 'response', priority: 'high' }, 'ISS-1'],
      ['sla_warning', { issueNumber: 'ISS-2', warningType: 'resolution', timeRemaining: 5 }, 'ISS-2'],
      ['issue.assigned', { issueNumber: 'ISS-3', title: 't', priority: 'low' }, 'ISS-3'],
      ['change_approval_required', { changeId: 'CHG-1', title: 't' }, 'CHG-1'],
      ['change_approved', { changeId: 'CHG-2', approvedBy: 'Pat' }, 'CHG-2'],
      ['change_rejected', { changeId: 'CHG-3', rejectedBy: 'Pat' }, 'CHG-3'],
      ['request_status_update', { requestId: 'REQ-1', status: 'done' }, 'REQ-1'],
      ['health_score_critical', { appName: 'Ledger', score: 10, trend: 'declining' }, 'Ledger'],
      ['report_ready', { reportName: 'Weekly' }, 'Weekly'],
      ['something_else', { subject: 'Custom subject', message: 'Custom message' }, 'Custom subject'],
    ])('writes the %s message into the inbox', async (type, data, expected) => {
      const result = await run('notifications', 'send-notification', {
        type,
        data: { ...data, issueId: type.startsWith('sla') ? appId : undefined },
        recipientIds: [agent.id],
        channel: 'in_app',
      });
      expect(result).toMatchObject({ inApp: 1, email: 0 });
      expect((await titles()).at(-1)!.title).toContain(expected);
    });

    it('emails and posts to Slack, reporting what failed', async () => {
      const { emailService } = await import('../../../src/services/email/index.js');
      const { slackService } = await import('../../../src/services/slack/index.js');
      const email = vi.spyOn(emailService, 'send').mockResolvedValue({ success: true } as never);
      const slack = vi.spyOn(slackService, 'send').mockResolvedValue({ success: true });

      const sent = await run('notifications', 'issue-assigned', {
        type: 'issue.assigned',
        recipientEmails: [agent.email],
        data: { issueNumber: 'ISS-9' },
      });
      expect(sent).toMatchObject({ inApp: 1, email: 1 });
      expect(email).toHaveBeenCalledWith(expect.objectContaining({ to: agent.email, tenantSlug: 'acme' }));

      const emailOnly = () =>
        run('notifications', 'unknown-name', { type: 'report_ready', recipientIds: [agent.id], channel: 'email' });
      email.mockResolvedValue({ success: false } as never);
      await expect(emailOnly()).rejects.toThrow(`${agent.email}: Email delivery failed`);
      email.mockRejectedValue(new Error('smtp down'));
      await expect(emailOnly()).rejects.toThrow('smtp down');

      // A workspace Slack webhook passed with the job is used alongside the inbox.
      const hooked = await run('notifications', 'send-notification', {
        type: 'x',
        recipientIds: [agent.id],
        data: { slackWebhook: 'https://hooks.example.test/s' },
        channel: 'slack',
      });
      expect(hooked).toMatchObject({ slack: 1, errors: [] });
      slack.mockRejectedValueOnce(new Error('slack down'));
      await expect(
        run('notifications', 'send-notification', {
          type: 'x',
          recipientIds: [agent.id],
          data: { slackWebhook: 'https://hooks.example.test/s' },
          channel: 'slack',
        })
      ).rejects.toThrow('slack down');

      const nobody = await run('notifications', 'send-notification', { type: 'x', channel: 'all' });
      expect(nobody).toMatchObject({ inApp: 0, email: 0 });
      const channel = await run('notifications', 'send-notification', { type: 'x', channel: 'slack', data: { message: 'hi' } });
      expect(channel.errors).toEqual([]);

      email.mockResolvedValue({ success: true } as never);
      expect(await run('notifications', 'email-delivery', { to: 'a@x.test', subject: 's', html: '<p>h</p>' })).toBe(true);
      email.mockResolvedValue({ success: false } as never);
      await expect(run('notifications', 'email-delivery', { to: 'a@x.test', subject: 's', text: 't' })).rejects.toThrow('will retry');
      expect(await run('notifications', 'slack-delivery', { message: { text: 'hello' } })).toBe(true);
      slack.mockResolvedValue({ success: false, error: 'no' });
      await expect(run('notifications', 'slack-delivery', { message: { text: 'hello' } })).rejects.toThrow('will retry');
      email.mockRestore();
      slack.mockRestore();
    });

    it('fails the job when recipients cannot be read, so it is retried', async () => {
      await expect(
        run('notifications', 'send-notification', { type: 'x', recipientIds: ['not-a-uuid'] })
      ).rejects.toThrow('Database error');
    });

    it('queues with retries and the requested priority', async () => {
      const { queueNotification } = await import('../../../src/jobs/processors/notifications.js');
      await queueNotification('acme', 'report_ready', { recipientIds: [agent.id], priority: 1 });
      await queueNotification('acme', 'report_ready', {});
      expect(fake.added.map((a) => a.opts.priority)).toEqual([1, 2]);
      expect(fake.added[0].opts).toMatchObject({ attempts: 5 });
    });
  });

  describe('scheduled reports', () => {
    let templateId: string;
    let scheduleId: string;

    beforeAll(async () => {
      const template = await make.ok(admin, 'POST', '/reports/templates', { name: 'Open issues', reportType: 'issues' });
      templateId = template.template.id;
      const schedule = await make.ok(admin, 'POST', '/reports/schedules', {
        templateId,
        name: 'Daily issues',
        scheduleType: 'daily',
        deliveryMethod: 'workspace',
        recipients: [],
      });
      scheduleId = schedule.schedule.id;
    });

    /**
     * Point the schedule at a delivery method with a new occurrence. The occurrence
     * is "now", so the processor cannot reuse an earlier run's snapshot for it.
     */
    const deliverBy = (fields: Record<string, unknown>) => {
      const settings = {
        delivery_method: 'workspace',
        recipients: '[]',
        webhook_url: null,
        slack_channel: null,
        output_format: 'csv',
        created_by: admin.id,
        ...fields,
      } as Record<string, unknown>;
      const names = Object.keys(settings);
      return stack.sql(
        `UPDATE ${schema}.scheduled_reports SET is_active = true,
           next_run_at = date_trunc('milliseconds', clock_timestamp()),
           ${names.map((name, i) => `${name} = $${i + 2}`).join(', ')}
         WHERE id = $1`,
        [scheduleId, ...names.map((name) => settings[name])]
      );
    };
    const execute = (extra: Record<string, unknown> = {}, jobExtra?: Record<string, unknown>) =>
      run('scheduled-reports', 'execute-scheduled', { scheduledReportId: scheduleId, ...extra }, jobExtra);
    const lastRun = async () =>
      (
        await stack.sql<{ last_run_status: string; last_run_error: string | null }>(
          `SELECT last_run_status, last_run_error FROM ${schema}.scheduled_reports WHERE id = $1`,
          [scheduleId]
        )
      )[0];

    it('queues what is due once per occurrence', async () => {
      const jobs = await import('../../../src/jobs/processors/scheduledReports.js');
      await deliverBy({});
      expect(await jobs.queueDueScheduledReports()).toBe(1);
      expect(fake.added[0]).toMatchObject({ name: 'execute-scheduled', data: { scheduledReportId: scheduleId } });
      expect(fake.added[0].opts.jobId).toContain(scheduleId);
      fake.queueDown = true;
      expect(await jobs.queueDueScheduledReports()).toBe(0);
    });

    it('keeps the snapshot for workspace delivery and skips stale or inactive jobs', async () => {
      await deliverBy({});
      expect(await execute({ dueAt: '2000-01-01T00:00:00.000Z' })).toEqual({ skipped: true, reason: 'rescheduled' });
      const done = await execute();
      expect(done).toMatchObject({ success: true });
      expect((await lastRun()).last_run_status).toBe('completed');
      await stack.sql(`UPDATE ${schema}.scheduled_reports SET is_active = false WHERE id = $1`, [scheduleId]);
      expect(await execute()).toEqual({ skipped: true, reason: 'inactive' });
    });

    it('emails the file to the recipients', async () => {
      const { emailService } = await import('../../../src/services/email/index.js');
      const email = vi.spyOn(emailService, 'send').mockResolvedValue({ success: true } as never);
      await deliverBy({ delivery_method: 'email', recipients: '["cfo@acme.test"]', output_format: 'excel' });
      await execute();
      expect(email).toHaveBeenCalledWith(
        expect.objectContaining({
          to: ['cfo@acme.test'],
          attachments: [expect.objectContaining({ filename: expect.stringMatching(/^report-.*\.xlsx$/) })],
        })
      );
      email.mockResolvedValue({ success: false, error: 'bounced' } as never);
      await deliverBy({ delivery_method: 'email', recipients: '["cfo@acme.test"]' });
      await expect(execute()).rejects.toThrow('bounced');
      expect(await lastRun()).toEqual({ last_run_status: 'failed', last_run_error: 'bounced' });
      email.mockRestore();

      await deliverBy({ delivery_method: 'email' });
      await expect(execute({}, { opts: { attempts: 3 } })).rejects.toThrow('Add a report recipient');
    });

    it('posts to a webhook and fails on an error status', async () => {
      await deliverBy({ delivery_method: 'webhook', webhook_url: 'https://hooks.example.test/reports' });
      await execute();
      expect(fake.posts).toEqual([
        { url: 'https://hooks.example.test/reports', body: expect.objectContaining({ scheduleId, title: 'Daily issues' }) },
      ]);
      fake.webhookStatus = 500;
      await deliverBy({ delivery_method: 'webhook', webhook_url: 'https://hooks.example.test/reports' });
      await expect(execute()).rejects.toThrow('HTTP 500');
      await deliverBy({ delivery_method: 'webhook' });
      await expect(execute()).rejects.toThrow('Complete the report delivery configuration');
    });

    it('announces the report in Slack through the workspace bot', async () => {
      await deliverBy({ delivery_method: 'slack', slack_channel: 'C1' });
      await expect(execute()).rejects.toThrow('Configure a Slack bot');
      await stack.sql(
        `INSERT INTO ${schema}.notification_channels (name, type, config) VALUES ('Slack', 'slack', '{"botToken":"xoxb-test"}')`
      );
      process.env.APP_BASE_URL = 'https://app.example.test/';
      await deliverBy({ delivery_method: 'slack', slack_channel: 'C1' });
      await execute();
      delete process.env.APP_BASE_URL;
      expect(fake.slack).toEqual([
        expect.objectContaining({ channel: 'C1', text: expect.stringContaining('https://app.example.test/reports') }),
      ]);
    });

    it('refuses to run for an owner who lost the right to report', async () => {
      await deliverBy({ created_by: agent.id });
      await expect(execute()).rejects.toThrow('no longer has reporting permission');
    });

    it('runs an on-demand report, and fails for an unknown template or job', async () => {
      const result = await run('scheduled-reports', 'execute-report', { templateId, userId: admin.id, format: 'json' });
      expect(result.execution.id).toBeTruthy();
      await expect(
        run('scheduled-reports', 'execute-report', { templateId: '00000000-0000-4000-8000-000000000000', userId: admin.id })
      ).rejects.toThrow();
      await expect(run('scheduled-reports', 'nonsense', {})).rejects.toThrow('Unknown job name');
    });
  });

  describe('cloud synchronisation', () => {
    const credentials = {
      aws: { accessKeyId: 'AKIATEST', secretAccessKey: 's', region: 'eu-west-1' },
      azure: { tenantId: 't', clientId: 'c', clientSecret: 's', subscriptionId: 'sub' },
      gcp: {
        projectId: 'demo-project-1',
        clientEmail: 'a@b.test',
        privateKey: 'k\\nk',
        billingDataset: 'billing',
        billingTable: 'export_1',
      },
    };
    const ids = {} as Record<keyof typeof credentials, string>;

    beforeAll(async () => {
      for (const provider of ['aws', 'azure', 'gcp'] as const) {
        const account = await make.ok(admin, 'POST', '/cloud/accounts', {
          provider,
          accountId: `${provider}-1`,
          name: `${provider} production`,
          credentialType: provider === 'gcp' ? 'service_account' : 'access_key',
          credentials: credentials[provider],
        });
        ids[provider] = account.account.id;
      }
    });

    const sync = (provider: keyof typeof credentials, syncType = 'all') =>
      run('cloud-sync', 'sync-account', { accountId: ids[provider], syncType });
    const resources = (provider: keyof typeof credentials) =>
      stack.sql<{ resource_id: string; resource_type: string; name: string; status: string; region: string }>(
        `SELECT resource_id, resource_type, name, status, region FROM ${schema}.cloud_resources
         WHERE cloud_account_id = $1 ORDER BY resource_id`,
        [ids[provider]]
      );
    const costTotal = async (provider: keyof typeof credentials) =>
      Number(
        (
          await stack.sql<{ total: string }>(
            `SELECT coalesce(sum(total_cost), 0) AS total FROM ${schema}.cloud_cost_reports WHERE cloud_account_id = $1`,
            [ids[provider]]
          )
        )[0].total
      );

    it('stores AWS inventory, with fallbacks for unnamed items, and totals paged costs', async () => {
      fake.cloud.aws = {
        instances: [
          { InstanceId: 'i-1', Tags: [{ Key: 'Name', Value: 'web' }], State: { Name: 'running' }, LaunchTime: new Date(), Platform: 'windows' },
          { InstanceId: 'i-2' },
        ],
        vpcs: [{ VpcId: 'vpc-1', Tags: [{ Key: 'Name', Value: 'core' }], State: 'available' }, { VpcId: 'vpc-2' }],
        databases: [{ DBInstanceIdentifier: 'db-1', DBInstanceStatus: 'available', Endpoint: { Address: 'x', Port: 5432 } }, {}],
        functions: [{ FunctionArn: 'arn:fn:1', FunctionName: 'resize', State: 'Active' }, { FunctionArn: 'arn:fn:2' }],
        costPages: [
          {
            ResultsByTime: [
              {
                TimePeriod: { Start: '2026-12-01', End: '2026-12-02' },
                Groups: [
                  { Keys: ['EC2'], Metrics: { UnblendedCost: { Amount: '10.5', Unit: 'USD' } } },
                  { Keys: ['S3'], Metrics: { UnblendedCost: { Amount: '0' } } },
                  { Metrics: { UnblendedCost: { Amount: '2' } } },
                ],
              },
              { TimePeriod: { Start: '2026-12-02', End: '2026-12-03' } },
            ],
            NextPageToken: 'more',
          },
          {},
        ],
      };
      const result = await sync('aws');
      expect(result).toMatchObject({ provider: 'aws', resourcesUpdated: 8, costsUpdated: 1, errors: [] });
      expect((await resources('aws')).find((r) => r.resource_id === 'i-1')).toMatchObject({ name: 'web', status: 'running' });
      expect((await resources('aws')).find((r) => r.resource_id === 'i-2')).toMatchObject({ name: 'i-2', status: 'unknown' });
      expect(await costTotal('aws')).toBeCloseTo(12.5);
      // Running it again replaces the day, it does not add to it.
      await sync('aws', 'costs');
      expect(await costTotal('aws')).toBeCloseTo(12.5);
    });

    it('merges Azure VM detail into the resource list and follows billing pages', async () => {
      fake.cloud.azure = {
        resources: [{ id: '/vm/1', type: 'Microsoft.Compute/virtualMachines', name: 'app', location: 'westeurope' }, { id: '/disk/1' }],
        vms: [
          { id: '/vm/1', name: 'app', location: 'westeurope', provisioningState: 'Succeeded', hardwareProfile: { vmSize: 'B2' }, networkProfile: { networkInterfaces: [{ id: 'nic' }] } },
          { id: '/vm/2' },
        ],
        costPages: [
          {
            columns: [{ name: 'Cost' }, { name: 'UsageDate' }, { name: 'ServiceName' }, { name: 'Currency' }],
            rows: [[3, 20261201, 'Compute', 'EUR']],
            nextLink: 'https://management.example.test/q?$skiptoken=2',
          },
          { columns: [{ name: 'PreTaxCost' }, { name: 'UsageDate' }, { name: 'Currency' }], rows: [[4, 20261202, 'EUR']] },
        ],
      };
      const result = await sync('azure');
      expect(result).toMatchObject({ resourcesUpdated: 3, costsUpdated: 2, errors: [] });
      expect((await resources('azure')).map((r) => [r.resource_id, r.status])).toEqual([
        ['/disk/1', 'available'],
        ['/vm/1', 'Succeeded'],
        ['/vm/2', 'unknown'],
      ]);
      expect(await costTotal('azure')).toBeCloseTo(7);
    });

    it.each([
      ['missing columns', { columns: [{ name: 'Cost' }], rows: [[1]] }],
      ['a malformed row', { columns: [{ name: 'Cost' }, { name: 'UsageDate' }, { name: 'Currency' }], rows: [[1, 'x', 'EUR']] }],
      ['a repeating continuation', { columns: [], rows: [], nextLink: 'https://management.example.test/q' }],
    ])('rejects Azure billing with %s', async (_label, page) => {
      fake.cloud.azure.costPages = [page];
      await expect(sync('azure', 'costs')).rejects.toThrow();
    });

    it('treats an empty Azure billing period as no cost', async () => {
      fake.cloud.azure.costPages = [];
      expect(await sync('azure', 'costs')).toMatchObject({ costsUpdated: 0, errors: [] });
    });

    it('stores GCP instances and disks and reads the billing export', async () => {
      fake.cloud.gcp = {
        instances: [
          { id: 11, name: 'worker', status: 'RUNNING', machineType: 'z/m/e2', networkInterfaces: [{ network: 'n/default', accessConfigs: [{ natIP: '1.1.1.1' }] }], disks: [{ source: 'd/boot' }] },
          { id: 12 },
        ],
        disks: [{ id: 21, name: 'boot', status: 'READY', type: 't/pd', users: ['i/worker'] }, { id: 22 }],
        rows: [
          { usage_date: { value: '2026-12-01' }, service_name: 'Compute', total_cost: '5.5', currency: 'USD' },
          { usage_date: { value: '2026-12-02' }, total_cost: 'n/a' },
        ],
      };
      const result = await sync('gcp');
      expect(result).toMatchObject({ resourcesUpdated: 4, costsUpdated: 2, errors: [] });
      expect((await resources('gcp')).find((r) => r.resource_id === '11')).toMatchObject({
        name: 'worker',
        region: 'europe-west1-b',
      });
      expect(await costTotal('gcp')).toBeCloseTo(5.5);
    });

    it.each(['aws', 'azure', 'gcp'] as const)('records a refused %s sync on the account', async (provider) => {
      fake.cloud.broken = true;
      await expect(sync(provider)).rejects.toThrow();
      const [account] = await stack.sql<{ last_sync_status: string; last_sync_error: string }>(
        `SELECT last_sync_status, last_sync_error FROM ${schema}.cloud_accounts WHERE id = $1`,
        [ids[provider]]
      );
      expect(account.last_sync_status).toBe('failed');
      expect(account.last_sync_error).toBeTruthy();
    });

    it('sweeps every due account and carries on past a failure', async () => {
      fake.cloud.broken = true;
      await stack.sql(`UPDATE ${schema}.cloud_accounts SET next_sync_at = NULL`);
      const swept = await run('cloud-sync', 'sync-all', { syncType: 'costs' });
      expect(swept.total).toBe(3);
      expect(swept.results.every((r: { errors: string[] }) => r.errors.length > 0)).toBe(true);
    });

    it('skips a disabled account, fails for a missing one, and queues a sweep per workspace', async () => {
      await stack.sql(`UPDATE ${schema}.cloud_accounts SET sync_enabled = false WHERE id = $1`, [ids.aws]);
      expect(await sync('aws')).toMatchObject({ resourcesUpdated: 0, provider: '' });
      await expect(
        run('cloud-sync', 'sync-account', { accountId: '00000000-0000-4000-8000-000000000000', syncType: 'all' })
      ).rejects.toThrow('Cloud synchronization failed.');
      await expect(run('cloud-sync', 'nonsense', {})).rejects.toThrow('Unknown job name');
      const { scheduleCloudSync } = await import('../../../src/jobs/processors/cloudSync.js');
      expect(await scheduleCloudSync()).toBe(1);
      expect(fake.added[0]).toMatchObject({ name: 'sync-all', data: { tenantSlug: 'acme', syncType: 'all' } });
    });

    it('refuses incomplete credentials before calling a provider', async () => {
      const { encryptCredentials, decryptCredentials } = await import('../../../src/jobs/processors/cloudSync.js');
      for (const provider of ['aws', 'azure', 'gcp'] as const) {
        await stack.sql(
          `UPDATE ${schema}.cloud_accounts SET sync_enabled = true, credentials = $2 WHERE id = $1`,
          [ids[provider], JSON.stringify(encryptCredentials({}))]
        );
        await expect(sync(provider, 'costs')).rejects.toThrow();
      }
      for (const billing of [{}, { billingDataset: 'b;', billingTable: 't' }]) {
        await stack.sql(`UPDATE ${schema}.cloud_accounts SET credentials = $2 WHERE id = $1`, [
          ids.gcp,
          JSON.stringify(encryptCredentials({ projectId: 'demo-project-1', clientEmail: 'a', privateKey: 'k', ...billing })),
        ]);
        await expect(sync('gcp', 'costs')).rejects.toThrow();
      }
      await expect(decryptCredentials('a:b')).rejects.toThrow();
    });
  });
});
