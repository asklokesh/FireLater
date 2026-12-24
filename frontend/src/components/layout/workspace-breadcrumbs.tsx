'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Breadcrumbs } from '@/components/ui/breadcrumbs';
import { routeTitle } from './sidebar';

const LabelContext = createContext<{ label: string; publish: (name: string) => void } | null>(null);

export function WorkspaceBreadcrumbProvider({ children }: { children: ReactNode }) {
  const [label, publish] = useState('');
  return <LabelContext.Provider value={{ label, publish }}>{children}</LabelContext.Provider>;
}

// Detail pages already load the canonical number or name, including renamed records.
export function RecordBreadcrumb({ name }: { name: string }) {
  const publish = useContext(LabelContext)?.publish;
  useEffect(() => {
    publish?.(name);
    return () => publish?.('');
  }, [name, publish]);
  return null;
}

const folders = new Set(['/cloud/accounts', '/cloud/resources', '/oncall/schedules']);
const labels: Record<string, string> = {
  new: 'New', edit: 'Edit', builder: 'Report builder', admin: 'Administration', schedule: 'Schedule',
};
const entities: Record<string, string> = {
  issues: 'Issue', requests: 'Request', changes: 'Change', problems: 'Problem', applications: 'Application',
  catalog: 'Catalog item', 'knowledge-base': 'Knowledge article', reports: 'Report', accounts: 'Cloud account',
  resources: 'Cloud resource', schedules: 'On-call schedule',
};
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

export function workspaceBreadcrumbItems(pathname: string, record: string) {
  const parts = pathname.split('/').filter(Boolean);
  const items: Array<{label: string; href?: string}> = [];
  for (const [index, part] of parts.entries()) {
    const path = '/' + parts.slice(0, index + 1).join('/');
    if (folders.has(path)) continue;
    if (part === 'schedule' && parts[0] === 'reports' && index === 2) {
      items.push({ label: parts.length > 3 ? 'Edit schedule' : 'Schedule' });
      break;
    }
    const entity = entities[parts[index - 1]];
    const label = uuid.test(part) || (entity && /^\d+$/.test(part))
      ? record || entity || 'Record'
      : part === 'builder' && parts[0] === 'catalog' ? 'Approvals and tasks' : labels[part] || routeTitle(path);
    items.push({ label, href: path === '/admin' ? undefined : path });
  }
  return items;
}

export function WorkspaceBreadcrumbs({ pathname }: { pathname: string }) {
  const record = useContext(LabelContext)?.label ?? '';
  return <Breadcrumbs items={workspaceBreadcrumbItems(pathname, record)} className="workspace-crumb" />;
}
