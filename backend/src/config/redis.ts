import Redis from 'ioredis';
import { config } from './index.js';
import { queueConnection } from './queue-connection.js';
import { logger } from '../utils/logger.js';

export const redis = new Redis(config.redis.url, {
  maxRetriesPerRequest: 3,
  enableReadyCheck: true,
  retryStrategy(times: number) {
    return Math.min(times * 250, 5000);
  },
});

redis.on('error', (err) => {
  logger.error({ err }, 'Redis connection error');
});

redis.on('connect', () => {
  logger.info('Redis connected');
});

// Export BullMQ-compatible connection configuration
export const redisConnection = {
  ...queueConnection,
  maxRetriesPerRequest: null,
  enableReadyCheck: true,
  retryStrategy: (times: number) => Math.min(times * 250, 5000),
};

export async function testRedisConnection(): Promise<boolean> {
  try {
    await redis.ping();
    return true;
  } catch (error) {
    logger.error({ err: error }, 'Redis connection failed');
    return false;
  }
}

export async function closeRedis(): Promise<void> {
  await redis.quit();
}
