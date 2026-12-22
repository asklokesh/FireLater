# Workspace workflow rules

Open **Administration → Workflows** to create a rule for incidents, problems, changes or service requests. Choose an event, add conditions, then arrange actions in the order they should run. For example, an incident creation rule can match critical priority, assign the incident to an on-call group and add an internal comment. Save it as active to start processing future events.

| Event | When it runs |
| --- | --- |
| On Create | The workspace inserts a new business record. |
| On Update | One or more tracked fields change on an existing record. Status and assignment changes also qualify. |
| On Status Change | The persisted status changes. |
| On Assignment | The assignee, implementer or assignment group changes. |

The four triggers apply to both individual records and bulk operations. A rolled-back operation creates no events. Updates that only touch timestamps, calculate SLA metrics or repeat the current values create no events. Importing historical records does not launch rules. Workflow-generated writes do not recursively launch additional rules.

## Actions and permissions

The editor offers the fields and actions available for the selected record type and the current user. Rules can update supported record fields, change priority, assign users or groups, transition status, add comments and deliver in-app notifications to named workspace members. Incident rules can escalate through the configured on-call policy. A target escalation level makes repeated requests for that level idempotent. Approval decisions require the designated human approval workflow.

The worker rechecks the most recent editor’s active account and permissions before applying effects. A rule can therefore stop working if its editor is deactivated or loses a required permission. Editing or disabling a rule also revokes pending work captured under its earlier definition.

## Execution and troubleshooting

The API records each event in PostgreSQL in the same transaction as the business change. The scheduler checks for work every two seconds. Rules evaluate the fields captured when the event occurred. Status transitions validate the current record before applying the change.

Rules run by execution order. An enabled **Stop on match** setting ends further evaluation for that event once its conditions match. Each matching rule commits its actions and execution log together. If an action fails, the worker rolls back that rule’s actions and records the error. Concurrent workers coordinate through database row locks. A restart can resume an uncommitted event without repeating committed database effects.

Use **Execution Logs** for the affected record or rule. A logged permission error calls for an active editor with the required record rights. A transition error indicates that the current record state or required information no longer permits the requested destination. An assignment error can indicate that a configured user is inactive or a group was removed.

## API and verification

Use `GET /v1/workflows/fields/:entityType` and `GET /v1/workflows/actions/:entityType` to discover the current editor’s options. `POST /v1/workflows/rules` creates a definition and `PATCH /v1/workflows/rules/:id` updates it. The rule test endpoint evaluates conditions without applying actions. Filter execution logs with `GET /v1/workflows/logs?entityId=<record UUID>`.

Run `QA_DATABASE_MATCH=workflow-events python3 scripts/test-local.py database` to exercise the production handlers and worker against disposable PostgreSQL and Redis. The suite covers all four record types, a populated workspace upgrade, concurrent delivery, permission revocation and multi-action rollback. [Integration suite](../backend/tests/integration/workflow-events.db.test.ts)
