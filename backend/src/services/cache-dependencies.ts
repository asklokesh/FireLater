// ============================================
// CACHE DEPENDENCY GRAPH
// ============================================
// For each entity: which cached values can a change to one of its records alter?
// Patterns are relative to `cache:<tenant>:`. When a cached read starts showing
// another entity (a new JOIN or aggregate), add the edge here; see docs/CACHING.md.

export type CacheEntity =
  | 'user' | 'group' | 'application' | 'environment' | 'healthScore' | 'issue' | 'request'
  | 'change' | 'changeConfig' | 'problem' | 'catalogItem' | 'catalogCategory' | 'cloudCost';

export type CacheAction = 'create' | 'update' | 'delete';

export interface CacheEvent {
  tenant: string;
  entity: CacheEntity;
  action: CacheAction;
  /** The changed record: its UUID, plus any other id reads use (e.g. `REQ-00001`). Omit for many records. */
  ids?: string[];
  /** Changed fields, when known. */
  fields?: string[];
}

interface EntityDependencies {
  /** Own namespaces that are dropped whole. */
  namespaces?: string[];
  /** Lists and aggregates that any change can alter. */
  keys?: string[];
  /** Key of one record; only the changed record's is dropped. */
  record?: string;
  /** Cached values tagged `<entity>:<id>` show this record. */
  tagged?: boolean;
  /** Values that show this record's fields. A new record is in none of them. */
  embeddedIn?: {
    /** Skip when the changed fields are known and none of these is among them. */
    fields?: string[];
    keys: string[];
    /** Tagged record keys, dropped whole when the changed record is unknown. */
    taggedKeys?: string[];
  };
}

const DASHBOARD = {
  issue: ['dashboard:overview', 'dashboard:trends:issues:*', 'dashboard:issues:*', 'dashboard:sla:compliance',
    'dashboard:mobile:summary', 'dashboard:activity:*'],
  change: ['dashboard:overview', 'dashboard:trends:changes:*', 'dashboard:changes:upcoming:*',
    'dashboard:mobile:summary', 'dashboard:activity:*'],
  request: ['dashboard:overview', 'dashboard:requests:by-item:*', 'dashboard:mobile:summary', 'dashboard:activity:*'],
  health: ['dashboard:overview', 'dashboard:health:*', 'dashboard:mobile:summary'],
};

/** Ticket lists that show the names of the people, groups and applications on them. */
const TICKET_LISTS = ['issues:list:*', 'requests:list:*', 'changes:requests:list:*', 'problems:list:*'];

export const CACHE_DEPENDENCIES: Record<CacheEntity, EntityDependencies> = {
  user: {
    namespaces: ['users'],
    tagged: true,
    embeddedIn: {
      fields: ['name', 'email', 'status', 'avatarUrl'],
      keys: [...TICKET_LISTS, 'issues:worklogs:*', 'applications:list:*', 'assets:*', 'groups:*', 'cab:*',
        'emergency-changes:*', 'shiftswaps:*', 'integrations:*', 'workflows:*', 'storage:entity:*',
        'storage:attachment:*', 'audit:entity:*'],
      taggedKeys: ['requests:request:*'],
    },
  },
  group: {
    namespaces: ['groups'],
    tagged: true,
    embeddedIn: {
      fields: ['name'],
      keys: [...TICKET_LISTS, 'applications:list:*', 'catalog:items:*', 'oncall:schedules:*'],
      taggedKeys: ['requests:request:*'],
    },
  },
  application: {
    namespaces: ['applications'],
    keys: ['dashboard:overview', 'dashboard:health:*'],
    embeddedIn: {
      keys: ['issues:list:*', 'problems:list:*', 'changes:requests:list:*', 'emergency-changes:*',
        'health:scores:list:*', 'cloud:mapping_rules:list', 'dashboard:changes:upcoming:*'],
    },
  },
  environment: { namespaces: ['applications'] },
  healthScore: { namespaces: ['health'], keys: ['applications:list:*', ...DASHBOARD.health] },
  issue: { keys: ['issues:list:*', ...DASHBOARD.issue], record: 'issues:worklogs:{id}' },
  request: { keys: ['requests:list:*', ...DASHBOARD.request], record: 'requests:request:{id}', tagged: true },
  change: { namespaces: ['changes'], keys: ['emergency-changes:*', 'cab:*', ...DASHBOARD.change] },
  changeConfig: { namespaces: ['changes'] },
  problem: { namespaces: ['problems'] },
  catalogItem: {
    keys: ['catalog:items:list:*', 'catalog:categories:*', 'catalog:category:*'],
    record: 'catalog:items:item:{id}',
    tagged: true,
    embeddedIn: {
      keys: ['requests:list:*', 'dashboard:requests:by-item:*', 'dashboard:activity:*'],
      taggedKeys: ['requests:request:*'],
    },
  },
  catalogCategory: { namespaces: ['catalog'] },
  cloudCost: { keys: ['dashboard:cloud:costs:*'] },
};

/** Tags of a cached service request: the records whose fields it shows (the joins in requestService.findById). */
export function requestTags(value: unknown): string[] {
  const request = value as Partial<Record<
    'id' | 'requester_id' | 'requested_for_id' | 'assigned_to' | 'completed_by' | 'fulfillment_group_id'
    | 'catalog_item_id', string | null>>;
  const tag = (entity: CacheEntity, ...ids: (string | null | undefined)[]) =>
    ids.filter(Boolean).map((id) => `${entity}:${id}`);
  return [
    ...tag('request', request.id),
    ...tag('user', request.requester_id, request.requested_for_id, request.assigned_to, request.completed_by),
    ...tag('group', request.fulfillment_group_id),
    ...tag('catalogItem', request.catalog_item_id),
  ];
}

export interface InvalidationPlan {
  namespaces: string[];
  /** Full keys or `*` patterns, including the `cache:<tenant>:` prefix. */
  patterns: string[];
  /** `entity:id` tags whose entries are dropped. */
  tags: string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function planInvalidation(event: CacheEvent): InvalidationPlan {
  const dependencies = CACHE_DEPENDENCIES[event.entity];
  const ids = event.ids ?? [];
  // Without the record's UUID, assume any record of this entity may have changed.
  const known = ids.some((id) => UUID.test(id));
  const namespaces = dependencies.namespaces ?? [];
  const patterns = [...(dependencies.keys ?? [])];
  const tags = dependencies.tagged && known
    ? ids.filter((id) => UUID.test(id)).map((id) => `${event.entity}:${id}`)
    : [];

  if (dependencies.record) {
    for (const id of known ? ids : ['*']) patterns.push(dependencies.record.replace('{id}', id));
  }

  const embedded = dependencies.embeddedIn;
  const shownFieldChanged = !event.fields || !embedded?.fields
    || event.fields.some((field) => embedded.fields?.includes(field));
  if (embedded && event.action !== 'create' && shownFieldChanged) {
    patterns.push(...embedded.keys);
    if (!known) patterns.push(...(embedded.taggedKeys ?? []));
  }

  return {
    namespaces,
    patterns: [...new Set(patterns)]
      .filter((pattern) => !namespaces.includes(pattern.split(':')[0]))
      .map((pattern) => `cache:${event.tenant}:${pattern}`),
    // A record's own tag only matters when it is a tagged read; a create has none.
    tags: event.action === 'create' ? [] : tags,
  };
}
