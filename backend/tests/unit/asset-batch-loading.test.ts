import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { pool } from '../../src/config/database.js';
import { assetService } from '../../src/services/asset.js';
import { tenantService } from '../../src/services/tenant.js';

const url = vi.hoisted(() => {
  if (process.env.RELEASE_TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.RELEASE_TEST_DATABASE_URL;
  return process.env.RELEASE_TEST_DATABASE_URL;
});

describe.skipIf(!url)('Asset Batch Relationship Loading', () => {
  const testTenantSlug = 'relationships-' + Date.now().toString(36);
  let assetIds: string[] = [];

  beforeAll(async () => {
    await tenantService.create({slug: testTenantSlug, name: 'Relationship test', adminName: 'Operator',
      adminEmail: 'admin@example.test', adminPassword: 'Test-Only-Strong-123!'});
    // Create test assets
    const asset1 = await assetService.createAsset(testTenantSlug, {
      name: 'Server 1',
      assetType: 'hardware',
      category: 'server',
    });

    const asset2 = await assetService.createAsset(testTenantSlug, {
      name: 'Server 2',
      assetType: 'hardware',
      category: 'server',
    });

    const asset3 = await assetService.createAsset(testTenantSlug, {
      name: 'VM 1',
      assetType: 'virtual',
      category: 'virtual_machine',
    });

    const asset4 = await assetService.createAsset(testTenantSlug, {
      name: 'VM 2',
      assetType: 'virtual',
      category: 'virtual_machine',
    });

    assetIds = [asset1.id, asset2.id, asset3.id, asset4.id];

    // Create relationships:
    // Server1 -> VM1 (hosts)
    // Server1 -> VM2 (hosts)
    // Server2 -> VM2 (backup_hosts)
    await assetService.createAssetRelationship(testTenantSlug, asset1.id, asset3.id, 'hosts');
    await assetService.createAssetRelationship(testTenantSlug, asset1.id, asset4.id, 'hosts');
    await assetService.createAssetRelationship(testTenantSlug, asset2.id, asset4.id, 'backup_hosts');
  });

  afterAll(async () => {
    try { await tenantService.delete(testTenantSlug); } finally { await pool.end(); }
  });

  describe('batchGetAssetRelationships', () => {
    it('should load all relationships in 2 queries instead of N queries', async () => {
      // Load relationships for all 4 assets
      const relationshipsMap = await assetService.batchGetAssetRelationships(
        testTenantSlug,
        assetIds
      );

      expect(relationshipsMap.size).toBe(4);

      // Server1 should have 2 children (VM1, VM2)
      const server1Rels = relationshipsMap.get(assetIds[0]);
      expect(server1Rels).toBeDefined();
      expect(server1Rels!.parents).toHaveLength(0);
      expect(server1Rels!.children).toHaveLength(2);
      expect(server1Rels!.children.map(c => c.relationship_type).sort()).toEqual([
        'hosts',
        'hosts',
      ]);

      // Server2 should have 1 child (VM2 as backup)
      const server2Rels = relationshipsMap.get(assetIds[1]);
      expect(server2Rels).toBeDefined();
      expect(server2Rels!.parents).toHaveLength(0);
      expect(server2Rels!.children).toHaveLength(1);
      expect(server2Rels!.children[0].relationship_type).toBe('backup_hosts');

      // VM1 should have 1 parent (Server1)
      const vm1Rels = relationshipsMap.get(assetIds[2]);
      expect(vm1Rels).toBeDefined();
      expect(vm1Rels!.parents).toHaveLength(1);
      expect(vm1Rels!.parents[0].relationship_type).toBe('hosts');
      expect(vm1Rels!.children).toHaveLength(0);

      // VM2 should have 2 parents (Server1 and Server2)
      const vm2Rels = relationshipsMap.get(assetIds[3]);
      expect(vm2Rels).toBeDefined();
      expect(vm2Rels!.parents).toHaveLength(2);
      expect(vm2Rels!.parents.map(p => p.relationship_type).sort()).toEqual([
        'backup_hosts',
        'hosts',
      ]);
      expect(vm2Rels!.children).toHaveLength(0);
    });

    it('should return empty map for empty input', async () => {
      const relationshipsMap = await assetService.batchGetAssetRelationships(testTenantSlug, []);

      expect(relationshipsMap.size).toBe(0);
    });

    it('should return empty arrays for assets with no relationships', async () => {
      // Create asset with no relationships
      const isolatedAsset = await assetService.createAsset(testTenantSlug, {
        name: 'Isolated Server',
        assetType: 'hardware',
        category: 'server',
      });

      const relationshipsMap = await assetService.batchGetAssetRelationships(testTenantSlug, [
        isolatedAsset.id,
      ]);

      expect(relationshipsMap.size).toBe(1);
      const rels = relationshipsMap.get(isolatedAsset.id);
      expect(rels).toBeDefined();
      expect(rels!.parents).toEqual([]);
      expect(rels!.children).toEqual([]);
    });

    it('should handle mixed assets (some with relationships, some without)', async () => {
      // Create asset with no relationships
      const isolatedAsset = await assetService.createAsset(testTenantSlug, {
        name: 'Isolated Server',
        assetType: 'hardware',
        category: 'server',
      });

      // Query for Server1 (has children) and isolated asset (no relationships)
      const relationshipsMap = await assetService.batchGetAssetRelationships(testTenantSlug, [
        assetIds[0],
        isolatedAsset.id,
      ]);

      expect(relationshipsMap.size).toBe(2);

      // Server1 should have children
      const server1Rels = relationshipsMap.get(assetIds[0]);
      expect(server1Rels!.children.length).toBeGreaterThan(0);

      // Isolated asset should have empty arrays
      const isolatedRels = relationshipsMap.get(isolatedAsset.id);
      expect(isolatedRels!.parents).toEqual([]);
      expect(isolatedRels!.children).toEqual([]);
    });

    it('should include asset names in relationship data', async () => {
      const relationshipsMap = await assetService.batchGetAssetRelationships(
        testTenantSlug,
        assetIds
      );

      // VM1 relationship should include parent asset name
      const vm1Rels = relationshipsMap.get(assetIds[2]);
      expect(vm1Rels!.parents[0].parent_asset_name).toBe('Server 1');
      expect(vm1Rels!.parents[0].child_asset_name).toBe('VM 1');
    });
  });

  describe('Performance comparison', () => {
    it('should be more efficient than sequential calls', async () => {
      // This test demonstrates the N+1 problem that batch loading solves
      // We don't measure actual time, but we verify behavior

      // Batch loading: 2 queries total
      const queries = vi.spyOn(pool, 'query');
      const batchResult = await assetService.batchGetAssetRelationships(
        testTenantSlug,
        assetIds
      );
      expect(queries).toHaveBeenCalledTimes(2);
      queries.mockClear();

      // Sequential loading: 2*N queries (2 per asset)

      const sequentialResults = await Promise.all(
        assetIds.map(id => assetService.getAssetRelationships(testTenantSlug, id))
      );
      expect(queries).toHaveBeenCalledTimes(2 * assetIds.length);
      queries.mockRestore();

      // Verify both methods produce the same data
      for (let i = 0; i < assetIds.length; i++) {
        const batchData = batchResult.get(assetIds[i]);
        const seqData = sequentialResults[i];

        expect(batchData!.parents.length).toBe(seqData.parents.length);
        expect(batchData!.children.length).toBe(seqData.children.length);
      }

    });
  });
});
