// Default wording for ticket notification events. Tenants override it with rows
// in notification_templates (the same event names).

export interface TicketTemplate {
  subject: string;
  body: string;
}

export const TICKET_TEMPLATES: Record<string, TicketTemplate> = {
  'issue.created': { subject: 'New Issue: {{issue_number}}', body: 'A new issue has been created: {{title}}' },
  'issue.assigned': { subject: 'Issue Assigned: {{issue_number}}', body: 'You have been assigned to issue: {{title}}' },
  'issue.commented': {
    subject: 'New Comment: {{issue_number}}',
    body: '{{actor_name}} commented on issue: {{title}}\n\n{{comment}}',
  },
  'issue.internal_comment': {
    subject: '{{issue_number}}: {{title}}',
    body: '{{actor_name}} added an internal note on issue: {{title}}\n\n{{comment}}',
  },
  'issue.resolved': { subject: 'Issue Resolved: {{issue_number}}', body: 'Issue {{title}} has been resolved' },
  'issue.closed': { subject: 'Issue Closed: {{issue_number}}', body: 'Issue {{title}} has been closed' },
  'issue.reopened': { subject: 'Issue Reopened: {{issue_number}}', body: 'Issue {{title}} has been reopened' },
  'request.submitted': {
    subject: 'Request Submitted: {{request_number}}',
    body: 'Your request {{title}} has been submitted',
  },
  'request.assigned': {
    subject: 'Request Assigned: {{request_number}}',
    body: 'You have been assigned to request: {{title}}',
  },
  'request.commented': {
    subject: 'New Comment: {{request_number}}',
    body: '{{actor_name}} commented on request: {{title}}\n\n{{comment}}',
  },
  'request.internal_comment': {
    subject: '{{request_number}}: {{title}}',
    body: '{{actor_name}} added an internal note on request: {{title}}\n\n{{comment}}',
  },
  'request.approved': { subject: 'Request Approved: {{request_number}}', body: 'Your request {{title}} has been approved' },
  'request.rejected': { subject: 'Request Rejected: {{request_number}}', body: 'Your request {{title}} has been rejected' },
  'request.completed': {
    subject: 'Request Completed: {{request_number}}',
    body: 'Your request {{title}} has been completed',
  },
  'request.cancelled': {
    subject: 'Request Cancelled: {{request_number}}',
    body: 'Request {{title}} has been cancelled',
  },
  'request.reopened': { subject: 'Request Reopened: {{request_number}}', body: 'Request {{title}} has been reopened' },
  'approval.pending': {
    subject: 'Approval Required: {{request_number}}',
    body: 'A request needs your approval: {{title}}',
  },
};

/** Headline of a bulk summary: "<count> <phrase>". */
export const SUMMARY_PHRASES: Record<string, string> = {
  'issue.assigned': 'issues assigned to you',
  'issue.resolved': 'issues resolved',
  'issue.closed': 'issues closed',
  'issue.reopened': 'issues reopened',
  'request.assigned': 'requests assigned to you',
  'request.approved': 'requests approved',
  'request.rejected': 'requests rejected',
  'request.completed': 'requests completed',
  'request.cancelled': 'requests cancelled',
  'request.reopened': 'requests reopened',
};

/**
 * Marks the subject of an internal-note email. A reply carries it back, and
 * inbound processing then stores the reply as internal too.
 */
export const INTERNAL_SUBJECT_MARKER = '[Internal note]';

const LEGACY_EVENT_TYPES: Record<string, string> = { issue_assigned: 'issue.assigned' };

/** Older jobs and callers used underscores; events are named `<entity>.<event>`. */
export function normalizeEventType(type: string): string {
  return LEGACY_EVENT_TYPES[type] ?? type;
}
