'use client';

import { useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ItemList } from '@/components/portal/item-list';
import { Button } from '@/components/ui/button';
import { getErrorMessage } from '@/lib/api';
import { listMyItems } from '@/lib/portal';

const makeTabs = (t: Translator) => [
  { state: 'open', label: t('open') },
  { state: 'closed', label: t('closed') },
] as const;

export default function MyItemsPage() {
  const t = useTranslations('portal.items');
  const tabs = useMemo(() => makeTabs(t), [t]);
  const [state, setState] = useState<'open' | 'closed'>('open');
  const [page, setPage] = useState(1);
  const items = useQuery({
    queryKey: ['portal', 'items', state, page],
    queryFn: () => listMyItems({ state, page, perPage: 20 }),
    placeholderData: keepPreviousData,
  });
  const pages = items.data?.pagination.totalPages ?? 1;

  return (
    
    <>
      <h1 className="text-2xl font-semibold">{t('myItems')}</h1>
      <div role="group" aria-label={t('show')} className="flex gap-2">
        {tabs.map((tab) => (
          
          <Button
            key={tab.state}
            variant={state === tab.state ? 'primary' : 'outline'}
            aria-pressed={state === tab.state}
            onClick={() => {
              setState(tab.state);
              setPage(1);
            }}
          >
            {tab.label}
          </Button>
        ))}
      </div>
      {items.isPending &&  <p role="status" className="text-sm text-secondary">{t('loading')}</p>}
      {items.isError &&  <p role="alert" className="text-sm text-error">{getErrorMessage(items.error)}</p>}
      {items.data && !items.data.data.length &&  <p className="text-sm text-secondary">{t('noStateItems', { state })}</p>}
      {!!items.data?.data.length && <ItemList items={items.data.data} label={state === 'open' ? t('openItems') : t('closedItems')} />}
      {pages > 1 && (
        
        <nav aria-label={t('pages')} className="flex flex-wrap items-center justify-between gap-3">
          <Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('previous')}</Button>
          <span role="status" className="text-sm text-secondary">{t('pagePageOfPages', { page, pages })}</span>
          <Button variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>{t('next')}</Button>
        </nav>
      )}
    </>
  );
}
