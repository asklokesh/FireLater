import { describe, it, expect, vi, beforeEach } from 'vitest';
import { planInvalidation, requestTags, CACHE_DEPENDENCIES } from '../../src/services/cache-dependencies.js';
import { emitCacheEvent, onCacheEvent } from '../../src/services/cache-events.js';
import { cacheService, NON_CRITICAL_KEYS } from '../../src/utils/cache.js';
import { cacheNamespace, countCache, renderCacheMetrics, resetCacheMetrics } from '../../src/utils/cacheMetrics.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const c = (key: string) => `cache:acme:${key}`;

describe('cache dependency graph', () => {
  it('drops the issue lists when an application changes', () => {
    const plan = planInvalidation({ tenant: 'acme', entity: 'application', action: 'update', ids: [A] });
    expect(plan.namespaces).toEqual(['applications']);
    expect(plan.patterns).toEqual(expect.arrayContaining([c('issues:list:*'), c('changes:requests:list:*')]));
    expect(plan.patterns).not.toContain(c('requests:list:*'));
  });

  it('leaves dependents alone for a new record, which nothing shows yet', () => {
    const plan = planInvalidation({ tenant: 'acme', entity: 'application', action: 'create' });
    expect(plan.patterns).toEqual([c('dashboard:overview'), c('dashboard:health:*')]);
  });

  it('skips dependents when no displayed field changed', () => {
    const phone = planInvalidation({ tenant: 'acme', entity: 'user', action: 'update', ids: [A], fields: ['phone'] });
    expect(phone).toEqual({ namespaces: ['users'], patterns: [], tags: [`user:${A}`] });
    const name = planInvalidation({ tenant: 'acme', entity: 'user', action: 'update', ids: [A], fields: ['name'] });
    expect(name.patterns).toContain(c('requests:list:*'));
    // only the requests that show this user, found by tag
    expect(name.patterns).not.toContain(c('requests:request:*'));
  });

  it('assumes any record may have changed when no id is given', () => {
    expect(planInvalidation({ tenant: 'acme', entity: 'user', action: 'update' }).patterns)
      .toContain(c('requests:request:*'));
    expect(planInvalidation({ tenant: 'acme', entity: 'request', action: 'update' }).patterns)
      .toContain(c('requests:request:*'));
    expect(planInvalidation({ tenant: 'acme', entity: 'request', action: 'update', ids: ['REQ-00001'] }).patterns)
      .toContain(c('requests:request:*'));
  });

  it('drops only the changed request and the dashboard values that count requests', () => {
    const plan = planInvalidation({ tenant: 'acme', entity: 'request', action: 'update', ids: [A] });
    expect(plan.patterns).toContain(c(`requests:request:${A}`));
    expect(plan.patterns).not.toContain(c('requests:request:*'));
    expect(plan.patterns).not.toContain(c('dashboard:trends:changes:*'));
    expect(plan.tags).toEqual([`request:${A}`]);
  });

  it('never reaches another tenant', () => {
    for (const entity of Object.keys(CACHE_DEPENDENCIES) as (keyof typeof CACHE_DEPENDENCIES)[]) {
      for (const pattern of planInvalidation({ tenant: 'acme', entity, action: 'update' }).patterns) {
        expect(pattern.startsWith('cache:acme:')).toBe(true);
      }
    }
  });

  it('tags a request with every record it shows', () => {
    expect(requestTags({ id: A, requester_id: B, assigned_to: null, catalog_item_id: A, fulfillment_group_id: B }))
      .toEqual([`request:${A}`, `user:${B}`, `group:${B}`, `catalogItem:${A}`]);
  });
});

describe('cache events', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('invalidates before telling subscribers, and one failing subscriber does not stop the rest', async () => {
    const order: string[] = [];
    vi.spyOn(cacheService, 'invalidateTenant').mockImplementation(async () => { order.push('invalidate'); return 0; });
    vi.spyOn(cacheService, 'invalidateMany').mockResolvedValue(0);
    const off = [
      onCacheEvent('problem', () => { order.push('first'); throw new Error('boom'); }),
      onCacheEvent('*', (_event, { remote }) => { order.push(`second remote=${remote}`); }),
      onCacheEvent('user', () => { order.push('other entity'); }),
    ];
    await expect(emitCacheEvent({ tenant: 'acme', entity: 'problem', action: 'update' })).resolves.toBeUndefined();
    off.forEach((unsubscribe) => unsubscribe());
    expect(order).toEqual(['invalidate', 'first', 'second remote=false']);
  });

  it('never rejects when Redis cannot be reached', async () => {
    vi.spyOn(cacheService, 'invalidateMany').mockRejectedValue(new Error('down'));
    await expect(emitCacheEvent({ tenant: 'acme', entity: 'issue', action: 'update' })).resolves.toBeUndefined();
  });
});

describe('stale-while-revalidate policy and metrics', () => {
  it('marks only historical and coarse dashboard reads non-critical', () => {
    const marked = (key: string) => NON_CRITICAL_KEYS.some((re) => re.test(key));
    expect(marked('acme:dashboard:trends:issues:30')).toBe(true);
    expect(marked('acme:dashboard:cloud:costs:6')).toBe(true);
    expect(marked('acme:dashboard:overview')).toBe(false);
    expect(marked('acme:requests:request:x')).toBe(false);
    expect(marked('acme:users:list:{"search":"dashboard:trends:"}')).toBe(false);
  });

  it('renders Prometheus counters without tenant or record labels', () => {
    resetCacheMetrics();
    countCache('firelater_cache_requests_total', { namespace: cacheNamespace('cache:acme:issues:list:{}'), result: 'miss' }, 2);
    const text = renderCacheMetrics();
    expect(text).toContain('# TYPE firelater_cache_requests_total counter');
    expect(text).toContain('firelater_cache_requests_total{namespace="issues",result="miss"} 2');
    expect(text).not.toContain('acme');
    expect(cacheNamespace('cache:acme:made-up:1')).toBe('other');
  });
});
