import { Pool } from 'pg';
import { logger } from '../utils/logger.js';
import { queryMonitor } from '../lib/query-monitor/monitor.js';

const originalPool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: parseInt(process.env.DB_POOL_MAX_CONNECTIONS || '20'),
  min: parseInt(process.env.DB_POOL_MIN_CONNECTIONS || '5'),
  idleTimeoutMillis: parseInt(process.env.DB_POOL_IDLE_TIMEOUT || '30000'),
  connectionTimeoutMillis: parseInt(process.env.DB_POOL_CONNECTION_TIMEOUT || '5000'),
  query_timeout: parseInt(process.env.DB_QUERY_TIMEOUT || '30000'),
  statement_timeout: parseInt(process.env.DB_STATEMENT_TIMEOUT || '30000'),
});

// pg evicts failed idle connections. The listener lets the next checkout reconnect after a primary switch.
originalPool.on('error', (err) => {
  logger.warn({ err }, 'Idle PostgreSQL connection disconnected');
});

// Time, count and explain every query (see docs/DATABASE_PERFORMANCE.md).
queryMonitor.attach(originalPool);

const pool = originalPool;

export async function testConnection(): Promise<boolean> {
  try {
    const client = await pool.connect();
    try {
      await client.query('SELECT 1');
      return true;
    } finally {
      client.release();
    }
  } catch (_error) {
    return false;
  }
}

export async function closeDatabase(): Promise<void> {
  await pool.end();
}

export { pool };