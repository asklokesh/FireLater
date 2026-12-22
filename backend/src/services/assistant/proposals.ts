import { randomUUID } from 'node:crypto';
import { redis } from '../../config/redis.js';
import { ConflictError } from '../../utils/errors.js';
import type { Owner } from './settings.js';
import type { PreparedAction } from './actions.js';

const TTL = 600;
const key = ({ tenantId, userId }: Owner, id: string) => `assistant:proposal:${tenantId}:${userId}:${id}`;

export async function propose(owner: Owner, action: PreparedAction) {
  const id = randomUUID();
  await redis.set(key(owner, id), JSON.stringify(action), 'EX', TTL);
  return { id, method: action.method, path: action.path, body: action.body, expiresAt: new Date(Date.now() + TTL * 1000).toISOString() };
}

export async function consume(owner: Owner, id: string): Promise<PreparedAction> {
  // Lua also supports Redis 6.0. Only a single caller can take the pending action.
  const value = await redis.eval("local v=redis.call('GET', KEYS[1]); if v then redis.call('DEL', KEYS[1]); end; return v", 1, key(owner, id));
  if (typeof value !== 'string') throw new ConflictError('This action expired or was already handled.');
  return JSON.parse(value) as PreparedAction;
}
