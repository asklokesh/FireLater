import type { WorkspaceLink } from './assistant-api';

const destinations: Array<[string, string, ...string[]]> = [
  ['/dashboard', 'Dashboard', 'overview', 'workspace'],
  ['/my-work', 'My work', 'assigned work', 'my assignments'],
  ['/my-tasks', 'My tasks', 'fulfillment tasks'],
  ['/issues', 'Issues', 'incidents', 'issue queue'],
  ['/issues/new', 'New issue', 'new incident'],
  ['/problems', 'Problems'], ['/problems/new', 'New problem'],
  ['/changes', 'Changes'], ['/changes/new', 'New change'],
  ['/changes/calendar', 'Change calendar', 'calendar'], ['/changes/cab', 'CAB meetings', 'cab'],
  ['/requests', 'Service requests', 'requests'],
  ['/requests/approvals', 'Request approvals', 'my approvals', 'approvals'],
  ['/catalog', 'Service catalog', 'catalog'], ['/applications', 'Applications'],
  ['/applications/new', 'New application'], ['/assets', 'Assets'],
  ['/knowledge-base', 'Knowledge base', 'knowledge'], ['/knowledge-base/new', 'New article'],
  ['/oncall', 'On-call', 'on call', 'on-call schedules'], ['/oncall/schedules/new', 'New on-call schedule'], ['/cloud', 'Cloud', 'cloud resources'], ['/cloud/accounts/new', 'Add cloud account', 'new cloud account'],
  ['/reports', 'Reports'], ['/reports/builder', 'Report builder'], ['/search', 'Search'],
  ['/search/analytics', 'Search analytics'],
  ['/admin/users', 'Users'], ['/admin/users/new', 'Add user', 'new user'], ['/admin/groups', 'Groups'], ['/admin/roles', 'Roles'],
  ['/admin/directory', 'Directory provisioning', 'Entra', 'SCIM'], ['/admin/import', 'Data import', 'import records'], ['/admin/sso', 'Single sign-on', 'SSO settings'],
  ['/admin/settings', 'Settings', 'workspace settings'], ['/admin/email', 'Email integration'],
  ['/admin/pam', 'PAM grants'], ['/admin/sla', 'SLA policies'], ['/admin/workflows', 'Workflows'],
  ['/admin/integrations', 'Integrations'], ['/admin/audit-logs', 'Audit logs'],
  ['/admin/data-security', 'Data security'], ['/admin/vendor-risk', 'Vendor risk'],
  ['/admin/access-recertification', 'Access recertification'], ['/admin/maker-checker', 'Maker-checker'],
  ['/admin/sod-policies', 'SoD policies'], ['/admin/compliance-reports', 'Compliance reports'],
];

const detailPath = /^\/(?:applications|catalog|changes|issues|knowledge-base|problems|reports|requests|oncall\/schedules|cloud\/(?:resources|accounts))\/[a-z0-9_-]+$/i;

export function allowedDestination(href: string, isAdmin: boolean): boolean {
  if (!href.startsWith('/') || href.startsWith('//') || /[\\#\s]/.test(href)) return false;
  const [path, query] = href.split('?');
  if (query && path !== '/search') return false;
  if (path.startsWith('/admin/') && !isAdmin) return false;
  return destinations.some(([target]) => target === path) || detailPath.test(path)
    || /^\/my-work\/cab\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(path)
    || /^\/reports\/[a-z0-9_-]+\/schedule(?:\/[a-z0-9_-]+)?$/i.test(path)
    || /^\/(?:issues|applications)\/[a-z0-9_-]+\/edit$/i.test(path)
    || /^\/catalog\/[a-z0-9_-]+\/builder$/i.test(path);
}

export function pageTitle(pathname: string): string {
  const exact = destinations.find(([path]) => path === pathname);
  if (exact) return exact[1];
  return destinations.find(([path]) => pathname.startsWith(path + '/'))?.[1] || 'Workspace';
}

export function localNavigation(input: string, isAdmin: boolean): WorkspaceLink | undefined {
  const text = input.trim();
  const search = text.match(/^search(?: the workspace)? for\s+(.+)$/i);
  if (search) return { label: 'Search workspace', href: '/search?q=' + encodeURIComponent(search[1]) };
  const command = text.match(/^(?:open|go to|navigate to|take me to|show me)\s+(?:the\s+)?(.+?)[.!]?$/i);
  if (!command) return;
  const target = command[1].toLowerCase();
  const destination = destinations.find(([path, ...names]) =>
    allowedDestination(path, isAdmin) && (path === target || names.some((name) => name.toLowerCase() === target))
  );
  if (destination) return { href: destination[0], label: destination[1] };
  if (allowedDestination(command[1], isAdmin)) return { href: command[1], label: pageTitle(command[1]) };
}
