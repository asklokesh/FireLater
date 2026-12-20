import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/**
 * issues.source_ref (migration 042) on a real PostgreSQL database.
 *
 * Runs only when EMAIL_DB_TEST_URL points at a PostgreSQL database; it applies
 * the full migrations runner (src/migrations/run.ts, which includes
 * migration042IssuesSourceRef) before creating and dropping its own tenant.
 * Skipped otherwise.
 */
const DB_URL = process.env.EMAIL_DB_TEST_URL;
if (DB_URL) process.env.DATABASE_URL = DB_URL;

const BACKEND = fileURLToPath(new URL('../..', import.meta.url));

/** Runs src/migrations/run.ts (the `migrations` list) in its own process: it executes on import and closes the pool. */
const runMigrations = () =>
  execFileSync('npx', ['tsx', 'src/migrations/run.ts'], {
    cwd: BACKEND,
    env: {
      ...process.env,
      DATABASE_URL: DB_URL,
      JWT_SECRET: process.env.JWT_SECRET ?? 'integration-test-secret-at-least-32-characters',
    },
    stdio: 'pipe',
  });

describe.skipIf(!DB_URL)('issues.source_ref on PostgreSQL', () => {
  const slug = `srcref${Date.now().toString(36)}`;
  const schema = `tenant_${slug}`;
  let pool: typeof import('../../src/config/database.js')['pool'];
  let tenantService: typeof import('../../src/services/tenant.js')['tenantService'];
  let emailInboundService: typeof import('../../src/services/email-inbound.js')['emailInboundService'];
  let migrate: typeof import('../../src/migrations/042_issues_source_ref.js')['migration042IssuesSourceRef'];

  const hasColumn = async (s: string) =>
    (
      await pool.query(
        `SELECT 1 FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'issues' AND column_name = 'source_ref'`,
        [s]
      )
    ).rowCount === 1;

  beforeAll(async () => {
    runMigrations();
    pool = (await import('../../src/config/database.js')).pool;
    tenantService = (await import('../../src/services/tenant.js')).tenantService;
    emailInboundService = (await import('../../src/services/email-inbound.js')).emailInboundService;
    migrate = (await import('../../src/migrations/042_issues_source_ref.js')).migration042IssuesSourceRef;
    await tenantService.create({
      name: 'Source ref test',
      slug,
      adminEmail: `admin@${slug}.test`,
      adminName: 'Admin',
      adminPassword: 'Str0ng!Passw0rd#2026',
    });
  });

  afterAll(async () => {
    if (!pool) return;
    await tenantService.delete(slug).catch(() => undefined);
    await pool.end();
  });

  it('has the column in tenant_template and in a tenant created from it', async () => {
    expect(await hasColumn('tenant_template')).toBe(true);
    expect(await hasColumn(schema)).toBe(true);
  });

  it('adds the column to a tenant created before the migration, and a second run changes nothing', async () => {
    await pool.query(`ALTER TABLE ${schema}.issues DROP COLUMN source_ref`);
    expect(await hasColumn(schema)).toBe(false);
    await migrate(pool);
    expect(await hasColumn(schema)).toBe(true);
    const snapshot = async () =>
      (
        await pool.query(
          `SELECT table_schema, column_name, data_type, character_maximum_length
           FROM information_schema.columns WHERE table_name = 'issues' AND table_schema LIKE 'tenant\\_%'
           ORDER BY 1, ordinal_position`
        )
      ).rows;
    const before = await snapshot();
    await migrate(pool);
    expect(await snapshot()).toEqual(before);
  });

  it('running the migrations runner again changes nothing', async () => {
    const columns = async () =>
      (
        await pool.query(
          `SELECT table_schema, column_name, data_type FROM information_schema.columns
           WHERE table_name = 'issues' AND table_schema LIKE 'tenant\\_%' ORDER BY 1, ordinal_position`
        )
      ).rows;
    const before = await columns();
    runMigrations();
    expect(await columns()).toEqual(before);
    expect(await hasColumn(schema)).toBe(true);
    expect(await hasColumn('tenant_template')).toBe(true);
  });

  it('creates an issue from an inbound email', async () => {
    await emailInboundService.createEmailConfig(slug, {
      name: 'Support',
      emailAddress: `support@${slug}.test`,
      provider: 'sendgrid',
      spamFilterEnabled: false,
    });
    const result = await emailInboundService.processInboundEmail(
      slug,
      { from: 'Jane <jane@customer.test>', to: `support@${slug}.test`, subject: 'Printer broken', textBody: 'help' },
      `support@${slug}.test`
    );
    expect(result.action).toBe('created_issue');
    const row = (
      await pool.query(`SELECT source, source_ref FROM ${schema}.issues WHERE id = $1`, [result.issueId])
    ).rows[0];
    expect(row).toEqual({ source: 'email', source_ref: 'jane@customer.test' });
  });
});
