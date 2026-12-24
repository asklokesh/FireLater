import { redis } from '../config/redis.js';
import { logger } from './logger.js';
import { withRetry } from '../lib/retry.js';
import { attemptRecovery } from '../lib/errorRecovery.js';
import { CacheError } from '../lib/errors.js';
import { cacheSync, type CacheMessage } from './cacheSync.js';
import { cacheNamespace, countCache } from './cacheMetrics.js';

// ============================================
// REDIS CACHING UTILITY
// ============================================

export interface CacheOptions {
  /** Time-to-live in seconds */
  ttl?: number;
  /** Key prefix for namespacing */
  prefix?: string;
  /** Whether to compress large payloads (>10KB) */
  compress?: boolean;
  /**
   * Serve the value for this many seconds after `ttl` while one background read
   * refreshes it. Only for non-critical data; defaults to the key's policy below.
   */
  staleTtl?: number;
  /** `entity:id` of every record shown in the value, so a change to one can drop it. */
  tags?: (value: unknown) => string[];
}

/** Reads that may be served stale after expiry: historical trends and coarse distributions. */
export const NON_CRITICAL_KEYS: readonly RegExp[] = [
  /^[^:]+:dashboard:trends:/,
  /^[^:]+:dashboard:cloud:costs:/,
  /^[^:]+:dashboard:health:(distribution|by-tier)$/,
  /^[^:]+:dashboard:requests:by-item:/,
];

const DEFAULT_TTL = 300; // 5 minutes
const DEFAULT_PREFIX = 'cache';
/** Tag sets outlive every entry they list (the longest cache TTL is well under this). */
const TAG_TTL = 86400;

/** A read whose result is about to be cached, and what was invalidated while it ran. */
interface Fill {
  key: string;
  outdated: boolean;
  tags: Set<string>;
}

const tagKey = (tenant: string, tag: string) => `cachetag:${tenant}:${tag}`;

function globToRegExp(pattern: string): RegExp {
  const literal = pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${literal.join('.*')}$`, 's');
}

/**
 * Cache wrapper for expensive operations
 * Implements get-or-set pattern with automatic serialization
 */
export class CacheService {
  private readonly fills = new Set<Fill>();
  private readonly refreshing = new Map<string, Promise<void>>();

  constructor() {
    // Another instance invalidated: reads running here must not cache what they saw.
    cacheSync.onMessage((message: CacheMessage) => {
      if (message.kind !== 'invalidate') return;
      this.outdate(message.patterns ?? [], message.tags ?? []);
    });
  }

  /**
   * Get cached value or execute function and cache result
   */
  async getOrSet<T>(
    key: string,
    fetcher: () => Promise<T>,
    options: CacheOptions = {}
  ): Promise<T> {
    const {
      ttl = DEFAULT_TTL,
      prefix = DEFAULT_PREFIX,
      compress: _compress = false,
    } = options;

    const cacheKey = `${prefix}:${key}`;
    const staleTtl = options.staleTtl ?? (NON_CRITICAL_KEYS.some((re) => re.test(key)) ? ttl : 0);
    const namespace = cacheNamespace(cacheKey);
    let readFailed = false;

    try {
      // Reads are idempotent: transient Redis failures (ECONNRESET, ...) are retried once
      const cached = await withRetry(() => redis.get(cacheKey), { maxAttempts: 2, baseDelayMs: 50 });
      if (cached) {
        logger.debug({ key: cacheKey }, 'Cache hit');
        const value = JSON.parse(cached) as T;
        const stale = staleTtl > 0 && await this.isStale(cacheKey, staleTtl);
        countCache('firelater_cache_requests_total', { namespace, result: stale ? 'stale' : 'hit' });
        if (stale) this.refresh(cacheKey, fetcher, ttl + staleTtl, options.tags);
        return value;
      }

      logger.debug({ key: cacheKey }, 'Cache miss');
    } catch (cacheError) {
      // Redis read failure or corrupt entry - log and continue with fetch
      readFailed = true;
      logger.warn(
        { err: cacheError, key: cacheKey },
        'Failed to read from cache, fetching fresh data'
      );
    }

    countCache('firelater_cache_requests_total', { namespace, result: 'miss' });
    const fill = this.beginFill(cacheKey);

    // Fetch fresh data exactly once. After a failed read the registered recovery handlers
    // (cache-fallback) serve it; the outcome is remembered so a failing source is never
    // queried twice and its error is not swallowed.
    try {
      let data: T;
      if (readFailed) {
        let fetched: { value: T } | undefined;
        let failure: { error: unknown } | undefined;
        const fetchOnce = async (): Promise<T> => {
          try {
            const value = await fetcher();
            fetched = { value };
            return value;
          } catch (error) {
            failure = { error };
            throw error;
          }
        };
        const recovery = await attemptRecovery<T>(
          new CacheError('Cache read failed', { context: { operation: 'cache.getOrSet', key: cacheKey } }),
          { operation: 'cache.getOrSet', fallback: fetchOnce }
        );
        if (failure) throw (failure as { error: unknown }).error;
        data = recovery.recovered ? recovery.value : fetched ? (fetched as { value: T }).value : await fetcher();
      } else {
        data = await fetcher();
      }

      // Try to cache the result (non-blocking)
      this.store(fill, data, ttl + staleTtl, options.tags);

      return data;
    } finally {
      this.fills.delete(fill);
    }
  }

  /**
   * Set a value in cache
   */
  async set<T>(key: string, value: T, ttl: number = DEFAULT_TTL): Promise<void> {
    try {
      const serialized = JSON.stringify(value);
      await redis.setex(key, ttl, serialized);
      logger.debug({ key, ttl }, 'Cached data');
    } catch (error) {
      logger.error({ err: error, key }, 'Failed to set cache');
      throw error;
    }
  }

  private beginFill(key: string): Fill {
    const fill: Fill = { key, outdated: false, tags: new Set() };
    this.fills.add(fill);
    return fill;
  }

  /** Mark running reads that an invalidation touches, so their result is not cached. */
  private outdate(patterns: string[], tags: string[]): void {
    if (this.fills.size === 0) return;
    const matchers = patterns.map(globToRegExp);
    for (const fill of this.fills) {
      if (matchers.some((re) => re.test(fill.key))) fill.outdated = true;
      const tenant = fill.key.split(':')[1];
      for (const tag of tags) {
        const [, tagTenant, ...rest] = tag.split(':');
        if (tagTenant === tenant) fill.tags.add(rest.join(':'));
      }
    }
  }

  /**
   * Cache a freshly read value without blocking the caller. `refreshing` only
   * overwrites an existing entry, so it cannot bring back an invalidated one.
   */
  private store<T>(fill: Fill, value: T, ttl: number, tagger?: CacheOptions['tags'], refreshing = false): void {
    const failed = (err: unknown) => logger.error({ err, key: fill.key }, 'Failed to cache data');
    try {
      const tags = value == null || !tagger ? [] : tagger(value);
      if (fill.outdated || tags.some((tag) => fill.tags.has(tag))) {
        countCache('firelater_cache_discarded_fills_total', { namespace: cacheNamespace(fill.key) });
        return;
      }
      // Tags first: an entry must never exist without them.
      const tenant = fill.key.split(':')[1];
      for (const tag of tags) {
        const set = tagKey(tenant, tag);
        redis.sadd(set, fill.key).catch(failed);
        redis.expire(set, TAG_TTL).catch(failed);
      }
      if (refreshing) {
        redis.set(fill.key, JSON.stringify(value), 'EX', ttl, 'XX').catch(failed);
      } else {
        this.set(fill.key, value, ttl).catch(failed);
      }
    } catch (error) {
      failed(error);
    }
  }

  private async isStale(key: string, staleTtl: number): Promise<boolean> {
    try {
      const left = await redis.ttl(key);
      return left >= 0 && left <= staleTtl;
    } catch {
      return false;
    }
  }

  /** Refresh a stale entry in the background, once per process and (via a short lock) per cluster. */
  private refresh<T>(key: string, fetcher: () => Promise<T>, ttl: number, tags?: CacheOptions['tags']): void {
    if (this.refreshing.has(key)) return;
    const run = async () => {
      const locked = await redis.set(`cachelock:${key}`, '1', 'EX', 30, 'NX');
      if (!locked) return;
      const fill = this.beginFill(key);
      try {
        this.store(fill, await fetcher(), ttl, tags, true);
        countCache('firelater_cache_refreshes_total', { result: 'ok' });
      } finally {
        this.fills.delete(fill);
        await redis.del(`cachelock:${key}`);
      }
    };
    const task = run()
      .catch((err) => {
        countCache('firelater_cache_refreshes_total', { result: 'error' });
        logger.warn({ err, key }, 'Background cache refresh failed; serving the stale value until it expires');
      })
      .finally(() => this.refreshing.delete(key));
    this.refreshing.set(key, task);
  }

  /** Resolves when the background refreshes running now have finished. */
  async settleRefreshes(): Promise<void> {
    await Promise.all(this.refreshing.values());
  }

  /**
   * Delete a single key or pattern
   */
  async invalidate(pattern: string): Promise<number> {
    this.outdate([pattern], []);
    countCache('firelater_cache_invalidations_total', { namespace: cacheNamespace(pattern) });
    try {
      // If pattern contains wildcards, use scan and delete
      if (pattern.includes('*')) {
        let cursor = '0';
        let deleted = 0;

        do {
          const [nextCursor, keys] = await redis.scan(
            cursor,
            'MATCH',
            pattern,
            'COUNT',
            100
          );
          cursor = nextCursor;

          if (keys.length > 0) {
            deleted += await this.remove(keys);
          }
        } while (cursor !== '0');

        logger.debug({ pattern, deleted }, 'Invalidated cache pattern');
        return deleted;
      } else {
        // Single key deletion
        const deleted = await this.remove([pattern]);
        logger.debug({ key: pattern, deleted }, 'Invalidated cache key');
        return deleted;
      }
    } catch (error) {
      logger.error({ err: error, pattern }, 'Failed to invalidate cache');
      return 0;
    } finally {
      // After the delete, so other instances never see the message first.
      cacheSync.publish({ kind: 'invalidate', patterns: [pattern] });
    }
  }

  /** Delete several keys and patterns with at most one pass over the keyspace. */
  async invalidateMany(patterns: string[]): Promise<number> {
    const unique = [...new Set(patterns)];
    if (unique.length === 0) return 0;
    this.outdate(unique, []);
    for (const pattern of unique) {
      countCache('firelater_cache_invalidations_total', { namespace: cacheNamespace(pattern) });
    }
    let deleted = 0;
    try {
      const literals = unique.filter((pattern) => !pattern.includes('*'));
      const globs = unique.filter((pattern) => pattern.includes('*'));
      if (literals.length > 0) deleted += await this.remove(literals);
      if (globs.length > 0) {
        const matchers = globs.map(globToRegExp);
        // Scan by the text every pattern starts with (normally `cache:<tenant>:`).
        let common = globs[0].slice(0, globs[0].indexOf('*'));
        for (const glob of globs) {
          while (!glob.startsWith(common)) common = common.slice(0, -1);
        }
        let cursor = '0';
        do {
          const [next, keys] = await redis.scan(cursor, 'MATCH', `${common}*`, 'COUNT', 500);
          cursor = next;
          const matched = keys.filter((key) => matchers.some((re) => re.test(key)));
          if (matched.length > 0) deleted += await this.remove(matched);
        } while (cursor !== '0');
      }
      logger.debug({ patterns: unique, deleted }, 'Invalidated cache keys');
    } catch (error) {
      logger.error({ err: error, patterns: unique }, 'Failed to invalidate cache');
    } finally {
      cacheSync.publish({ kind: 'invalidate', patterns: unique });
    }
    return deleted;
  }

  /** Delete every entry that shows one of these `entity:id` records. */
  async invalidateTags(tenantSlug: string, tags: string[]): Promise<number> {
    const sets = tags.map((tag) => tagKey(tenantSlug, tag));
    this.outdate([], sets);
    let deleted = 0;
    try {
      for (const set of sets) {
        const keys = await redis.smembers(set);
        if (keys.length === 0) continue;
        this.outdate(keys, []);
        deleted += await this.remove(keys);
        await redis.srem(set, ...keys);
      }
    } catch (error) {
      logger.error({ err: error, tags }, 'Failed to invalidate tagged cache entries');
    } finally {
      if (sets.length > 0) cacheSync.publish({ kind: 'invalidate', tags: sets });
    }
    return deleted;
  }

  private async remove(keys: string[]): Promise<number> {
    const deleted = await redis.del(...keys);
    if (deleted > 0) {
      countCache('firelater_cache_invalidated_keys_total', { namespace: cacheNamespace(keys[0]) }, deleted);
    }
    return deleted;
  }

  /**
   * Invalidate all cache keys with a specific prefix
   */
  async invalidatePrefix(prefix: string): Promise<number> {
    return this.invalidate(`${prefix}:*`);
  }

  /**
   * Invalidate tenant-specific cache
   */
  async invalidateTenant(tenantSlug: string, category?: string): Promise<number> {
    const pattern = category
      ? `${DEFAULT_PREFIX}:${tenantSlug}:${category}:*`
      : `${DEFAULT_PREFIX}:${tenantSlug}:*`;

    return this.invalidate(pattern);
  }

  /**
   * Get cache statistics
   */
  async getStats(): Promise<{ keys: number; memory: string; hitRate?: number }> {
    try {
      const info = await redis.info('stats');
      const keyspace = await redis.info('keyspace');

      // Parse key count from keyspace info
      const dbMatch = keyspace.match(/db0:keys=(\d+)/);
      const keys = dbMatch ? parseInt(dbMatch[1], 10) : 0;

      // Parse hit rate if available
      const hitsMatch = info.match(/keyspace_hits:(\d+)/);
      const missesMatch = info.match(/keyspace_misses:(\d+)/);

      let hitRate: number | undefined;
      if (hitsMatch && missesMatch) {
        const hits = parseInt(hitsMatch[1], 10);
        const misses = parseInt(missesMatch[1], 10);
        const total = hits + misses;
        hitRate = total > 0 ? (hits / total) * 100 : undefined;
      }

      // Get memory usage
      const memInfo = await redis.info('memory');
      const memMatch = memInfo.match(/used_memory_human:(.+)/);
      const memory = memMatch ? memMatch[1].trim() : 'unknown';

      return { keys, memory, hitRate };
    } catch (error) {
      logger.error({ err: error }, 'Failed to get cache stats');
      return { keys: 0, memory: 'unknown' };
    }
  }

  /**
   * Clear all cache entries (use with caution)
   */
  async flush(): Promise<void> {
    try {
      await redis.flushdb();
      logger.warn('Flushed all cache data');
    } catch (error) {
      logger.error({ err: error }, 'Failed to flush cache');
      throw error;
    }
  }
}

export const cacheService = new CacheService();
