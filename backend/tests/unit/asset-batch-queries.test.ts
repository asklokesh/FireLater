import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import { pool } from '../../src/config/database.js';
import { assetService } from '../../src/services/asset.js';
import { tenantService } from '../../src/services/tenant.js';

const url = vi.hoisted(() => {
  if (process.env.RELEASE_TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.RELEASE_TEST_DATABASE_URL;
  return process.env.RELEASE_TEST_DATABASE_URL;
});

describe.skipIf(!url)('Asset batch queries against migrated tenant tables', () => {
  const slug = 'batch-' + Date.now().toString(36);
  const schema = tenantService.getSchemaName(slug);
  let ids: string[];
  let issue: string;
  let change: string;

  beforeAll(async () => {
    await tenantService.create({slug, name: 'Batch tests', adminName: 'Operator', adminEmail: 'admin@example.test',
      adminPassword: 'Test-Only-Strong-123!'});
    const result = await pool.query(`INSERT INTO ${schema}.assets
      (asset_tag,name,asset_type,category,status,warranty_expiry) VALUES
      ('A','Compute','hardware','server','active',CURRENT_DATE+5),
      ('B','Backup','hardware','server','maintenance',NULL),
      ('C','Runtime','software','application','active',NULL) RETURNING id`);
    ids = result.rows.map(row => row.id);
    issue = (await pool.query(`INSERT INTO ${schema}.issues (title,issue_number) VALUES ('Outage','ISS-A') RETURNING id`)).rows[0].id;
    change = (await pool.query(`INSERT INTO ${schema}.change_requests (title,change_number) VALUES ('Upgrade','CHG-A') RETURNING id`)).rows[0].id;
    await assetService.linkAssetToIssue(slug, ids[0], issue);
    await assetService.linkAssetToIssue(slug, ids[1], issue);
    await pool.query(`INSERT INTO ${schema}.asset_change_links(asset_id,change_id) VALUES($1,$2)`, [ids[0],change]);
  });

  afterAll(async () => {
    try { await tenantService.delete(slug); } finally { await pool.end(); }
  });

  it('loads issues for every supplied asset in a single query', async () => {
    const spy = vi.spyOn(pool, 'query');
    try {
      const items = await assetService.batchGetAssetIssues(slug, ids);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(items.get(ids[0])?.[0].id).toBe(issue);
      expect(items.get(ids[1])?.[0].id).toBe(issue);
    } finally { spy.mockRestore(); }
  });
  it('retains assets that have no incidents', async () => {
    expect((await assetService.batchGetAssetIssues(slug, ids)).get(ids[2])).toEqual([]);
  });
  it('performs no queries for empty ID lists', async () => {
    const spy = vi.spyOn(pool, 'query');
    try {
      expect((await assetService.batchGetAssetIssues(slug, [])).size).toBe(0);
      expect((await assetService.batchGetAssetChanges(slug, [])).size).toBe(0);
      expect(spy).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); }
  });
  it('loads actual change requests and includes assets without changes', async () => {
    const changes = await assetService.batchGetAssetChanges(slug, ids);
    expect(changes.get(ids[0])?.[0].id).toBe(change);
    expect(changes.get(ids[2])).toEqual([]);
  });
  it('returns a full total when results span multiple pages', async () => {
    const page = await assetService.listAssets(slug, {page:2,limit:1});
    expect(page.total).toBe(3);
    expect(page.assets).toHaveLength(1);
  });
  it('counts only assets matching filters, even beyond the last page', async () => {
    for (const page of [1, 4]) {
      expect((await assetService.listAssets(slug, {assetType:'hardware',page,limit:1})).total).toBe(2);
    }
  });
  it('computes asset and expiring warranty totals from persisted rows', async () => {
    expect(await assetService.getAssetStats(slug)).toMatchObject({total:3,expiringWarranties:1,expiringSoftware:0});
  });
  it('returns independent category, type and status counts', async () => {
    expect(await assetService.getAssetStats(slug)).toMatchObject({byCategory:{server:2,application:1},
      byType:{hardware:2,software:1}, byStatus:{maintenance:1,active:2}});
  });
  it('matches results returned by each individual issue query', async () => {
    const batch = await assetService.batchGetAssetIssues(slug, ids);
    for (const id of ids) expect(batch.get(id)).toEqual(await assetService.getAssetIssues(slug,id));
  });
});
