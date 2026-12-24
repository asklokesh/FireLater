'use client';

import { useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { useMemo, FormEvent, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { CircleAlert, Search, ShoppingBag } from 'lucide-react';
import { PortalApprovals } from '@/components/portal/approvals';
import { ItemList } from '@/components/portal/item-list';
import { Button } from '@/components/ui/button';
import { api, getErrorMessage, type PaginatedResponse } from '@/lib/api';
import { listMyItems } from '@/lib/portal';

const makeActions = (t: Translator) => [
  { href: '/portal/report', title: t('reportAnIssue'), text: t('somethingIsBrokenOrNotWorking'), Icon: CircleAlert },
  { href: '/portal/request', title: t('requestSomething'), text: t('orderEquipmentAccessOrAService'), Icon: ShoppingBag },
];

function SearchResults({ query }: { query: string }) {
  const t = useTranslations('portal.list');
  const results = useQuery({
    queryKey: ['portal', 'search', query],
    queryFn: async () => {
      const [services, open, closed] = await Promise.all([
        api.get<PaginatedResponse<{ id: string; name: string }>>('/v1/catalog/items', {
          params: { search: query, is_active: 'true', per_page: 10 },
        }),
        listMyItems({ state: 'open', q: query, perPage: 10 }),
        listMyItems({ state: 'closed', q: query, perPage: 10 }),
      ]);
      return { services: services.data.data, items: [...open.data, ...closed.data] };
    },
  });
  if (results.isPending) return  <p role="status" className="text-sm text-secondary">{t('searching')}</p>;
  if (results.isError) return  <p role="alert" className="text-sm text-error">{getErrorMessage(results.error)}</p>;
  const { services, items } = results.data;
  return (
    
    <section aria-label={t('searchResults')} className="space-y-3">
      {!services.length && !items.length &&  <p role="status" className="text-sm text-secondary">{t('nothingMatchesQuery', { query })}</p>}
      {!!services.length && (
        
        <>
          <h2 className="text-lg font-semibold">{t('services')}</h2>
          <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
            {services.map((service) => (
              
              <li key={service.id}>
                <Link href={`/portal/request/${service.id}`} className="block break-words p-4 hover:bg-surface-hover">
                  {service.name}
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
      {!!items.length && (
        
        <>
          <h2 className="text-lg font-semibold">{t('myItems')}</h2>
          <ItemList items={items} label={t('matchingItems')} />
        </>
      )}
    </section>
  );
}

export default function PortalHome() {
  const t = useTranslations('portal.list');
  const actions = useMemo(() => makeActions(t), [t]);
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const open = useQuery({
    queryKey: ['portal', 'items', 'open', 'home'],
    queryFn: () => listMyItems({ state: 'open', perPage: 5 }),
  });

  function search(event: FormEvent) {
    event.preventDefault();
    setQuery(input.trim());
  }

  return (
    
    <>
      <h1 className="text-2xl font-semibold">{t('howCanWeHelp')}</h1>
      <form role="search" onSubmit={search} className="flex gap-2">
        <input
          type="search"
          aria-label={t('searchServicesAndMyItems')}
          placeholder={t('searchServicesAndMyItems')}
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
            if (!e.target.value) setQuery('');
          }}
          className="min-w-0 flex-1 rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm"
        />
        <Button type="submit" aria-label={t('search')}>
          <Search size={16} aria-hidden="true" />
        </Button>
      </form>
      {query && <SearchResults query={query} />}
      <ul className="grid gap-3 sm:grid-cols-2">
        {actions.map(({ href, title, text, Icon }) => (
          
          <li key={href}>
            <Link href={href} className="flex h-full gap-3 rounded-xl border border-border bg-surface p-4 hover:bg-surface-hover">
              <Icon className="mt-0.5 shrink-0 text-primary" size={20} aria-hidden="true" />
              <span>
                <span className="block font-semibold">{title}</span>
                <span className="block text-sm text-secondary">{text}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <PortalApprovals />
      <section aria-labelledby="open-heading" className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="open-heading" className="text-lg font-semibold">{t('myOpenItems')}</h2>
          <Link href="/portal/items" className="text-sm text-primary underline">{t('viewAll')}</Link>
        </div>
        {open.isPending &&  <p role="status" className="text-sm text-secondary">{t('loading')}</p>}
        {open.isError &&  <p role="alert" className="text-sm text-error">{getErrorMessage(open.error)}</p>}
        {open.data && !open.data.data.length &&  <p className="text-sm text-secondary">{t('youHaveNothingOpen')}</p>}
        {!!open.data?.data.length && <ItemList items={open.data.data} label={t('openItems')} />}
      </section>
    </>
  );
}
