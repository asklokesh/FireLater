import { Job, Worker } from 'bullmq';
import { EC2Client, paginateDescribeInstances, paginateDescribeVpcs } from '@aws-sdk/client-ec2';
import { RDSClient, paginateDescribeDBInstances } from '@aws-sdk/client-rds';
import { LambdaClient, paginateListFunctions } from '@aws-sdk/client-lambda';
import { CostExplorerClient, GetCostAndUsageCommand } from '@aws-sdk/client-cost-explorer';
import { ClientSecretCredential } from '@azure/identity';
import { ResourceManagementClient } from '@azure/arm-resources';
import { ComputeManagementClient } from '@azure/arm-compute';
import { CostManagementClient, type QueryDefinition } from '@azure/arm-costmanagement';
import { InstancesClient, DisksClient } from '@google-cloud/compute';
import crypto from 'crypto';
import { config } from '../../config/index.js';
import { queueConnection as connection } from '../../config/queue-connection.js';
import { pool } from '../../config/database.js';
import { cacheService } from '../../utils/cache.js';
import { logger } from '../../utils/logger.js';
import { captureJobFailure } from '../../lib/jobErrors.js';
import { tenantService } from '../../services/tenant.js';
import { emitCacheEvent } from '../../services/cache-events.js';

// Redis connection for worker

// ============================================
// JOB DATA TYPES
// ============================================

export interface SyncCloudAccountJobData {
  accountId: string;
  tenantSlug: string;
  syncType: 'resources' | 'costs' | 'all';
}

export interface SyncAllAccountsJobData {
  tenantSlug: string;
  syncType: 'resources' | 'costs' | 'all';
}

export interface CloudSyncResult {
  accountId: string;
  provider: string;
  resourcesUpdated: number;
  costsUpdated: number;
  errors: string[];
}

// ============================================
// CLOUD PROVIDER SYNC
// ============================================

interface CloudResource {
  resourceId: string;
  resourceType: string;
  name: string;
  region: string;
  status: string;
  metadata: Record<string, unknown>;
}

interface CloudCost {
  resourceId?: string;
  serviceName: string;
  cost: number;
  currency: string;
  periodStart: Date;
  periodEnd: Date;
}

// ============================================
// AWS SYNC IMPLEMENTATION
// ============================================

interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  assumeRoleArn?: string;
  sessionToken?: string;
}

async function syncAwsResources(credentials: Record<string, unknown>): Promise<CloudResource[]> {
  const awsCreds = credentials as unknown as AwsCredentials;

  if (!awsCreds.accessKeyId || !awsCreds.secretAccessKey) {
    throw new Error('Required AWS credentials are missing.');
  }

  const resources: CloudResource[] = [];
  const clientConfig = {
    region: awsCreds.region || 'us-east-1',
    credentials: {
      accessKeyId: awsCreds.accessKeyId,
      secretAccessKey: awsCreds.secretAccessKey,
      sessionToken: awsCreds.sessionToken,
    },
  };

  try {
    // Sync EC2 Instances
    const ec2Client = new EC2Client(clientConfig);
    for await (const ec2Response of paginateDescribeInstances({ client: ec2Client, stopOnSameToken: true }, {})) {
      for (const reservation of ec2Response.Reservations || []) {
        for (const instance of reservation.Instances || []) {
          const nameTag = instance.Tags?.find(t => t.Key === 'Name');
          resources.push({
            resourceId: instance.InstanceId || '',
            resourceType: 'ec2:instance',
            name: nameTag?.Value || instance.InstanceId || 'Unnamed Instance',
            region: awsCreds.region || 'us-east-1',
            status: instance.State?.Name || 'unknown',
            metadata: {
              instanceType: instance.InstanceType,
              platform: instance.Platform || 'linux',
              privateIp: instance.PrivateIpAddress,
              publicIp: instance.PublicIpAddress,
              vpcId: instance.VpcId,
              launchTime: instance.LaunchTime?.toISOString(),
              tags: instance.Tags?.reduce((acc, t) => ({ ...acc, [t.Key || '']: t.Value }), {}),
            },
          });
        }
      }
    }

    // Sync VPCs
    for await (const vpcResponse of paginateDescribeVpcs({ client: ec2Client, stopOnSameToken: true }, {})) {
      for (const vpc of vpcResponse.Vpcs || []) {
        const nameTag = vpc.Tags?.find(t => t.Key === 'Name');
        resources.push({
          resourceId: vpc.VpcId || '',
          resourceType: 'ec2:vpc',
          name: nameTag?.Value || vpc.VpcId || 'Unnamed VPC',
          region: awsCreds.region || 'us-east-1',
          status: vpc.State || 'unknown',
          metadata: {
            cidrBlock: vpc.CidrBlock,
            isDefault: vpc.IsDefault,
            tags: vpc.Tags?.reduce((acc, t) => ({ ...acc, [t.Key || '']: t.Value }), {}),
          },
        });
      }
    }

    // Sync RDS Instances
    const rdsClient = new RDSClient(clientConfig);
    for await (const rdsResponse of paginateDescribeDBInstances({ client: rdsClient, stopOnSameToken: true }, {})) {
      for (const db of rdsResponse.DBInstances || []) {
        resources.push({
          resourceId: db.DBInstanceIdentifier || '',
          resourceType: 'rds:instance',
          name: db.DBInstanceIdentifier || 'Unnamed Database',
          region: awsCreds.region || 'us-east-1',
          status: db.DBInstanceStatus || 'unknown',
          metadata: {
            engine: db.Engine,
            engineVersion: db.EngineVersion,
            instanceClass: db.DBInstanceClass,
            allocatedStorage: db.AllocatedStorage,
            multiAz: db.MultiAZ,
            endpoint: db.Endpoint?.Address,
            port: db.Endpoint?.Port,
          },
        });
      }
    }

    // Sync Lambda Functions
    const lambdaClient = new LambdaClient(clientConfig);
    for await (const lambdaResponse of paginateListFunctions({ client: lambdaClient, stopOnSameToken: true }, {})) {
      for (const fn of lambdaResponse.Functions || []) {
        resources.push({
          resourceId: fn.FunctionArn || '',
          resourceType: 'lambda:function',
          name: fn.FunctionName || 'Unnamed Function',
          region: awsCreds.region || 'us-east-1',
          status: fn.State || 'Active',
          metadata: {
            runtime: fn.Runtime,
            handler: fn.Handler,
            memorySize: fn.MemorySize,
            timeout: fn.Timeout,
            lastModified: fn.LastModified,
            codeSize: fn.CodeSize,
          },
        });
      }
    }

    logger.info({ resourceCount: resources.length }, 'AWS resources synced successfully');
  } catch (error) {
    logger.error({ errorType: error instanceof Error ? error.name : 'Error' }, 'Failed to sync AWS resources');
    throw error;
  }

  return resources;
}

async function syncAwsCosts(credentials: Record<string, unknown>): Promise<CloudCost[]> {
  const awsCreds = credentials as unknown as AwsCredentials;

  if (!awsCreds.accessKeyId || !awsCreds.secretAccessKey) {
    throw new Error('Required AWS credentials are missing.');
  }

  const costs: CloudCost[] = [];

  try {
    const costClient = new CostExplorerClient({
      region: 'us-east-1', // Cost Explorer is only available in us-east-1
      credentials: {
        accessKeyId: awsCreds.accessKeyId,
        secretAccessKey: awsCreds.secretAccessKey,
        sessionToken: awsCreds.sessionToken,
      },
    });

    // Get costs for the last 30 days
    const endDate = new Date();
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - 30);

    let nextPageToken: string | undefined;
    do {
      const costResponse = await costClient.send(new GetCostAndUsageCommand({
        NextPageToken: nextPageToken,
        TimePeriod: {
          Start: startDate.toISOString().split('T')[0],
          End: endDate.toISOString().split('T')[0],
        },
        Granularity: 'DAILY',
        Metrics: ['UnblendedCost'],
        GroupBy: [{ Type: 'DIMENSION', Key: 'SERVICE' }],
      }));

      for (const result of costResponse.ResultsByTime || []) {
        for (const group of result.Groups || []) {
          const serviceName = group.Keys?.[0] || 'Unknown Service';
          const amount = parseFloat(group.Metrics?.UnblendedCost?.Amount || '0');

          if (Number.isFinite(amount) && amount !== 0) {
            costs.push({
              serviceName,
              cost: amount,
              currency: group.Metrics?.UnblendedCost?.Unit || 'USD',
              periodStart: new Date(result.TimePeriod?.Start || ''),
              periodEnd: new Date(result.TimePeriod?.End || ''),
            });
          }
        }
      }
      nextPageToken = costResponse.NextPageToken;
    } while (nextPageToken);

    logger.info({ costEntries: costs.length }, 'AWS costs synced successfully');
  } catch (error) {
    logger.error({ errorType: error instanceof Error ? error.name : 'Error' }, 'Failed to sync AWS costs');
    throw error;
  }

  return costs;
}

// ============================================
// AZURE SYNC IMPLEMENTATION
// ============================================

interface AzureCredentials {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  subscriptionId: string;
}

async function syncAzureResources(credentials: Record<string, unknown>): Promise<CloudResource[]> {
  const azureCreds = credentials as unknown as AzureCredentials;

  if (!azureCreds.tenantId || !azureCreds.clientId || !azureCreds.clientSecret || !azureCreds.subscriptionId) {
    throw new Error('Required Azure credentials are missing.');
  }

  const resources: CloudResource[] = [];

  try {
    const credential = new ClientSecretCredential(
      azureCreds.tenantId,
      azureCreds.clientId,
      azureCreds.clientSecret
    );

    // Sync all Azure resources
    const resourceClient = new ResourceManagementClient(credential, azureCreds.subscriptionId);
    const resourceIterator = resourceClient.resources.list();

    for await (const resource of resourceIterator) {
      resources.push({
        resourceId: resource.id || '',
        resourceType: resource.type || 'unknown',
        name: resource.name || 'Unnamed Resource',
        region: resource.location || 'unknown',
        status: 'available',
        metadata: {
          kind: resource.kind,
          sku: resource.sku,
          plan: resource.plan,
          tags: resource.tags,
          managedBy: resource.managedBy,
        },
      });
    }

    // Sync VMs with detailed info
    const computeClient = new ComputeManagementClient(credential, azureCreds.subscriptionId);
    const vmIterator = computeClient.virtualMachines.listAll();

    for await (const vm of vmIterator) {
      // Find and update the existing VM resource with more details
      const existingIdx = resources.findIndex(r => r.resourceId === vm.id);
      const vmResource: CloudResource = {
        resourceId: vm.id || '',
        resourceType: 'Microsoft.Compute/virtualMachines',
        name: vm.name || 'Unnamed VM',
        region: vm.location || 'unknown',
        status: vm.provisioningState || 'unknown',
        metadata: {
          vmSize: vm.hardwareProfile?.vmSize,
          osType: vm.storageProfile?.osDisk?.osType,
          osDiskSize: vm.storageProfile?.osDisk?.diskSizeGB,
          imageReference: vm.storageProfile?.imageReference,
          networkInterfaces: vm.networkProfile?.networkInterfaces?.map(nic => nic.id),
          availabilitySet: vm.availabilitySet?.id,
          zones: vm.zones,
          tags: vm.tags,
        },
      };

      if (existingIdx >= 0) {
        resources[existingIdx] = vmResource;
      } else {
        resources.push(vmResource);
      }
    }

    logger.info({ resourceCount: resources.length }, 'Azure resources synced successfully');
  } catch (error) {
    logger.error({ errorType: error instanceof Error ? error.name : 'Error' }, 'Failed to sync Azure resources');
    throw error;
  }

  return resources;
}

async function syncAzureCosts(credentials: Record<string, unknown>): Promise<CloudCost[]> {
  const azureCreds = credentials as unknown as AzureCredentials;

  if (!azureCreds.tenantId || !azureCreds.clientId || !azureCreds.clientSecret || !azureCreds.subscriptionId) {
    throw new Error('Required Azure credentials are missing.');
  }

  const costs: CloudCost[] = [];

  try {
    const credential = new ClientSecretCredential(
      azureCreds.tenantId,
      azureCreds.clientId,
      azureCreds.clientSecret
    );

    let skipToken: string | null = null;
    const costClient = new CostManagementClient(credential, {
      additionalPolicies: [{
        position: 'perCall',
        policy: {
          name: 'costQueryContinuation',
          sendRequest(request, next) {
            if (skipToken) {
              const url = new URL(request.url);
              url.searchParams.set('$skiptoken', skipToken);
              request.url = url.toString();
            }
            return next(request);
          },
        },
      }],
    });
    const scope = `/subscriptions/${azureCreds.subscriptionId}`;

    // Get costs for the last 30 days
    const endDate = new Date();
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - 30);

    const definition: QueryDefinition = {
      type: 'ActualCost',
      timeframe: 'Custom',
      timePeriod: {
        from: startDate,
        to: endDate,
      },
      dataset: {
        granularity: 'Daily',
        aggregation: {
          totalCost: {
            name: 'Cost',
            function: 'Sum',
          },
        },
        grouping: [
          {
            type: 'Dimension',
            name: 'ServiceName',
          },
        ],
      },
    };
    do {
      const page = await costClient.query.usage(scope, definition);
      if (!page) break; // Azure returns HTTP 204 when the billing period contains no usage.
      const columns = page.columns?.map(column => column.name?.toLowerCase()) ?? [];
      const amountIndex = columns.findIndex(column => column === 'cost' || column === 'pretaxcost' || column === 'totalcost');
      const dateIndex = columns.indexOf('usagedate');
      const currencyIndex = columns.indexOf('currency');
      const serviceIndex = columns.indexOf('servicename');
      for (const row of page.rows ?? []) {
        if (amountIndex < 0 || dateIndex < 0 || currencyIndex < 0) throw new Error('Unexpected Azure billing columns.');
        const date = String(row[dateIndex]);
        const amount = Number(row[amountIndex]);
        const currency = String(row[currencyIndex]);
        if (!/^\d{8}$/.test(date) || !Number.isFinite(amount) || !/^[A-Z]{3}$/.test(currency)) throw new Error('Invalid Azure billing row.');
        const periodStart = new Date(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6)));
        costs.push({
          serviceName: String(row[serviceIndex] ?? 'Unknown Service'),
          cost: amount, currency, periodStart,
          periodEnd: new Date(periodStart.getTime() + 86_400_000),
        });
      }
      const nextToken = page.nextLink ? new URL(page.nextLink).searchParams.get('$skiptoken') : null;
      if (page.nextLink && (!nextToken || nextToken === skipToken)) throw new Error('Invalid Azure billing continuation.');
      skipToken = nextToken;
    } while (skipToken);

    logger.info({ costEntries: costs.length }, 'Azure costs synced successfully');
  } catch (error) {
    logger.error({ errorType: error instanceof Error ? error.name : 'Error' }, 'Failed to sync Azure costs');
    throw error;
  }

  return costs;
}

// ============================================
// GCP SYNC IMPLEMENTATION
// ============================================

interface GcpCredentials {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

async function syncGcpResources(credentials: Record<string, unknown>): Promise<CloudResource[]> {
  const gcpCreds = credentials as unknown as GcpCredentials;

  if (!gcpCreds.projectId || !gcpCreds.clientEmail || !gcpCreds.privateKey) {
    throw new Error('Required GCP credentials are missing.');
  }

  const resources: CloudResource[] = [];

  try {
    const authOptions = {
      projectId: gcpCreds.projectId,
      credentials: {
        client_email: gcpCreds.clientEmail,
        private_key: gcpCreds.privateKey.replace(/\\n/g, '\n'),
      },
    };

    // Sync Compute Engine instances
    const instancesClient = new InstancesClient(authOptions);
    const aggListRequest = instancesClient.aggregatedListAsync({
      project: gcpCreds.projectId,
    });

    for await (const [zone, instancesObject] of aggListRequest) {
      const instances = instancesObject.instances || [];
      for (const instance of instances) {
        resources.push({
          resourceId: String(instance.id) || '',
          resourceType: 'compute:instance',
          name: instance.name || 'Unnamed Instance',
          region: zone.replace(/^zones\//, ''),
          status: instance.status || 'UNKNOWN',
          metadata: {
            machineType: instance.machineType?.split('/').pop(),
            zone: zone,
            networkInterfaces: instance.networkInterfaces?.map(ni => ({
              network: ni.network?.split('/').pop(),
              internalIp: ni.networkIP,
              externalIp: ni.accessConfigs?.[0]?.natIP,
            })),
            disks: instance.disks?.map(d => ({
              name: d.source?.split('/').pop(),
              sizeGb: d.diskSizeGb,
              type: d.type,
            })),
            labels: instance.labels,
            creationTimestamp: instance.creationTimestamp,
          },
        });
      }
    }

    // Sync Persistent Disks
    const disksClient = new DisksClient(authOptions);
    const diskAggListRequest = disksClient.aggregatedListAsync({
      project: gcpCreds.projectId,
    });

    for await (const [zone, disksObject] of diskAggListRequest) {
      const disks = disksObject.disks || [];
      for (const disk of disks) {
        resources.push({
          resourceId: String(disk.id) || '',
          resourceType: 'compute:disk',
          name: disk.name || 'Unnamed Disk',
          region: zone.replace(/^zones\//, ''),
          status: disk.status || 'UNKNOWN',
          metadata: {
            sizeGb: disk.sizeGb,
            type: disk.type?.split('/').pop(),
            sourceImage: disk.sourceImage?.split('/').pop(),
            users: disk.users?.map(u => u.split('/').pop()),
            labels: disk.labels,
            creationTimestamp: disk.creationTimestamp,
          },
        });
      }
    }

    logger.info({ resourceCount: resources.length }, 'GCP resources synced successfully');
  } catch (error) {
    logger.error({ errorType: error instanceof Error ? error.name : 'Error' }, 'Failed to sync GCP resources');
    throw error;
  }

  return resources;
}

interface GcpCredentialsExtended extends GcpCredentials {
  billingAccountId?: string;
  billingDataset?: string;
  billingTable?: string;
}

async function syncGcpCosts(credentials: Record<string, unknown>): Promise<CloudCost[]> {
  const gcpCreds = credentials as unknown as GcpCredentialsExtended;

  if (!gcpCreds.projectId || !gcpCreds.clientEmail || !gcpCreds.privateKey) {
    throw new Error('Required GCP credentials are missing.');
  }

  if (!gcpCreds.billingDataset || !gcpCreds.billingTable) {
    throw new Error('Configure a BigQuery billing export to synchronize GCP costs.');
  }
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(gcpCreds.projectId)
    || !/^[A-Za-z0-9_]{1,1024}$/.test(gcpCreds.billingDataset)
    || !/^[A-Za-z0-9_-]{1,1024}$/.test(gcpCreds.billingTable)) {
    throw new Error('Invalid BigQuery billing export identifier.');
  }

  const costs: CloudCost[] = [];

  try {
    // Dynamic import for BigQuery to avoid requiring it when not used
    const { BigQuery } = await import('@google-cloud/bigquery');

    const bigquery = new BigQuery({
      projectId: gcpCreds.projectId,
      credentials: {
        client_email: gcpCreds.clientEmail,
        private_key: gcpCreds.privateKey.replace(/\\n/g, '\n'),
      },
    });

    // Get costs for the last 30 days
    const endDate = new Date();
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - 30);

    const query = `
      SELECT
        DATE(usage_start_time) as usage_date,
        service.description as service_name,
        SUM(cost + IFNULL((SELECT SUM(credit.amount) FROM UNNEST(credits) credit), 0)) as total_cost,
        currency
      FROM \`${gcpCreds.projectId}.${gcpCreds.billingDataset}.${gcpCreds.billingTable}\`
      WHERE project.id = @project AND DATE(usage_start_time) >= DATE(@start)
        AND DATE(usage_start_time) < DATE(@end)
      GROUP BY usage_date, service_name, currency
      ORDER BY usage_date DESC, total_cost DESC
    `;

    const [rows] = await bigquery.query({ query, params: {
      project: gcpCreds.projectId, start: startDate.toISOString().slice(0, 10), end: endDate.toISOString().slice(0, 10),
    } });

    for (const row of rows) {
      const periodDate = new Date(row.usage_date.value);
      const periodEnd = new Date(periodDate);
      periodEnd.setDate(periodEnd.getDate() + 1);

      costs.push({
        serviceName: row.service_name || 'Unknown Service',
        cost: parseFloat(row.total_cost) || 0,
        currency: row.currency || 'USD',
        periodStart: periodDate,
        periodEnd,
      });
    }

    logger.info({ costEntries: costs.length }, 'GCP costs synced successfully');
  } catch (error) {
    logger.error({ errorType: error instanceof Error ? error.name : 'Error' }, 'Failed to sync GCP costs');
    throw error;
  }

  return costs;
}

// ============================================
// SYNC FUNCTIONS
// ============================================

async function getCloudAccount(schema: string, accountId: string): Promise<{
  id: string;
  provider: string;
  credentials: unknown;
  sync_enabled: boolean;
  sync_resources: boolean;
  sync_costs: boolean;
  status: string;
} | null> {
  const result = await pool.query(`
    SELECT id, provider, credentials, sync_enabled, sync_resources, sync_costs, status
    FROM ${schema}.cloud_accounts
    WHERE id = $1
  `, [accountId]);

  return result.rows[0] || null;
}

// Encryption algorithm for cloud credentials
const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 16;
const _AUTH_TAG_LENGTH = 16; // Used for documentation - auth tag is extracted from ciphertext

function getEncryptionKey(): Buffer | null {
  const key = config.encryption?.key;
  if (!key) {
    return null;
  }
  // Key should be 32 bytes for AES-256
  return crypto.createHash('sha256').update(key).digest();
}

function encryptCredentials(credentials: Record<string, unknown>): string {
  const key = getEncryptionKey();
  if (!key) {
    throw new Error('ENCRYPTION_KEY is required to store cloud credentials.');
  }

  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  const plaintext = JSON.stringify(credentials);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  // Format: iv:authTag:encrypted (all base64)
  return `${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

async function decryptCredentials(input: unknown): Promise<Record<string, unknown>> {
  if (input === null || input === undefined || input === '') return {};
  // Older development workspaces stored the credential object directly in JSONB.
  if (typeof input === 'object' && !Array.isArray(input)) return input as Record<string, unknown>;
  if (typeof input !== 'string') throw new Error('Invalid cloud credential format');
  if (input.trimStart().startsWith('{')) {
    const legacy: unknown = JSON.parse(input);
    if (legacy && typeof legacy === 'object' && !Array.isArray(legacy)) return legacy as Record<string, unknown>;
    throw new Error('Invalid cloud credential format');
  }
  const encrypted = input;
  const key = getEncryptionKey();
  if (!key) {
    logger.error('ENCRYPTION_KEY not set but credentials appear to be encrypted');
    throw new Error('ENCRYPTION_KEY environment variable is required for encrypted credentials');
  }

  try {
    const parts = encrypted.split(':');
    if (parts.length !== 3) {
      throw new Error('Invalid encrypted credential format');
    }

    const iv = Buffer.from(parts[0], 'base64');
    const authTag = Buffer.from(parts[1], 'base64');
    const encryptedData = Buffer.from(parts[2], 'base64');

    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([decipher.update(encryptedData), decipher.final()]);
    return JSON.parse(decrypted.toString('utf8'));
  } catch (error) {
    logger.error({ error }, 'Failed to decrypt credentials');
    throw new Error('Failed to decrypt cloud credentials');
  }
}

// Export for use by cloud service
export { encryptCredentials, decryptCredentials };

async function updateResources(
  schema: string,
  accountId: string,
  resources: CloudResource[]
): Promise<number> {
  let updated = 0;

  for (const resource of resources) {
    await pool.query(`
      INSERT INTO ${schema}.cloud_resources (
        cloud_account_id, resource_id, resource_type, name, region, status, metadata
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (cloud_account_id, resource_id) DO UPDATE SET
        resource_type = EXCLUDED.resource_type,
        name = EXCLUDED.name,
        region = EXCLUDED.region,
        status = EXCLUDED.status,
        metadata = EXCLUDED.metadata,
        last_seen = NOW(), updated_at = NOW()
    `, [
      accountId,
      resource.resourceId,
      resource.resourceType,
      resource.name,
      resource.region,
      resource.status,
      JSON.stringify(resource.metadata),
    ]);
    updated++;
  }

  return updated;
}

async function updateCosts(
  schema: string,
  accountId: string,
  costs: CloudCost[]
): Promise<number> {
  if (!costs.length) return 0;
  const periods = new Map<string, { start: Date; end: Date; currency: string; total: number; services: Record<string, number> }>();
  for (const cost of costs) {
    const key = [cost.periodStart.toISOString(), cost.periodEnd.toISOString(), cost.currency].join('|');
    const period = periods.get(key) ?? { start: cost.periodStart, end: cost.periodEnd, currency: cost.currency, total: 0, services: Object.create(null) };
    period.total += cost.cost;
    period.services[cost.serviceName] = (period.services[cost.serviceName] ?? 0) + cost.cost;
    periods.set(key, period);
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Account-wide rows have NULL application_id, which does not conflict in the historical unique index.
    // Serialize replacement of each daily provider snapshot so retries never double-count a period.
    await client.query(`SELECT id FROM ${schema}.cloud_accounts WHERE id = $1 FOR UPDATE`, [accountId]);
    for (const period of periods.values()) {
      const range = [accountId, period.start, period.end, period.currency];
      await client.query(`DELETE FROM ${schema}.cloud_cost_reports WHERE cloud_account_id = $1
        AND period_start = $2 AND period_end = $3 AND currency = $4 AND period_type = 'daily'
        AND application_id IS NULL AND environment_id IS NULL`, range);
      await client.query(`INSERT INTO ${schema}.cloud_cost_reports
        (cloud_account_id, period_start, period_end, currency, period_type, total_cost, cost_by_service)
        VALUES ($1, $2, $3, $4, 'daily', $5, $6)`, [...range, period.total, JSON.stringify(period.services)]);
    }
    await client.query('COMMIT');
    return periods.size;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function markSyncComplete(schema: string, accountId: string): Promise<void> {
  await pool.query(`
    UPDATE ${schema}.cloud_accounts
    SET last_sync_at = NOW(), last_sync_status = 'success', last_sync_error = NULL, next_sync_at = NOW() + sync_interval * INTERVAL '1 second'
    WHERE id = $1
  `, [accountId]);
}

async function markSyncFailed(schema: string, accountId: string, error: string): Promise<void> {
  await pool.query(`
    UPDATE ${schema}.cloud_accounts
    SET last_sync_at = NOW(), last_sync_status = 'failed', last_sync_error = $2, next_sync_at = NOW() + sync_interval * INTERVAL '1 second'
    WHERE id = $1
  `, [accountId, error]);
}

// ============================================
// JOB PROCESSORS
// ============================================

async function processSyncCloudAccount(job: Job<SyncCloudAccountJobData>): Promise<CloudSyncResult> {
  const { accountId, tenantSlug, syncType } = job.data;
  const schema = tenantService.getSchemaName(tenantSlug);

  logger.info({ jobId: job.id, accountId, syncType, attemptNumber: job.attemptsMade }, 'Syncing cloud account');

  const result: CloudSyncResult = {
    accountId,
    provider: '',
    resourcesUpdated: 0,
    costsUpdated: 0,
    errors: [],
  };

  try {
    const account = await getCloudAccount(schema, accountId);
    if (!account) {
      throw new Error(`Cloud account not found: ${accountId}`);
    }

    if (account.status !== 'active' || !account.sync_enabled) {
      logger.info({ accountId }, 'Cloud account is not active, skipping sync');
      return result;
    }

    result.provider = account.provider;
    const credentials = await decryptCredentials(account.credentials);

    // Sync resources
    if (account.sync_resources && (syncType === 'resources' || syncType === 'all')) {
      let resources: CloudResource[] = [];

      try {
        switch (account.provider) {
          case 'aws':
            resources = await syncAwsResources(credentials);
            break;
          case 'azure':
            resources = await syncAzureResources(credentials);
            break;
          case 'gcp':
            resources = await syncGcpResources(credentials);
            break;
        }

        result.resourcesUpdated = await updateResources(schema, accountId, resources);
      } catch (error) {
        result.errors.push('Resource synchronization failed. Check the configured provider and permissions.');
        logger.error({ errorType: error instanceof Error ? error.name : 'Error', accountId, provider: account.provider }, 'Resource sync error');
        // Don't throw - allow cost sync to proceed
      }
    }

    // Sync costs
    if (account.sync_costs && (syncType === 'costs' || syncType === 'all')) {
      let costs: CloudCost[] = [];

      try {
        switch (account.provider) {
          case 'aws':
            costs = await syncAwsCosts(credentials);
            break;
          case 'azure':
            costs = await syncAzureCosts(credentials);
            break;
          case 'gcp':
            costs = await syncGcpCosts(credentials);
            break;
        }

        result.costsUpdated = await updateCosts(schema, accountId, costs);
      } catch (error) {
        result.errors.push('Cost synchronization failed. Check billing access and configuration.');
        logger.error({ errorType: error instanceof Error ? error.name : 'Error', accountId, provider: account.provider }, 'Cost sync error');
        // Don't throw - mark partial success
      }
    }

    if (!result.errors.length) await markSyncComplete(schema, accountId);
    else await markSyncFailed(schema, accountId, 'Some provider data could not be synchronized.');

    logger.info(
      { jobId: job.id, accountId, resourcesUpdated: result.resourcesUpdated, costsUpdated: result.costsUpdated, errorCount: result.errors.length },
      'Cloud account sync completed'
    );

    // If both resource and cost sync failed, throw to trigger retry
    if (result.resourcesUpdated === 0 && result.costsUpdated === 0 && result.errors.length > 0) {
      throw new Error(`Complete sync failure: ${result.errors.join('; ')}`);
    }
  } catch (error) {
    await markSyncFailed(schema, accountId, 'Cloud synchronization failed. Check the configured credentials and provider permissions.');
    logger.error({ errorType: error instanceof Error ? error.name : 'Error', accountId }, 'Cloud account sync failed');
    throw new Error('Cloud synchronization failed.');
  } finally {
    await cacheService.invalidateTenant(tenantSlug, 'cloud');
    await emitCacheEvent({ tenant: tenantSlug, entity: 'cloudCost', action: 'update' });
  }

  return result;
}

async function processSyncAllAccounts(
  job: Job<SyncAllAccountsJobData>
): Promise<{ total: number; results: CloudSyncResult[] }> {
  const { tenantSlug, syncType } = job.data;
  const schema = tenantService.getSchemaName(tenantSlug);

  logger.info({ jobId: job.id, tenantSlug, syncType }, 'Syncing all cloud accounts');

  const accountsResult = await pool.query(`
    SELECT id FROM ${schema}.cloud_accounts WHERE status = 'active' AND sync_enabled AND (next_sync_at IS NULL OR next_sync_at <= NOW())
  `);

  const results: CloudSyncResult[] = [];

  for (let i = 0; i < accountsResult.rows.length; i++) {
    const account = accountsResult.rows[i];

    const syncJob = {
      data: {
        accountId: account.id,
        tenantSlug,
        syncType,
      },
    } as Job<SyncCloudAccountJobData>;

    try {
      results.push(await processSyncCloudAccount(syncJob));
    } catch {
      // The account failure was recorded above. Continue the sweep for other accounts.
      results.push({ accountId: account.id, provider: '', resourcesUpdated: 0, costsUpdated: 0, errors: ['Cloud synchronization failed.'] });
    }

    await job.updateProgress(((i + 1) / accountsResult.rows.length) * 100);
  }

  logger.info(
    { jobId: job.id, total: results.length },
    'Completed syncing all cloud accounts'
  );

  return { total: results.length, results };
}

// ============================================
// WORKER
// ============================================

export const cloudSyncWorker = new Worker<SyncCloudAccountJobData | SyncAllAccountsJobData>(
  'cloud-sync',
  async (job) => {
    if (job.name === 'sync-account') {
      return processSyncCloudAccount(job as Job<SyncCloudAccountJobData>);
    } else if (job.name === 'sync-all') {
      return processSyncAllAccounts(job as Job<SyncAllAccountsJobData>);
    }
    throw new Error(`Unknown job name: ${job.name}`);
  },
  {
    connection,
    concurrency: 2,
    limiter: {
      max: 5,
      duration: 60000,
    },
  }
);

cloudSyncWorker.on('completed', (job) => {
  logger.debug({ jobId: job.id, jobName: job.name }, 'Cloud sync job completed');
});

cloudSyncWorker.on('failed', (job, err) => {
  captureJobFailure('job.cloudSync', job, err);
  logger.error({ jobId: job?.id, jobName: job?.name, err }, 'Cloud sync job failed');
});

// ============================================
// SCHEDULER
// ============================================

export async function scheduleCloudSync(): Promise<number> {
  const { cloudSyncQueue } = await import('../queues.js');

  // Get all active tenants
  const tenantsResult = await pool.query(`
    SELECT slug FROM tenants WHERE status = 'active'
  `);

  let queuedCount = 0;

  for (const tenant of tenantsResult.rows) {
    await cloudSyncQueue.add(
      'sync-all',
      {
        tenantSlug: tenant.slug,
        syncType: 'all',
      },
      {
        jobId: `cloud-sync-${tenant.slug}-${Math.floor(Date.now() / 300000)}`,
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 5000, // Start with 5 seconds for external API calls
        },
        removeOnComplete: { count: 50 },
        removeOnFail: { count: 200 },
      }
    );
    queuedCount++;
  }

  logger.info({ count: queuedCount }, 'Scheduled cloud sync jobs');

  return queuedCount;
}
