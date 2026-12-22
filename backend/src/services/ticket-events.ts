// ============================================
// TICKET EVENTS
// ============================================
// Services call emitTicketEvents() once a change is committed. Only ids are
// queued; the notification worker works out recipients, read access,
// preferences and wording (jobs/processors/ticketNotifications.ts).

import { randomUUID } from 'node:crypto';
import { logger } from '../utils/logger.js';

export const TICKET_EVENT_JOB = 'ticket-event';
const QUEUE_TIMEOUT_MS = 5000;

export type TicketType = 'issue' | 'request';

export type TicketEventName =
  | 'created'
  | 'assigned'
  | 'commented'
  | 'resolved'
  | 'closed'
  | 'completed'
  | 'cancelled'
  | 'reopened'
  | 'approved'
  | 'rejected'
  | 'approval_pending';

export interface TicketChange {
  ticketType: TicketType;
  ticketId: string;
  event: TicketEventName;
  /** created / assigned: the individual to tell, otherwise the group. */
  assigneeId?: string | null;
  groupId?: string | null;
  /** approval_pending */
  approverId?: string | null;
  approverGroupId?: string | null;
  /** commented: whether it is internal is read from the stored comment. */
  commentId?: string;
}

export interface TicketEventJob {
  tenantSlug: string;
  eventId: string;
  actorId: string | null;
  changes: TicketChange[];
  /** Bulk operations send one summary per recipient. */
  bulk: boolean;
}

interface Assignment {
  assignee?: unknown;
  group?: unknown;
}

const id = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** The new assignee is told; without an individual assignee, the group is. */
export function assignmentChange(
  ticketType: TicketType,
  ticketId: string,
  before: Assignment,
  after: Assignment
): TicketChange | null {
  const assignee = id(after.assignee);
  const group = id(after.group);
  const assigneeChanged = assignee !== id(before.assignee);
  if (assignee) {
    return assigneeChanged ? { ticketType, ticketId, event: 'assigned', assigneeId: assignee } : null;
  }
  if (group && (assigneeChanged || group !== id(before.group))) {
    return { ticketType, ticketId, event: 'assigned', groupId: group };
  }
  return null;
}

/** The notifiable event, if any, for a status moving from `from` to `to`. */
export function statusChange(ticketType: TicketType, ticketId: string, from: unknown, to: unknown): TicketChange | null {
  if (from === to || typeof to !== 'string') return null;
  const done = ticketType === 'issue' ? ['resolved', 'closed'] : ['completed', 'cancelled', 'rejected'];
  const finished = typeof from === 'string' && done.includes(from);
  let event: TicketEventName | null = null;

  if (finished && !done.includes(to)) event = 'reopened';
  else if (ticketType === 'issue') {
    if (to === 'resolved') event = 'resolved';
    // Closing a resolved issue is housekeeping; closing an open one ends it.
    else if (to === 'closed' && !finished) event = 'closed';
  } else if (to === 'completed' || to === 'cancelled' || to === 'approved' || to === 'rejected') {
    event = to;
  }

  return event ? { ticketType, ticketId, event } : null;
}

async function enqueue(job: TicketEventJob): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const { getTicketNotificationQueue } = await import('../jobs/ticketNotificationQueue.js');
    await Promise.race([
      getTicketNotificationQueue().add(TICKET_EVENT_JOB, job, { jobId: job.eventId }),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Queue did not accept the job in time')), QUEUE_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
  } catch (err) {
    logger.error(
      { err, tenantSlug: job.tenantSlug, eventId: job.eventId, events: job.changes.slice(0, 5) },
      'Failed to queue ticket notification'
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Queue notifications for committed changes. Returns at once and never throws,
 * so a slow or unavailable Redis cannot delay or fail the ticket operation.
 */
export function emitTicketEvents(
  tenantSlug: string,
  actorId: string | null,
  changes: Array<TicketChange | null>,
  options: { bulk?: boolean } = {}
): void {
  const real = changes.filter((c): c is TicketChange => c !== null);
  if (real.length === 0) return;
  void enqueue({ tenantSlug, eventId: randomUUID(), actorId, changes: real, bulk: options.bulk === true });
}
