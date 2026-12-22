import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import pg from 'pg';

/**
 * issues.source_ref against a real PostgreSQL: the repository's own migration
 * runner on an empty database, a tenant that predates migration 057, and an
 * issue raised from an inbound email.
 *
 * Runs only when ISSUE_SOURCE_REF_ADMIN_URL points at a throwaway server
 * (postgres://user@127.0.0.1:<port>/postgres); it creates and drops its own
 * database.
 */
const env = vi.hoisted(() => {
  const adminUrl = process.env.ISSUE_SOURCE_REF_ADMIN_URL;
  const database = `srcref_${process.pid}_${Date.now()}`;
  if (adminUrl) {
    const url = new URL(adminUrl);
    url.pathname = `/${database}`;
    process.env.DATABASE_URL = url.toString();
    process.env.LOG_LEVEL = 'fatal';
  }
  return { adminUrl, database, enabled: Boolean(adminUrl) };
});

const BACKEND = path.resolve(__dirname, '../..');

describe.skipIf(!env.enabled)('issues.source_ref (PostgreSQL)', () => {
  let pool: pg.Pool;
  let tenantService: typeof import('../../src/services/tenant.js')['tenantService'];
  let emailInbound: typeof import('../../src/services/email-inbound.js')['emailInboundService'];

  const migrate = () =>
    execFileSync('npx', ['tsx', 'src/migrations/run.ts'], {
      cwd: BACKEND,
      env: { ...process.env, JWT_SECRET: 'integration-test-secret-at-least-32-characters' },
      stdio: 'pipe',
    });
  const adminDb = async (sql: string) => {
    const client = new pg.Client({ connectionString: env.adminUrl });
    await client.connect();
    try {
      await client.query(sql);
    } finally {
      await client.end();
    }
  };
  const issuesColumns = async (schema: string) =>
    (
      await pool.query(
        `SELECT column_name, data_type, character_maximum_length, is_nullable, column_default
           FROM information_schema.columns
          WHERE table_schema = $1 AND table_name = 'issues' ORDER BY ordinal_position`,
        [schema]
      )
    ).rows;
  const hasSourceRef = async (schema: string) =>
    (await issuesColumns(schema)).some((c) => c.column_name === 'source_ref');
  const snapshot = async () => ({
    template: await issuesColumns('tenant_template'),
    fresh: await issuesColumns('tenant_fresh'),
    old: await issuesColumns('tenant_oldco'),
    indexes: (await pool.query(`SELECT schemaname, indexname FROM pg_indexes WHERE tablename = 'issues' ORDER BY 1, 2`)).rows,
  });

  const newTenant = (slug: string) =>
    tenantService.create({ name: slug, slug, adminEmail: `admin@${slug}.test`, adminName: 'Admin', adminPassword: 'Passw0rd!Passw0rd' });

  beforeAll(async () => {
    await adminDb(`CREATE DATABASE ${env.database}`);
    migrate();
    pool = (await import('../../src/config/database.js')).pool;
    tenantService = (await import('../../src/services/tenant.js')).tenantService;
    emailInbound = (await import('../../src/services/email-inbound.js')).emailInboundService;
  }, 120_000);

  afterAll(async () => {
    if (!env.enabled) return;
    await pool?.end();
    await adminDb(`DROP DATABASE IF EXISTS ${env.database} WITH (FORCE)`);
  });

  it('adds source_ref to tenant_template and to a tenant created afterwards', async () => {
    expect(await hasSourceRef('tenant_template')).toBe(true);
    await newTenant('fresh');
    expect(await hasSourceRef('tenant_fresh')).toBe(true);
  });

  it('adds the column to a tenant that predates the migration, and a second run changes nothing', async () => {
    await newTenant('oldco');
    // Put the database back the way it was before migration 057 existed.
    await pool.query('ALTER TABLE tenant_oldco.issues DROP COLUMN IF EXISTS source_ref');
    await pool.query(`DELETE FROM public.migrations WHERE name = '057_issue_source_ref'`);
    expect(await hasSourceRef('tenant_oldco')).toBe(false);

    migrate();
    expect(await hasSourceRef('tenant_oldco')).toBe(true);

    const before = await snapshot();
    migrate();
    // Run the migration body a second time as well, not only the runner's "nothing pending" path.
    await pool.query(`DELETE FROM public.migrations WHERE name = '057_issue_source_ref'`);
    migrate();
    expect(await snapshot()).toEqual(before);
  });

  it('creates an issue from an inbound email on a tenant that predates the migration', async () => {
    await pool.query('ALTER TABLE tenant_oldco.issues DROP COLUMN IF EXISTS source_ref');
    await pool.query(`DELETE FROM public.migrations WHERE name = '057_issue_source_ref'`);
    migrate();

    await emailInbound.createEmailConfig('oldco', { name: 'Support', emailAddress: 'support@oldco.test', provider: 'sendgrid' });
    const result = await emailInbound.processInboundEmail(
      'oldco',
      { from: 'Jane Doe <jane@customer.test>', to: 'support@oldco.test', subject: 'Printer is broken', textBody: 'It smells of smoke.' },
      'support@oldco.test'
    );
    expect(result).toMatchObject({ success: true, action: 'created_issue', issueNumber: expect.stringMatching(/^[A-Z]+-\d+$/) });

    const issue = (await pool.query('SELECT source, source_ref FROM tenant_oldco.issues WHERE id = $1', [result.issueId])).rows[0];
    expect(issue).toEqual({ source: 'email', source_ref: 'jane@customer.test' });
  });
});
