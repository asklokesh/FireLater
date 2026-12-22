import { Job, Worker } from 'bullmq';
import { queueConnection as connection } from '../../config/queue-connection.js';
import { pool } from '../../config/database.js';
import { logger } from '../../utils/logger.js';
import { captureJobFailure } from '../../lib/jobErrors.js';
import { healthScoreService } from '../../services/health.js';
import { tenantService } from '../../services/tenant.js';

// Redis connection for worker

// ============================================
// JOB DATA TYPES
// ============================================

export interface CalculateHealthScoreJobData {
  applicationId: string;
  tenantSlug: string;
}

export interface CalculateAllHealthScoresJobData {
  tenantSlug: string;
}

export interface HealthScoreResult {
  applicationId: string;
  overallScore: number;
  issueScore: number;
  changeScore: number;
  slaScore: number;
  uptimeScore: number;
  trend: 'improving' | 'stable' | 'declining';
}

// ============================================
// HEALTH SCORE CALCULATION LOGIC
// ============================================

async function calculateHealthScore(tenantSlug: string, applicationId: string): Promise<HealthScoreResult> {
  const row = await healthScoreService.calculateForApplication(tenantSlug, applicationId, 'scheduler') as Record<string, unknown>;
  return {
    applicationId,
    overallScore: Number(row.overall_score),
    issueScore: Number(row.issue_score),
    changeScore: Number(row.change_score),
    slaScore: Number(row.sla_score),
    uptimeScore: Number(row.uptime_score),
    trend: row.trend as HealthScoreResult['trend'],
  };
}

// ============================================
// JOB PROCESSORS
// ============================================

async function processCalculateHealthScore(job: Job<CalculateHealthScoreJobData>): Promise<HealthScoreResult> {
  const { applicationId, tenantSlug } = job.data;

  logger.info({ jobId: job.id, applicationId, tenantSlug }, 'Calculating health score for application');

  const result = await calculateHealthScore(tenantSlug, applicationId);

  logger.info({ jobId: job.id, applicationId, score: result.overallScore }, 'Health score calculated');

  return result;
}

async function processCalculateAllHealthScores(
  job: Job<CalculateAllHealthScoresJobData>
): Promise<{ processed: number; results: HealthScoreResult[] }> {
  const { tenantSlug } = job.data;
  const schema = tenantService.getSchemaName(tenantSlug);

  logger.info({ jobId: job.id, tenantSlug }, 'Calculating health scores for all applications');

  // Get all active applications
  const appsResult = await pool.query(`
    SELECT id FROM ${schema}.applications WHERE status = 'active'
  `);

  const results: HealthScoreResult[] = [];

  for (const app of appsResult.rows) {
    try {
      const result = await calculateHealthScore(tenantSlug, app.id);
      results.push(result);
      await job.updateProgress((results.length / appsResult.rows.length) * 100);
    } catch (error) {
      logger.error({ err: error, applicationId: app.id }, 'Failed to calculate health score');
    }
  }

  logger.info({ jobId: job.id, processed: results.length }, 'Completed health score calculation for all apps');

  return { processed: results.length, results };
}

// ============================================
// WORKER
// ============================================

export const healthScoreWorker = new Worker<CalculateHealthScoreJobData | CalculateAllHealthScoresJobData>(
  'health-scores',
  async (job) => {
    if (job.name === 'calculate-single') {
      return processCalculateHealthScore(job as Job<CalculateHealthScoreJobData>);
    } else if (job.name === 'calculate-all') {
      return processCalculateAllHealthScores(job as Job<CalculateAllHealthScoresJobData>);
    }
    throw new Error(`Unknown job name: ${job.name}`);
  },
  {
    connection,
    concurrency: 2,
    limiter: {
      max: 20,
      duration: 60000,
    },
  }
);

healthScoreWorker.on('completed', (job) => {
  logger.debug({ jobId: job.id, jobName: job.name }, 'Health score job completed');
});

healthScoreWorker.on('failed', (job, err) => {
  captureJobFailure('job.healthScores', job, err);
  logger.error({ jobId: job?.id, jobName: job?.name, err }, 'Health score job failed');
});

// ============================================
// SCHEDULER
// ============================================

export async function scheduleHealthScoreCalculation(): Promise<number> {
  const { healthScoreQueue } = await import('../queues.js');

  // Get all active tenants
  const tenantsResult = await pool.query(`
    SELECT slug FROM tenants WHERE status = 'active'
  `);

  let queuedCount = 0;

  for (const tenant of tenantsResult.rows) {
    try {
      await healthScoreQueue.add(
        'calculate-all',
        { tenantSlug: tenant.slug },
        {
          jobId: `health-all-${tenant.slug}-${Date.now()}`,
        }
      );
      queuedCount++;
    } catch (queueError) {
      logger.error(
        { err: queueError, tenantSlug: tenant.slug },
        'Failed to schedule health score calculation due to Redis error'
      );
      // Continue with other tenants even if one fails
    }
  }

  logger.info({ count: queuedCount }, 'Scheduled health score calculations');

  return queuedCount;
}
