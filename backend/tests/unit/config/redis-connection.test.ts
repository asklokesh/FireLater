import { describe, it, expect, vi } from 'vitest';

vi.mock('ioredis', () => ({
  default: vi.fn().mockImplementation(() => ({ on: vi.fn() })),
}));

// tests/setup.ts mocks config/redis.js globally; load the real module here.
const { buildRedisConnection, redisConnection } = await vi.importActual<
  typeof import('../../../src/config/redis.js')
>('../../../src/config/redis.js');

describe('buildRedisConnection', () => {
  it('carries the password from the URL', () => {
    const conn = buildRedisConnection('redis://:secret@host:6379');
    expect(conn.host).toBe('host');
    expect(conn.port).toBe(6379);
    expect(conn.password).toBe('secret');
    expect(conn.username).toBeUndefined();
  });

  it('passes on the user name and decodes a percent-encoded password', () => {
    const conn = buildRedisConnection('redis://app%40svc:p%40ss%2Fw%3Ard%25@host:6380');
    expect(conn.port).toBe(6380);
    expect(conn.username).toBe('app@svc');
    expect(conn.password).toBe('p@ss/w:rd%');
  });

  it('decodes a percent-encoded user name', () => {
    const conn = buildRedisConnection('redis://my%40app:pw@host:6379');
    expect(conn.username).toBe('my@app');
    expect(conn.password).toBe('pw');
    expect(conn.host).toBe('host');
    expect(conn.port).toBe(6379);
  });

  it('gives host and port only when the URL has no password', () => {
    const conn = buildRedisConnection('redis://localhost:6379');
    expect(conn.host).toBe('localhost');
    expect(conn.port).toBe(6379);
    expect('password' in conn).toBe(false);
    expect('username' in conn).toBe(false);
    expect(conn.maxRetriesPerRequest).toBe(3);
    expect(conn.enableReadyCheck).toBe(true);
    expect(buildRedisConnection('myhost:6390')).toMatchObject({ host: 'myhost', port: 6390 });
    expect(buildRedisConnection('redis://myhost').port).toBe(6379);
  });

  it('exports redisConnection built from config', () => {
    expect(redisConnection.host).toBe('localhost');
  });
});
