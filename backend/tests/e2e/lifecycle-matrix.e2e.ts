import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { expect, test } from './workspace';

// Each cell starts with a separate fixture row and exercises the normal authenticated route.
const matrices: Record<string, Record<string, string[]>> = {
  issues: {
    new: ['assigned', 'in_progress', 'closed'], assigned: ['in_progress', 'pending', 'resolved', 'closed'],
    in_progress: ['pending', 'resolved', 'closed'], pending: ['in_progress', 'resolved', 'closed'],
    resolved: ['closed', 'in_progress'], closed: ['in_progress'],
  },
  problems: {
    new: ['assigned', 'investigating', 'closed'], assigned: ['investigating', 'closed'],
    investigating: ['root_cause_identified', 'closed'], root_cause_identified: ['known_error', 'resolved', 'investigating'],
    known_error: ['resolved', 'closed'], resolved: ['closed', 'investigating'], closed: ['investigating'],
  },
  changes: {
    draft: ['submitted', 'cancelled'], submitted: ['approved', 'rejected', 'cancelled'],
    review: ['approved', 'rejected', 'cancelled'], approved: ['scheduled', 'cancelled'],
    scheduled: ['implementing', 'cancelled'], implementing: ['completed', 'failed', 'rolled_back'],
    completed: [], failed: [], rolled_back: [], rejected: [], cancelled: [],
  },
  requests: {
    submitted: ['in_progress', 'cancelled'], pending_approval: ['cancelled'], approved: ['in_progress', 'cancelled'],
    in_progress: ['completed', 'cancelled'], completed: [], rejected: [], cancelled: [],
  },
};
const changeActions: Record<string, string> = {
  submitted: 'submit', approved: 'approve', rejected: 'reject', scheduled: 'schedule', implementing: 'start',
  completed: 'complete', failed: 'fail', rolled_back: 'rollback', cancelled: 'cancel',
};
const fulfillmentActions: Record<string, string> = { in_progress: 'start', completed: 'complete', cancelled: 'cancel' };
for (const [type, rules] of Object.entries(matrices)) {
  test(type + ' lifecycle actions preserve record and history across the state matrix', async ({ operator, request }) => {
    test.skip(!process.env.RELEASE_TEST_DATABASE_URL, 'The matrix needs a disposable database to initialize each case.');
    test.setTimeout(90_000);
    const db = new Pool({ connectionString: process.env.RELEASE_TEST_DATABASE_URL });
    const schema = 'tenant_' + operator.slug.replaceAll('-', '_');
    const singular = { issues: 'issue', problems: 'problem', changes: 'change', requests: 'request' }[type]!;
    const table = { issues: 'issues', problems: 'problems', changes: 'change_requests', requests: 'service_requests' }[type]!;
    const actions: Record<string, string> = type === 'changes' ? changeActions : type === 'requests' ? fulfillmentActions :
      Object.fromEntries(Object.keys(rules).map(status => [status, 'status']));
    const columns = type === 'problems' ? 'title, root_cause, root_cause_identified_at' :
      type === 'requests' ? 'requester_id' : 'title';
    const seed = type === 'problems' ? "'Fixture', 'Documented cause', NOW()" : type === 'requests' ? '$3::uuid' : "'Fixture'";
    const history = schema + '.' + singular + '_status_history';
    const headers = operator.headers;
    try {
      for (const [from, allowed] of Object.entries(rules)) {
        for (const [to, action] of Object.entries(actions)) {
          const args = [randomUUID(), from];
          if (type === 'requests') args.push(operator.userId);
          const { rows: [row] } = await db.query(
            `INSERT INTO ${schema}.${table} (${singular}_number, status, ${columns}) VALUES ($1, $2, ${seed}) RETURNING id`, args,
          );
          const path = '/v1/' + type + '/' + row.id;
          const cancellation = type === 'changes' && action === 'cancel';
          const response = await request.fetch(cancellation ? path : path + '/' + action, {
            method: cancellation ? 'DELETE' : type === 'problems' ? 'PUT' : 'POST', headers,
            data: { status: to, reason: 'Review', notes: 'Review', outcomeNotes: 'Review' },
          });
          const accepted = allowed.includes(to);
          const label = type + ': ' + from + ' to ' + to;
          expect(response.status(), label + ' ' + (await response.text()).slice(0, 160)).toBe(accepted ? cancellation ? 204 : 200 : 400);
          const persisted = await db.query(`SELECT status FROM ${schema}.${table} WHERE id=$1`, [row.id]);
          expect(persisted.rows[0].status, label).toBe(accepted ? to : from);
          const audit = await db.query(`SELECT from_status, to_status, changed_by FROM ${history} WHERE ${singular}_id=$1`, [row.id]);
          expect(audit.rows, label).toEqual(accepted ? [{ from_status: from, to_status: to, changed_by: operator.userId }] : []);
        }
      }
    } finally {
      await db.end();
    }
  });
}
