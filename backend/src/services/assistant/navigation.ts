import { BadRequestError } from '../../utils/errors.js';

export const workspaceAreas: Record<string, string> = {
  'my-work': '/my-work', dashboard: '/dashboard', issues: '/issues', problems: '/problems', applications: '/applications',
  requests: '/requests', changes: '/changes', catalog: '/catalog', kb: '/knowledge-base', oncall: '/oncall',
  assets: '/assets', cloud: '/cloud', health: '/applications', reports: '/reports', search: '/search',
  users: '/admin/users', groups: '/admin/groups', roles: '/admin/roles', workflows: '/admin/workflows',
  sla: '/admin/sla', settings: '/admin/settings', integrations: '/admin/integrations', email: '/admin/email',
  'vendor-risk': '/admin/vendor-risk', 'maker-checker': '/admin/maker-checker', pam: '/admin/pam',
  recertification: '/admin/access-recertification', 'compliance-reports': '/admin/compliance-reports',
  'data-security': '/admin/data-security', sod: '/admin/sod-policies', audit: '/admin/audit-logs',
  'regulatory-sla': '/admin/sla', 'emergency-changes': '/changes', notifications: '/dashboard',
  attachments: '/issues', bulk: '/issues', migration: '/admin/import', sso: '/admin/sso', directory: '/admin/directory',
};
export const destinations = {
  ...workspaceAreas,
  'new-user': '/admin/users/new', 'issue-detail': '/issues/:id', 'issue-edit': '/issues/:id/edit', 'new-issue': '/issues/new',
  'problem-detail': '/problems/:id', 'new-problem': '/problems/new',
  'change-detail': '/changes/:id', 'new-change': '/changes/new', 'change-calendar': '/changes/calendar', 'cab-meetings': '/changes/cab',
  'cab-invitation': '/my-work/cab/:id',
  'request-detail': '/requests/:id', approvals: '/requests/approvals', 'catalog-item': '/catalog/:id',
  'application-detail': '/applications/:id', 'application-edit': '/applications/:id/edit', 'new-application': '/applications/new',
  article: '/knowledge-base/:id', 'new-article': '/knowledge-base/new', 'oncall-schedule': '/oncall/schedules/:id', 'new-oncall-schedule': '/oncall/schedules/new',
  'cloud-account': '/cloud/accounts/:id', 'new-cloud-account': '/cloud/accounts/new', 'cloud-resource': '/cloud/resources/:id',
  'report-detail': '/reports/:id', 'report-builder': '/reports/builder', 'schedule-report': '/reports/:id/schedule',
  'edit-report-schedule': '/reports/:id/schedule/:scheduleId', 'search-analytics': '/search/analytics',
  // A page only: not a workspace area, so the assistant cannot send SQL text or plans to a model.
  'query-performance': '/admin/query-performance',
} as Record<string,string>;

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

export function visibleDestinations(roles: string[]) {
  return Object.entries(destinations).filter(([, path]) => !path.startsWith('/admin/') || roles.includes('admin'));
}

export function openWorkspace(area: string, roles: string[], params: Record<string, string> = {}) {
  const path = visibleDestinations(roles).find(([key]) => key === area)?.[1];
  if (!path) throw new BadRequestError('Choose an available workspace destination.');
  const expected = [...path.matchAll(/:(\w+)/g)].map(match => match[1]);
  if (expected.some(name => !uuid.test(params[name] ?? '')) || Object.keys(params).some(name => !expected.includes(name))) {
    throw new BadRequestError('Supply the resolved record UUID for each named path parameter.');
  }
  return { label: 'Open workspace', href: path.replace(/:(\w+)/g, (_, name: string) => params[name]) };
}

export function workspaceLink(path: string, roles: string[], data?: unknown) {
  const pathname = path.split('?')[0];
  const invitationId = /^\/v1\/changes\/cab-invitations\/([^/]+)$/.exec(pathname)?.[1];
  if (invitationId && uuid.test(invitationId)) return [{ label: 'Open CAB invitation', href: '/my-work/cab/' + invitationId }];
  const area = pathname.split('/')[2];
  if (!Object.hasOwn(workspaceAreas, area)) return [];
  if (workspaceAreas[area].startsWith('/admin/') && !roles.includes('admin')) return [];
  const root = data && typeof data === 'object' ? data as Record<string, unknown> : {};
  const obj = root.data ?? root.issue ?? root.problem ?? root.change ?? root.application ?? root.request ?? root;
  const id = obj && typeof obj === 'object' && 'id' in obj && typeof obj.id === 'string' && uuid.test(obj.id) ? obj.id : '';
  const detail = id && ['issues', 'problems', 'changes', 'applications', 'requests', 'kb'].includes(area);
  return [{ label: detail ? 'Open record' : 'Open workspace', href: workspaceAreas[area] + (detail ? '/' + id : '') }];
}
