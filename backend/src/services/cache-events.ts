import { cacheService } from '../utils/cache.js';
import { cacheSync } from '../utils/cacheSync.js';
import { countCache } from '../utils/cacheMetrics.js';
import { logger } from '../utils/logger.js';
import { planInvalidation, type CacheEntity, type CacheEvent } from './cache-dependencies.js';

// ============================================
// EVENT-DRIVEN CACHE INVALIDATION
// ============================================
// A service that changes data says what changed with `emitCacheEvent`; the
// invalidation subscriber below works out which keys that affects.

export type { CacheEntity, CacheEvent } from './cache-dependencies.js';

export interface CacheEventContext {
  /** The change was made on another instance, which has already invalidated Redis. */
  remote: boolean;
}

export type CacheEventSubscriber = (event: CacheEvent, context: CacheEventContext) => void | Promise<void>;

const subscribers: { entity: CacheEntity | '*'; handler: CacheEventSubscriber }[] = [];

/** Subscribers run in the order they subscribed, after invalidation. Returns an unsubscribe function. */
export function onCacheEvent(entity: CacheEntity | '*', handler: CacheEventSubscriber): () => void {
  const subscription = { entity, handler };
  subscribers.push(subscription);
  return () => {
    const index = subscribers.indexOf(subscription);
    if (index >= 0) subscribers.splice(index, 1);
  };
}

async function dispatch(event: CacheEvent, context: CacheEventContext): Promise<void> {
  countCache('firelater_cache_events_total', {
    entity: event.entity, action: event.action, origin: context.remote ? 'remote' : 'local',
  });
  for (const { entity, handler } of [...subscribers]) {
    if (entity !== '*' && entity !== event.entity) continue;
    // The change is already committed: a failing subscriber must not fail the request.
    try {
      await handler(event, context);
    } catch (err) {
      logger.warn({ err, entity: event.entity, tenantSlug: event.tenant }, 'Cache event subscriber failed');
    }
  }
}

/** Resolves once the affected entries are gone, so the next read is fresh. Never rejects. */
export async function emitCacheEvent(event: CacheEvent): Promise<void> {
  await dispatch(event, { remote: false });
  cacheSync.publish({ kind: 'event', event });
}

onCacheEvent('*', async (event, { remote }) => {
  if (remote) return;
  const { namespaces, patterns, tags } = planInvalidation(event);
  const results = await Promise.allSettled([
    ...namespaces.map(async (namespace) => cacheService.invalidateTenant(event.tenant, namespace)),
    (async () => patterns.length > 0 && cacheService.invalidateMany(patterns))(),
    (async () => tags.length > 0 && cacheService.invalidateTags(event.tenant, tags))(),
  ]);
  const failed = results.find((result) => result.status === 'rejected');
  if (failed) throw failed.reason;
});

cacheSync.onMessage((message) => {
  if (message.kind === 'event') void dispatch(message.event as CacheEvent, { remote: true });
});
