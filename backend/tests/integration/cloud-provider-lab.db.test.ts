import { generateKeyPairSync, randomUUID } from 'node:crypto';
import nock from 'nock';
import { beforeAll, afterAll, afterEach, describe, expect, it, vi } from 'vitest';

// Replace the Azure token issuer only. The real management clients serialize every REST request.
vi.mock('@azure/identity', () => ({
  ClientSecretCredential: class {
    async getToken() {
      return { token: 'synthetic-azure-token', expiresOnTimestamp: Date.now() + 60_000 };
    }
  },
}));
const fixture = vi.hoisted(() => {
  const url = process.env.RELEASE_TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return {
    url,
    run: undefined as
      | undefined
      | ((job: object) => Promise<{ resourcesUpdated: number; costsUpdated: number; errors: string[] }>),
  };
});
vi.mock('bullmq', async (original) => ({
  ...(await original<typeof import('bullmq')>()),
  Worker: class {
    constructor(_queue: string, run: typeof fixture.run) {
      fixture.run = run;
    }
    on() {
      return this;
    }
  },
}));
import { pool } from '../../src/config/database.js';
import { tenantService } from '../../src/services/tenant.js';

const slug = 'cloud-lab-' + randomUUID().slice(0, 8),
  schema = tenantService.getSchemaName(slug);
const start = '2026-12-01',
  end = '2026-12-02';
const subscription = '795ecbb1-2e8b-4c18-adab-8f5c3b805e14';
const gcpProject = 'firelater-lab';
function awsQuery(host: string, action: string, inner: string) {
  return nock('https://' + host)
    .matchHeader('authorization', /AWS4-HMAC-SHA256/)
    .post('/', new RegExp('Action=' + action + '(?:&|$)'))
    .reply(200, '<' + action + 'Response>' + inner + '</' + action + 'Response>', {
      'Content-Type': 'text/xml',
    });
}
function mockAws() {
  awsQuery(
    'ec2.us-east-1.amazonaws.com',
    'DescribeInstances',
    '<reservationSet><item><instancesSet><item><instanceId>i-fixture</instanceId><instanceState><name>running</name></instanceState></item></instancesSet></item></reservationSet>',
  );
  awsQuery('ec2.us-east-1.amazonaws.com', 'DescribeVpcs', '<vpcSet/>');
  awsQuery(
    'rds.us-east-1.amazonaws.com',
    'DescribeDBInstances',
    '<DescribeDBInstancesResult><DBInstances/></DescribeDBInstancesResult>',
  );
  nock('https://lambda.us-east-1.amazonaws.com')
    .get(/\/2015-03-31\/functions/)
    .reply(200, { Functions: [] });
  nock('https://ce.us-east-1.amazonaws.com')
    .post('/')
    .reply(200, {
      ResultsByTime: [
        {
          TimePeriod: { Start: start, End: end },
          Groups: [{ Keys: ['Compute'], Metrics: { UnblendedCost: { Amount: '12.50', Unit: 'USD' } } }],
        },
      ],
    });
}
function mockAzure() {
  const host = nock('https://management.azure.com').matchHeader(
    'authorization',
    'Bearer synthetic-azure-token',
  );
  const vmId =
    '/subscriptions/' +
    subscription +
    '/resourceGroups/lab/providers/Microsoft.Compute/virtualMachines/azure-fixture';
  const vm = {
    id: vmId,
    name: 'azure-fixture',
    type: 'Microsoft.Compute/virtualMachines',
    location: 'eastus',
  };
  host
    .get('/subscriptions/' + subscription + '/resources')
    .query(true)
    .reply(200, { value: [vm] });
  host
    .get('/subscriptions/' + subscription + '/providers/Microsoft.Compute/virtualMachines')
    .query(true)
    .reply(200, { value: [{ ...vm, properties: { provisioningState: 'Succeeded' } }] });
  host
    .post(/\/providers\/Microsoft.CostManagement\/query/i)
    .query(true)
    .reply(200, {
      properties: {
        columns: [
          { name: 'Cost', type: 'Number' },
          { name: 'UsageDate', type: 'Number' },
          { name: 'ServiceName', type: 'String' },
          { name: 'Currency', type: 'String' },
        ],
        rows: [[12.5, 20261201, 'Compute', 'USD']],
      },
    });
}
function mockGcp() {
  const compute = nock('https://compute.googleapis.com');
  compute
    .get(/\/aggregated\/instances/)
    .reply(200, {
      items: { 'zones/us-central1-a': { instances: [{ id: '72', name: 'gcp-fixture', status: 'RUNNING' }] } },
    });
  compute.get(/\/aggregated\/disks/).reply(200, { items: {} });
  nock('https://bigquery.googleapis.com')
    .post(/\/queries/, (body) => body.query.includes('billing_export') && body.queryParameters?.length === 3)
    .reply(200, {
      kind: 'bigquery#queryResponse',
      jobComplete: true,
      jobReference: { projectId: gcpProject, jobId: 'lab1', location: 'US' },
      totalRows: '1',
      schema: {
        fields: [
          { name: 'usage_date', type: 'DATE' },
          { name: 'service_name', type: 'STRING' },
          { name: 'total_cost', type: 'FLOAT' },
          { name: 'currency', type: 'STRING' },
        ],
      },
      rows: [{ f: [{ v: start }, { v: 'Compute' }, { v: '12.50' }, { v: 'USD' }] }],
    });
}

describe.skipIf(!fixture.url)(
  'cloud SDK inventory and billing against simulated provider HTTP responses',
  () => {
    beforeAll(async () => {
      process.env.ENCRYPTION_KEY ||= 'cloud-lab-test-encryption-key-32-bytes';
      nock.disableNetConnect();
      await tenantService.create({
        slug,
        name: 'Cloud lab',
        adminName: 'Operator',
        adminEmail: 'operator@lab.test',
        adminPassword: randomUUID(),
      });
    });
    afterEach(() => nock.cleanAll());
    afterAll(async () => {
      nock.enableNetConnect();
      await tenantService.delete(slug);
      await pool.end();
    });
    it.each(['aws', 'azure', 'gcp'] as const)(
      '%s persists inventory and reconciles a repeated billing snapshot',
      async (provider) => {
        const { cloudAccountService } = await import('../../src/services/cloud.js');
        await import('../../src/jobs/processors/cloudSync.js');
        const key = generateKeyPairSync('rsa', {
          modulusLength: 2048,
          privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
          publicKeyEncoding: { type: 'spki', format: 'pem' },
        }).privateKey;
        const credentials =
          provider === 'aws'
            ? { accessKeyId: 'AKIAFIXTURE', secretAccessKey: 'synthetic-secret', region: 'us-east-1' }
            : provider === 'azure'
              ? {
                  tenantId: subscription,
                  subscriptionId: subscription,
                  clientId: subscription,
                  clientSecret: 'synthetic-secret',
                }
              : {
                  projectId: gcpProject,
                  clientEmail: 'lab@firelater-lab.iam.gserviceaccount.com',
                  privateKey: key,
                  billingDataset: 'fixture',
                  billingTable: 'billing_export',
                };
        if (provider === 'gcp')
          nock('https://oauth2.googleapis.com')
            .post('/token')
            .optionally()
            .reply(200, { access_token: 'lab-access', expires_in: 3600, token_type: 'Bearer' })
            .persist();
        const account = (await cloudAccountService.create(slug, {
          provider,
          accountId: 'fixture-' + provider,
          name: 'Simulated ' + provider,
          credentialType: provider === 'aws' ? 'access_key' : 'service_account',
          credentials,
          syncEnabled: true,
          syncResources: true,
          syncCosts: true,
        })) as { id: string };
        for (let attempt = 0; attempt < 2; attempt++) {
          ({ aws: mockAws, azure: mockAzure, gcp: mockGcp })[provider]();
          const result = await fixture.run!({
            id: 'lab',
            name: 'sync-account',
            data: { accountId: account.id, tenantSlug: slug, syncType: 'all' },
          });
          expect(result.errors, nock.pendingMocks().join(', ')).toEqual([]);
          expect(result.resourcesUpdated).toBe(1);
          expect(result.costsUpdated).toBe(1);
        }
        const resources = await pool.query(
          'SELECT name FROM ' + schema + '.cloud_resources WHERE cloud_account_id=$1',
          [account.id],
        );
        expect(resources.rows.map((row) => row.name)).toEqual([
          { aws: 'i-fixture', azure: 'azure-fixture', gcp: 'gcp-fixture' }[provider],
        ]);
        const costs = await pool.query(
          'SELECT total_cost,currency FROM ' + schema + '.cloud_cost_reports WHERE cloud_account_id=$1',
          [account.id],
        );
        expect(costs.rowCount).toBe(1);
        expect(Number(costs.rows[0].total_cost)).toBe(12.5);
        expect(costs.rows[0].currency).toBe('USD');
      },
    );
  },
);
