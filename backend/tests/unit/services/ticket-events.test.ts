import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const add = vi.hoisted(() => vi.fn());
const logError = vi.hoisted(() => vi.fn());
const query = vi.hoisted(() => vi.fn());

vi.mock('../../../src/jobs/ticketNotificationQueue.js', () => ({ getTicketNotificationQueue: () => ({ add }) }));
vi.mock('../../../src/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: logError, debug: vi.fn() },
}));
vi.mock('../../../src/config/database.js', () => ({
  pool: { query: (...args: unknown[]) => query(...args), connect: vi.fn() },
}));

import { emitTicketEvents, assignmentChange, statusChange } from '../../../src/services/ticket-events.js';
import { issueService } from '../../../src/services/issues.js';
import { skipRateLimitDuringOutage } from '../../../src/middleware/rateLimitOutage.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('ticket events', () => {
  beforeEach(() => {
    add.mockReset().mockResolvedValue({ id: '1' });
    logError.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it('queues one job with ids only', async () => {
    emitTicketEvents('acme', 'u1', [{ ticketType: 'issue', ticketId: 'i1', event: 'resolved' }, null]);
    await vi.waitFor(() => expect(add).toHaveBeenCalledTimes(1));
    expect(add.mock.calls[0][0]).toBe('ticket-event');
    expect(add.mock.calls[0][1]).toMatchObject({
      tenantSlug: 'acme', actorId: 'u1', bulk: false,
      changes: [{ ticketType: 'issue', ticketId: 'i1', event: 'resolved' }],
    });
  });

  it('queues nothing when there is nothing to tell', async () => {
    emitTicketEvents('acme', 'u1', [null]);
    await flush();
    expect(add).not.toHaveBeenCalled();
  });

  it('logs a queue failure and lets the ticket operation succeed', async () => {
    add.mockRejectedValue(new Error('connect ECONNREFUSED'));
    query.mockReset().mockResolvedValue({
      rows: [{ id: 'i1', status: 'new', assigned_to: null, title: 't' }],
      rowCount: 1,
    });

    await expect(issueService.assign('acme', 'i1', 'u2', null, 'u1')).resolves.toMatchObject({ id: 'i1' });
    await vi.waitFor(() => expect(logError).toHaveBeenCalledWith(
      expect.objectContaining({ tenantSlug: 'acme' }), 'Failed to queue ticket notification'
    ));
  });

  it('does not wait for a queue that never answers, and logs it', async () => {
    vi.useFakeTimers();
    add.mockReturnValue(new Promise(() => {}));
    expect(emitTicketEvents('acme', 'u1', [{ ticketType: 'issue', ticketId: 'i1', event: 'closed' }])).toBeUndefined();
    await vi.waitFor(() => expect(add).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(5000);
    expect(logError).toHaveBeenCalled();
  });

  it('lets only ticket routes past the rate limiter, and only while Redis is down', () => {
    const skips = (url: string, status: string) =>
      skipRateLimitDuringOutage({ routeOptions: { url } } as never, status);
    expect(skips('/v1/issues/:id/comments', 'end')).toBe(true);
    expect(skips('/v1/requests', 'reconnecting')).toBe(true);
    expect(skips('/v1/issues', 'ready')).toBe(false);
    expect(skips('/v1/auth/login', 'end')).toBe(false);
  });

  it('names the assignee, or the group only without an assignee', () => {
    expect(assignmentChange('issue', 'i', {}, { assignee: 'a', group: 'g' })).toMatchObject({ assigneeId: 'a' });
    expect(assignmentChange('issue', 'i', { assignee: 'a' }, { assignee: null, group: 'g' })).toMatchObject({ groupId: 'g' });
    expect(assignmentChange('issue', 'i', { assignee: 'a' }, { assignee: 'a', group: 'g' })).toBeNull();
    expect(assignmentChange('issue', 'i', { group: 'g' }, { group: 'g' })).toBeNull();
  });

  it('maps status moves to events', () => {
    const event = (type: 'issue' | 'request', from: string, to: string) => statusChange(type, 'x', from, to)?.event ?? null;
    expect(event('issue', 'in_progress', 'resolved')).toBe('resolved');
    expect(event('issue', 'resolved', 'closed')).toBeNull();
    expect(event('issue', 'new', 'closed')).toBe('closed');
    expect(event('issue', 'closed', 'in_progress')).toBe('reopened');
    expect(event('issue', 'assigned', 'in_progress')).toBeNull();
    expect(event('request', 'in_progress', 'completed')).toBe('completed');
    expect(event('request', 'pending_approval', 'approved')).toBe('approved');
    expect(event('request', 'completed', 'in_progress')).toBe('reopened');
  });
});
