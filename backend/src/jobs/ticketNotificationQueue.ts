import { Queue } from 'bullmq';
import { config } from '../config/index.js';

// A queue of its own: ticket traffic must not use up the rate limit of the
// "notifications" queue, which carries SLA breach and warning alerts.
export const TICKET_QUEUE_NAME = 'ticket-notifications';

// Not config/redis.ts's redisConnection: that stops reconnecting after three
// tries, so one short outage would end notifications until a restart.
const url = new URL(config.redis.url);
export const ticketQueueConnection = {
  host: url.hostname || 'localhost',
  port: parseInt(url.port || '6379', 10),
  username: url.username || undefined,
  password: url.password ? decodeURIComponent(url.password) : undefined,
};

let queue: Queue | null = null;

export function getTicketNotificationQueue(): Queue {
  queue ??= new Queue(TICKET_QUEUE_NAME, {
    connection: ticketQueueConnection,
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: 200,
      removeOnFail: 1000,
    },
  });
  return queue;
}

export async function closeTicketNotificationQueue(): Promise<void> {
  if (queue) {
    await queue.close();
    queue = null;
  }
}
