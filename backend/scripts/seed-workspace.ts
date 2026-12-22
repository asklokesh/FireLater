import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pool } from '../src/config/database.js';
import { redis } from '../src/config/redis.js';
import { tenantService } from '../src/services/tenant.js';

async function seed() {
  const password = process.env.LOCAL_WORKSPACE_PASSWORD;
  const db = new URL(process.env.DATABASE_URL || '');
  if (process.env.NODE_ENV !== 'development' || db.hostname !== '127.0.0.1' || !password) {
    throw new Error('Run this sample through the local development launcher.');
  }
  const email = 'operator@northstar.example';
  const tenant = await tenantService.findBySlug('northstar');
  if (!tenant) {
    await tenantService.create({ name: 'Northstar Systems', slug: 'northstar', adminEmail: email,
      adminName: 'Alex Morgan', adminPassword: password });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL search_path = tenant_northstar, public');
    const owner = await client.query('SELECT id FROM users WHERE email = $1', [email]);
    if (!owner.rowCount) throw new Error('The existing northstar workspace belongs to a different account.');
    const workspace = await client.query("SELECT settings FROM public.tenants WHERE slug='northstar' FOR UPDATE");
    if (!workspace.rows[0].settings.localSampleVersion) {
      await client.query(await readFile(join(__dirname, 'sample-workspace.sql'), 'utf8'));
      await client.query(`UPDATE public.tenants SET settings = settings || '{"localSampleVersion":1}'
                          WHERE slug='northstar'`);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

seed().catch(error => { console.error(error.message); process.exitCode = 1; })
  .finally(async () => { await redis.quit(); await pool.end(); });
