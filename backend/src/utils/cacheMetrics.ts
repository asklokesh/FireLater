// ============================================
// CACHE METRICS (Prometheus text format)
// ============================================
// Counters are per process; Prometheus sums them across instances.
// Labels never carry tenant names or record ids, so the series count stays bounded.

const COUNTERS = {
  firelater_cache_requests_total: 'Cached reads by namespace and result (hit, stale, miss)',
  firelater_cache_invalidations_total: 'Invalidation operations by namespace',
  firelater_cache_invalidated_keys_total: 'Cache keys actually deleted, by namespace',
  firelater_cache_events_total: 'Cache events by entity, action and origin (local, remote)',
  firelater_cache_pubsub_messages_total: 'Cross-instance messages by direction (sent, received)',
  firelater_cache_refreshes_total: 'Background refreshes of stale entries by result',
  firelater_cache_discarded_fills_total: 'Reads not cached because an invalidation arrived while they ran',
} as const;

export type CacheCounter = keyof typeof COUNTERS;

const values = new Map<CacheCounter, Map<string, number>>();

export function countCache(name: CacheCounter, labels: Record<string, string> = {}, by = 1): void {
  const key = Object.entries(labels).map(([k, v]) => `${k}="${v.replace(/["\\\n]/g, '_')}"`).join(',');
  let series = values.get(name);
  if (!series) values.set(name, (series = new Map()));
  series.set(key, (series.get(key) ?? 0) + by);
}

const NAMESPACES = new Set([
  'applications', 'assets', 'audit', 'cab', 'catalog', 'changes', 'cloud', 'dashboard', 'data-security',
  'email', 'emergency-changes', 'groups', 'health', 'integrations', 'issues', 'kb', 'notifications', 'oncall',
  'problems', 'recertification', 'requests', 'search', 'shiftswaps', 'sla', 'storage', 'tenants', 'users',
  'vendors', 'workflows',
]);

/** Namespace of `cache:<tenant>:<namespace>:...`; anything unknown is `other`. */
export function cacheNamespace(key: string): string {
  const namespace = key.split(':')[2] ?? '';
  return NAMESPACES.has(namespace) ? namespace : 'other';
}

export function renderCacheMetrics(): string {
  const lines: string[] = [];
  for (const [name, help] of Object.entries(COUNTERS) as [CacheCounter, string][]) {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} counter`);
    for (const [labels, value] of values.get(name) ?? []) {
      lines.push(`${name}${labels ? `{${labels}}` : ''} ${value}`);
    }
  }
  return lines.join('\n') + '\n';
}

export function resetCacheMetrics(): void {
  values.clear();
}
