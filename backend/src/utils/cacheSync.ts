import { randomUUID } from 'node:crypto';
import { redis } from '../config/redis.js';
import { logger } from './logger.js';
import { countCache } from './cacheMetrics.js';

// ============================================
// CROSS-INSTANCE CACHE SYNC (Redis Pub/Sub)
// ============================================
// Redis holds the only copy of cached values, so a delete is already visible to
// every instance. What other instances cannot see is that it happened: a read
// they started before the change could cache old data again, and their event
// subscribers would never run. These messages close both gaps.

export const CACHE_CHANNEL = 'firelater:cache';

export type CacheMessage =
  | { kind: 'invalidate'; patterns?: string[]; tags?: string[] }
  | { kind: 'event'; event: unknown };

type Listener = (message: CacheMessage) => void;

/** The part of an ioredis subscriber connection this needs. */
export interface CacheSubscriber {
  on(event: string, handler: (...args: string[]) => void): unknown;
  subscribe(channel: string): Promise<unknown>;
  quit(): Promise<unknown>;
}

export class CacheSync {
  private readonly origin = randomUUID();
  private readonly listeners = new Set<Listener>();
  private subscriber: CacheSubscriber | null = null;

  onMessage(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async start(subscriber: CacheSubscriber): Promise<void> {
    if (this.subscriber) return;
    this.subscriber = subscriber;
    subscriber.on('error', (err) => logger.warn({ err }, 'Cache sync subscriber error'));
    subscriber.on('message', (channel, raw) => {
      if (channel === CACHE_CHANNEL) this.receive(raw);
    });
    let connected = false;
    subscriber.on('ready', () => {
      // Messages published while disconnected are lost: treat every running read as outdated.
      if (connected) this.dispatch({ kind: 'invalidate', patterns: ['*'] });
      connected = true;
    });
    await subscriber.subscribe(CACHE_CHANNEL);
  }

  async stop(): Promise<void> {
    const subscriber = this.subscriber;
    this.subscriber = null;
    await subscriber?.quit();
  }

  /** Never rejects: the local invalidation has already happened. */
  publish(message: CacheMessage): void {
    const failed = (err: unknown) => logger.warn({ err }, 'Failed to publish cache message');
    try {
      const sent = redis.publish(CACHE_CHANNEL, JSON.stringify({ origin: this.origin, ...message }));
      countCache('firelater_cache_pubsub_messages_total', { direction: 'sent' });
      sent?.catch(failed);
    } catch (err) {
      failed(err);
    }
  }

  private receive(raw: string): void {
    let message: CacheMessage & { origin?: string };
    try {
      message = JSON.parse(raw);
    } catch (err) {
      logger.warn({ err }, 'Ignored malformed cache message');
      return;
    }
    if (!message || message.origin === this.origin) return;
    countCache('firelater_cache_pubsub_messages_total', { direction: 'received' });
    this.dispatch(message);
  }

  private dispatch(message: CacheMessage): void {
    for (const listener of this.listeners) {
      try {
        listener(message);
      } catch (err) {
        logger.warn({ err }, 'Cache message listener failed');
      }
    }
  }
}

export const cacheSync = new CacheSync();
