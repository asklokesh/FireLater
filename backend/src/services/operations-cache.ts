import { cacheService } from '../utils/cache.js';

export async function invalidateOperationalData(tenant: string, records: 'issues' | 'requests' | 'changes'): Promise<void> {
  await Promise.all([
    cacheService.invalidateTenant(tenant, records),
    cacheService.invalidateTenant(tenant, 'dashboard'),
  ]);
}
