import { describe, expect, it, vi } from 'vitest';
vi.unmock('@aws-sdk/client-s3');
vi.unmock('@aws-sdk/s3-request-presigner');
vi.mock('../../../src/config/index.js', () => ({
  config: {
    s3: {
      endpoint: 'http://storage:9000',
      publicEndpoint: 'http://127.0.0.1:9000',
      region: 'us-east-1',
      bucket: 'fixture',
      accessKey: 'fixture',
      secretKey: 'local-test-only',
      forcePathStyle: true,
    },
  },
}));
vi.mock('../../../src/utils/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('../../../src/config/database.js', () => ({ pool: {} }));
vi.mock('../../../src/services/tenant.js', () => ({ tenantService: {} }));
vi.mock('../../../src/utils/cache.js', () => ({
  cacheService: { invalidate: vi.fn().mockResolvedValue(1) },
}));

import { storageService } from '../../../src/services/storage.js';
import { cacheService } from '../../../src/utils/cache.js';

describe('browser direct uploads', () => {
  it('signs the public PUT with the expected length without precomputing a checksum for the missing body', async () => {
    const signed = await storageService.generateUploadUrl(
      'workspace',
      'issue',
      'record',
      'hello.txt',
      'text/plain',
      10,
    );
    const url = new URL(signed.uploadUrl);
    expect(signed.method).toBe('PUT');
    expect(url.origin).toBe('http://127.0.0.1:9000');
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toContain('content-length');
    expect(url.searchParams.has('x-amz-checksum-crc32')).toBe(false);
  });
  it('invalidates the same record list and storage totals after an upload', async () => {
    await storageService.invalidateUploadCaches('workspace', 'issue', 'record');
    expect(cacheService.invalidate).toHaveBeenCalledWith('cache:workspace:storage:entity:issue:record');
    expect(cacheService.invalidate).toHaveBeenCalledWith('cache:workspace:storage:usage');
  });
});
