'use client';

import { useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';
import { activeTranslator } from '@/i18n/active';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Breadcrumbs } from '@/components/ui/breadcrumbs';
import { routeTitle } from './sidebar';

const LabelContext = createContext<{ label: string; publish: (name: string) => void } | null>(null);

export function WorkspaceBreadcrumbProvider({ children }: { children: ReactNode }) {
  const [label, publish] = useState('');
  return  <LabelContext.Provider value={{ label, publish }}>{children}</LabelContext.Provider>;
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
const makeLabels = (t: Translator): Record<string, string> => ({
  new: t('new'), edit: t('edit'), builder: t('reportBuilder'), admin: t('administration'), schedule: t('schedule'),
});
const makeEntities = (t: Translator): Record<string, string> => ({
  issues: t('issue'), requests: t('request'), changes: t('change'), problems: t('problem'), applications: t('application'),
  catalog: t('catalogItem'), 'knowledge-base': t('knowledgeArticle'), reports: t('report'), accounts: t('cloudAccount'),
  resources: t('cloudResource'), schedules: t('onCallSchedule'),
});
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

export function workspaceBreadcrumbItems(
  pathname: string,
  record: string,
  t: Translator = activeTranslator('layout.workspaceBreadcrumbs'),
  sidebar?: Translator,
) {
  const labels = makeLabels(t);
  const entities = makeEntities(t);
  const parts = pathname.split('/').filter(Boolean);
  const items: Array<{label: string; href?: string}> = [];
  for (const [index, part] of parts.entries()) {
    const path = '/' + parts.slice(0, index + 1).join('/');
    if (folders.has(path)) continue;
    if (part === 'schedule' && parts[0] === 'reports' && index === 2) {
      items.push({ label: parts.length > 3 ? t('editSchedule') : t('schedule') });
      break;
    }
    const entity = entities[parts[index - 1]];
    const label = uuid.test(part) || (entity && /^\d+$/.test(part))
      ? record || entity || t('record')
      : labels[part] || routeTitle(path, sidebar);
    items.push({ label, href: path === '/admin' ? undefined : path });
  }
  return items;
}

export function WorkspaceBreadcrumbs({ pathname }: { pathname: string }) {
  const t = useTranslations('layout.workspaceBreadcrumbs');
  const sidebar = useTranslations('layout.sidebar');
  const record = useContext(LabelContext)?.label ?? '';
  return <Breadcrumbs items={workspaceBreadcrumbItems(pathname, record, t, sidebar)} className="workspace-crumb" />;
}
