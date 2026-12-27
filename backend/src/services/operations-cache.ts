import { emitCacheEvent } from './cache-events.js';

const ENTITY = { issues: 'issue', requests: 'request', changes: 'change' } as const;

/** `ids`: the changed ticket's UUID (plus its number if reads may use it); omit for many tickets. */
export async function invalidateOperationalData(
  tenant: string, records: keyof typeof ENTITY, ids?: string[],
  action: 'create' | 'update' | 'delete' = 'update',
): Promise<void> {
  await emitCacheEvent({ tenant, entity: ENTITY[records], action, ids });
}
