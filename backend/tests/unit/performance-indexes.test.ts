import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { Pool, type PoolClient } from 'pg';

const url = process.env.RELEASE_TEST_DATABASE_URL;

describe.skipIf(!url)('Migrated indexes and representative PostgreSQL query plans', () => {
  const pool = new Pool({connectionString:url});
  let db: PoolClient;

  beforeAll(async () => {
    db = await pool.connect();
    await db.query('BEGIN');
    // Temporary tables inherit the real definitions and indexes. All benchmark data is private to this connection.
    await db.query('CREATE TEMP TABLE bench_issues (LIKE tenant_template.issues INCLUDING ALL)');
    await db.query(`INSERT INTO bench_issues (issue_number,title,status,priority,created_at)
      SELECT 'IT-'||n, 'Benchmark', CASE WHEN n%50=0 THEN 'new' ELSE 'resolved' END,
        CASE WHEN n%400=0 THEN 'critical' ELSE 'medium' END, now()-n*interval '1 minute'
      FROM generate_series(1,12000) n`);
    await db.query('ANALYZE bench_issues');
  });
  afterAll(async () => {
    if (db) { await db.query('ROLLBACK'); db.release(); }
    await pool.end();
  });

  it.each([
    ['issues','idx_issues_status_created','(status, created_at DESC)'],
    ['issues','idx_issues_assigned_status','(assigned_to, status)'],
    ['issues','idx_issues_priority_status','(priority, status)'],
    ['service_requests','idx_service_requests_status_created','(status, created_at DESC)'],
    ['service_requests','idx_service_requests_requester_status','(requester_id, status)'],
    ['notifications','idx_notifications_user_unread','(user_id, read_at) WHERE (read_at IS NULL)'],
    ['notifications','idx_notifications_user_created','(user_id, created_at DESC)'],
    ['problem_issues','idx_problem_issues_problem_issue','(problem_id, issue_id)'],
    ['request_approvals','idx_request_approvals_request_status','(request_id, status)'],
  ])('%s has the %s lookup index', async (table,index,definition) => {
    const result = await db.query('SELECT indexdef FROM pg_indexes WHERE schemaname=$1 AND tablename=$2 AND indexname=$3',
      ['tenant_template',table,index]);
    expect(result.rows[0]?.indexdef).toContain(definition);
  });
  it('uses an ordered index for the recent incident queue', async () => {
    const result=await db.query("EXPLAIN (ANALYZE, FORMAT JSON) SELECT * FROM bench_issues WHERE status='new' ORDER BY created_at DESC LIMIT 10");
    const plan=JSON.stringify(result.rows[0]['QUERY PLAN']);
    expect(plan).toMatch(/Index (Only )?Scan/);
    expect(plan).not.toMatch(/Seq Scan/);
  });
  it('uses an index for selective dashboard counts', async () => {
    const result=await db.query("EXPLAIN (ANALYZE, FORMAT JSON) SELECT count(*) FROM bench_issues WHERE priority='critical' AND status='new'");
    expect(JSON.stringify(result.rows[0]['QUERY PLAN'])).toMatch(/Index (Only )?Scan/);
  });
});
