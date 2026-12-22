import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DelayedError } from 'bullmq';

const queue = vi.hoisted(() => ({
  getJob: vi.fn(),
  add: vi.fn(),
  remove: vi.fn(),
  on: vi.fn(),
  close: vi.fn(),
}));

vi.mock('bullmq', async (importOriginal) => ({
  ...(await importOriginal<typeof import('bullmq')>()),
  Queue: vi.fn(function () { return queue; }),
}));

vi.mock('../../../src/config/redis.js', () => ({
  redisConnection: { host: '127.0.0.1', port: 1 },
}));

vi.mock('../../../src/config/database.js', () => ({ pool: { query: vi.fn() } }));

vi.mock('../../../src/services/oncall-alerts.js', () => ({
  oncallAlertService: {
    processAlert: vi.fn(),
    millisecondsUntilDue: vi.fn(),
    reconcile: vi.fn(),
  },
}));

import { processOncallJob } from '../../../src/jobs/oncall-escalation.js';
import {
  cancelEscalation,
  oncallJobId,
  oncallRedisConnection,
  scheduleEscalation,
} from '../../../src/jobs/oncallEscalationQueue.js';
import { oncallAlertService } from '../../../src/services/oncall-alerts.js';
import { pool } from '../../../src/config/database.js';

const service = vi.mocked(oncallAlertService);

const fakeJob = (data: Record<string, unknown> = { tenantSlug: 'acme', alertId: 'a1' }, name = 'escalate') => ({
  id: 'oncall-alert-a1',
  name,
  data,
  moveToDelayed: vi.fn(),
  remove: vi.fn(),
});

beforeEach(() => vi.clearAllMocks());

describe('processOncallJob', () => {
  it('moves the same job forward until the next step is due', async () => {
    service.processAlert.mockResolvedValue(60000);
    service.millisecondsUntilDue.mockResolvedValue(60000);
    const job = fakeJob();
    const before = Date.now();

    await expect(processOncallJob(job as never, 'token')).rejects.toBeInstanceOf(DelayedError);

    expect(service.processAlert).toHaveBeenCalledWith('acme', 'a1');
    const [timestamp, token] = job.moveToDelayed.mock.calls[0];
    expect(timestamp).toBeGreaterThanOrEqual(before + 60000);
    expect(token).toBe('token');
    expect(job.remove).not.toHaveBeenCalled();
  });

  it('completes once the alert needs no more escalation', async () => {
    service.processAlert.mockResolvedValue(null);
    const job = fakeJob();

    await expect(processOncallJob(job as never, 'token')).resolves.toBeUndefined();

    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  it('removes the delayed job if the alert was acknowledged while it ran', async () => {
    service.processAlert.mockResolvedValue(60000);
    service.millisecondsUntilDue.mockResolvedValue(null);
    const job = fakeJob();

    await expect(processOncallJob(job as never, 'token')).rejects.toBeInstanceOf(DelayedError);

    expect(job.remove).toHaveBeenCalled();
  });

  it('reconciles every tenant and carries on past a failing one', async () => {
    vi.mocked(pool.query).mockResolvedValue({ rows: [{ slug: 'a' }, { slug: 'b' }] } as never);
    service.reconcile.mockRejectedValueOnce(new Error('no schema'));

    await processOncallJob(fakeJob({}, 'reconcile') as never);

    expect(service.reconcile.mock.calls).toEqual([['a'], ['b']]);
  });

  it('ignores a job without a tenant', async () => {
    await processOncallJob(fakeJob({ alertId: 'a1' }) as never);

    expect(service.processAlert).not.toHaveBeenCalled();
  });
});

describe('escalation queue', () => {
  it('uses one deterministic job id per alert that BullMQ accepts', () => {
    expect(oncallJobId('a1')).toBe('oncall-alert-a1');
  });

  it('adds a delayed job when none exists', async () => {
    queue.getJob.mockResolvedValue(undefined);

    await scheduleEscalation('acme', 'a1', 5000);

    expect(queue.add).toHaveBeenCalledWith(
      'escalate',
      { tenantSlug: 'acme', alertId: 'a1' },
      { jobId: 'oncall-alert-a1', delay: 5000 }
    );
  });

  it.each(['delayed', 'waiting', 'active'])('leaves a %s job alone', async (state) => {
    queue.getJob.mockResolvedValue({ getState: async () => state, remove: vi.fn() });

    await scheduleEscalation('acme', 'a1');

    expect(queue.add).not.toHaveBeenCalled();
  });

  it('replaces a job that failed for good', async () => {
    const remove = vi.fn();
    queue.getJob.mockResolvedValue({ getState: async () => 'failed', remove });

    await scheduleEscalation('acme', 'a1');

    expect(remove).toHaveBeenCalled();
    expect(queue.add).toHaveBeenCalled();
  });

  it('cancels by job id', async () => {
    queue.remove.mockResolvedValue(1);

    await cancelEscalation('a1');

    expect(queue.remove).toHaveBeenCalledWith('oncall-alert-a1');
  });

  it('keeps reconnecting after a Redis outage', () => {
    expect(oncallRedisConnection().retryStrategy(1000)).toBe(5000);
  });
});
