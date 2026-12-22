import { Job, Worker } from 'bullmq';
import { queueConnection as connection } from '../../config/queue-connection.js';
import { pool } from '../../config/database.js';
import { logger } from '../../utils/logger.js';
import { captureJobFailure } from '../../lib/jobErrors.js';
import { tenantService } from '../../services/tenant.js';
import { deliverReport } from './reportDelivery.js';
import { reportExecutionService, scheduledReportService } from '../../services/reporting.js';

// Redis connection for worker

// ============================================
// JOB DATA TYPES
// ============================================

export interface ScheduledReportJobData {
  scheduledReportId: string;
  dueAt?: string;
  tenantSlug: string;
}

export interface ExecuteReportJobData {
  templateId: string;
  tenantSlug: string;
  userId: string;
  parameters?: Record<string, unknown>;
  format?: 'json' | 'csv' | 'pdf';
}

// ============================================
// SCHEDULED REPORT PROCESSOR
// ============================================

async function processScheduledReport(job: Job<ScheduledReportJobData>): Promise<unknown> {
  const { scheduledReportId, tenantSlug, dueAt } = job.data;
  const schedule = await scheduledReportService.getById(tenantSlug, scheduledReportId);
  if (!schedule?.is_active) return { skipped: true, reason: 'inactive' };
  const occurrence = new Date(schedule.next_run_at);
  if (dueAt && occurrence.getTime() !== new Date(dueAt).getTime()) return { skipped: true, reason: 'rescheduled' };
  const schema = tenantService.getSchemaName(tenantSlug);

  try {
    const owner = await pool.query(`SELECT 1 FROM ${schema}.users u JOIN ${schema}.user_roles ur ON ur.user_id=u.id
      JOIN ${schema}.roles r ON r.id=ur.role_id WHERE u.id=$1 AND u.status='active' AND
      (r.name='admin' OR EXISTS (SELECT 1 FROM ${schema}.role_permissions rp JOIN ${schema}.permissions p
       ON p.id=rp.permission_id WHERE rp.role_id=r.id AND p.resource='reports' AND p.action='manage')) LIMIT 1`,
    [schedule.created_by]);
    if (!owner.rowCount) throw new Error('The schedule owner no longer has reporting permission.');
    // Reuse the persisted snapshot on a delivery retry, even after a worker restart.
    const previous = await pool.query(`SELECT id, result_data, delivered FROM ${schema}.report_executions
      WHERE scheduled_id=$1 AND created_at >= $2 AND status='completed' ORDER BY created_at LIMIT 1`,
    [schedule.id, occurrence]);
    let snapshot = previous.rows[0];
    if (!snapshot) {
      const result = await reportExecutionService.execute(tenantSlug, schedule.created_by, schedule.template_id, {
        filters: schedule.custom_filters, outputFormat: schedule.output_format, scheduledId: schedule.id,
      });
      snapshot = { id: result.execution.id, result_data: result.data, delivered: false };
    }
    if (!snapshot.delivered) {
      const claim = await pool.query(`UPDATE ${schema}.report_executions SET delivery_error='dispatching'
        WHERE id=$1 AND NOT delivered AND delivery_error IS DISTINCT FROM 'dispatching' RETURNING id`, [snapshot.id]);
      if (!claim.rowCount) throw new Error('Delivery outcome needs review before resending.');
      try {
        await deliverReport(tenantSlug, schedule, snapshot.id, snapshot.result_data.rows);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Delivery failed';
        await pool.query(`UPDATE ${schema}.report_executions SET delivery_error=$2 WHERE id=$1`, [snapshot.id, message.slice(0,500)]);
        throw error;
      }
      await pool.query(`UPDATE ${schema}.report_executions SET delivered=true,delivered_at=now(),delivery_error=NULL WHERE id=$1`, [snapshot.id]);
    }
    await scheduledReportService.updateLastRun(tenantSlug, scheduledReportId, 'completed', undefined, occurrence);
    return { success: true, executionId: snapshot.id };
  } catch (error) {
    if (job.attemptsMade + 1 >= (job.opts.attempts || 1)) {
      const reason = error instanceof Error ? error.message : 'Scheduled report failed';
      await scheduledReportService.updateLastRun(tenantSlug, scheduledReportId, 'failed', reason.slice(0,500), occurrence);
    }
    throw error;
  }
}

// ============================================
// REPORT EXECUTION PROCESSOR
// ============================================

async function processReportExecution(job: Job<ExecuteReportJobData>): Promise<unknown> {
  const { templateId, tenantSlug, userId, parameters, format } = job.data;

  logger.info({ jobId: job.id, templateId, tenantSlug }, 'Processing report execution');

  try {
    const result = await reportExecutionService.execute(tenantSlug, userId, templateId, {
      filters: parameters,
      outputFormat: format,
    });

    logger.info(
      { jobId: job.id, executionId: (result as { execution: { id: string } }).execution.id },
      'Report execution completed'
    );

    return result;
  } catch (error) {
    logger.error({ err: error, jobId: job.id, templateId }, 'Failed to execute report');
    throw error;
  }
}

// ============================================
// WORKER
// ============================================

export const scheduledReportsWorker = new Worker<ScheduledReportJobData | ExecuteReportJobData>(
  'scheduled-reports',
  async (job) => {
    if (job.name === 'execute-scheduled') {
      return processScheduledReport(job as Job<ScheduledReportJobData>);
    } else if (job.name === 'execute-report') {
      return processReportExecution(job as Job<ExecuteReportJobData>);
    }
    throw new Error(`Unknown job name: ${job.name}`);
  },
  {
    connection,
    concurrency: 3,
    limiter: {
      max: 10,
      duration: 60000, // 10 jobs per minute
    },
  }
);

scheduledReportsWorker.on('completed', (job) => {
  logger.debug({ jobId: job.id, jobName: job.name }, 'Report job completed');
});

scheduledReportsWorker.on('failed', (job, err) => {
  captureJobFailure('job.scheduledReports', job, err);
  logger.error({ jobId: job?.id, jobName: job?.name, err }, 'Report job failed');
});

// ============================================
// SCHEDULER: Queue scheduled reports
// ============================================

export async function enqueueScheduledReport(tenantSlug: string, report: { id: string; next_run_at: string | Date }) {
  const { scheduledReportsQueue } = await import('../queues.js');
  const dueAt = new Date(report.next_run_at);
  return scheduledReportsQueue.add('execute-scheduled', {
    scheduledReportId: report.id, dueAt: dueAt.toISOString(), tenantSlug,
  }, { jobId: `scheduled-${tenantSlug}-${report.id}-${dueAt.getTime()}` });
}

export async function queueDueScheduledReports(): Promise<number> {

  // Get all tenants
  const tenantsResult = await pool.query(`
    SELECT slug FROM tenants WHERE status = 'active'
  `);

  let queuedCount = 0;

  for (const tenant of tenantsResult.rows) {
    const tenantSlug = tenant.slug;

    // Get due scheduled reports
    const dueReports = await scheduledReportService.getDueReports(tenantSlug);

    for (const report of dueReports) {
      try {
        await enqueueScheduledReport(tenantSlug, report);
        queuedCount++;
      } catch (queueError) {
        logger.error(
          { err: queueError, tenantSlug, reportId: report.id },
          'Failed to queue scheduled report due to Redis error'
        );
        // Continue with other reports even if one fails
      }
    }
  }

  if (queuedCount > 0) {
    logger.info({ count: queuedCount }, 'Queued scheduled reports');
  }

  return queuedCount;
}
