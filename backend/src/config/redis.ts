import Redis from 'ioredis';
import { config } from './index.js';
import { logger } from '../utils/logger.js';

export const redis = new Redis(config.redis.url, {
  maxRetriesPerRequest: 3,
  enableReadyCheck: true,
  retryStrategy(times: number) {
    if (times > 3) {
      return null;
    }
    return Math.min(times * 200, 2000);
  },
});

redis.on('error', (err) => {
  logger.error({ err }, 'Redis connection error');
});

redis.on('connect', () => {
  logger.info('Redis connected');
});

export interface BullMQRedisConnection {
  host: string;
  port: number;
  username?: string;
  password?: string;
  maxRetriesPerRequest: number;
  enableReadyCheck: boolean;
  retryStrategy(times: number): number | null;
}

// Build BullMQ-compatible connection options from a Redis URL (or "host:port")
export function buildRedisConnection(url: string): BullMQRedisConnection {
  let host: string;
  let port: number;
  let username: string | undefined;
  let password: string | undefined;

  if (url.includes('://')) {
    const parsed = new URL(url);
    host = parsed.hostname;
    port = parseInt(parsed.port || '6379');
    if (parsed.username) username = decodeURIComponent(parsed.username);
    if (parsed.password) password = decodeURIComponent(parsed.password);
  } else {
    host = url.split(':')[0];
    port = parseInt(url.split(':')[1] || '6379');
  }

  return {
    host,
    port,
    ...(username !== undefined && { username }),
    ...(password !== undefined && { password }),
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    retryStrategy(times: number) {
      if (times > 3) {
        logger.error({ times }, 'Redis connection retry limit exceeded');
        return null;
      }
      const delay = Math.min(times * 200, 2000);
      logger.warn({ times, delay }, 'Redis connection retrying');
      return delay;
    },
  };
}

// Export BullMQ-compatible connection configuration
export const redisConnection = buildRedisConnection(config.redis.url);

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
