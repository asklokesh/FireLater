import { beforeEach, describe, expect, it, vi } from 'vitest';
const query = vi.hoisted(() => vi.fn());
vi.mock('../../src/config/database.js', () => ({ pool: { query } }));
vi.mock('../../src/services/tenant.js', () => ({ tenantService: { getSchemaName: () => 'tenant_northstar' } }));
import { getMyWork } from '../../src/services/my-work.js';

describe('personal work queue', () => {
  beforeEach(() => query.mockReset());
  it('returns an empty queue without accessing a restricted module', async () => {
    expect(await getMyWork('northstar', 'operator', [], 'all', 1, 20)).toEqual({
      items: [], counts: {}, total: 0, page: 1, limit: 20,
    });
    expect(query).not.toHaveBeenCalled();
  });
  it('queries only permitted modules and scopes assignments to the signed-in user', async () => {
    query.mockResolvedValue({ rows: [{ items: [], counts: { issue: 3 }, total: 3 }] });
    await getMyWork('northstar', 'operator', ['issue'], 'issue', 2, 2);
    const [sql, values] = query.mock.calls[0];
    expect(sql).toContain('FROM tenant_northstar.issues');
    expect(sql).toContain('WHERE assigned_to = $1');
    expect(sql).not.toMatch(/service_requests|change_requests/);
    expect(values).toEqual(['operator', 'issue', 2, 2]);
  });
});
