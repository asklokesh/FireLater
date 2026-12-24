'use client';

import { useTranslations } from 'next-intl';

import { useState } from 'react';
import Link from 'next/link';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { api, getErrorMessage, type PaginatedResponse } from '@/lib/api';

interface Service { id: string; name: string; short_description?: string | null }

export default function RequestSomethingPage() {
  const t = useTranslations('portal.request');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const services = useQuery({
    queryKey: ['portal', 'services', search, page],
    queryFn: async () =>
      (await api.get<PaginatedResponse<Service>>('/v1/catalog/items', {
        params: { search: search || undefined, is_active: 'true', page, per_page: 20 },
      })).data,
    placeholderData: keepPreviousData,
  });
  const pages = services.data?.pagination.totalPages ?? 1;

  return (
    
    <>
      <h1 className="text-2xl font-semibold">{t('requestSomething')}</h1>
      <input
        type="search"
        aria-label={t('searchServices')}
        placeholder={t('searchServices')}
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
          setPage(1);
        }}
        className="w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm"
      />
      {services.isPending &&  <p role="status" className="text-sm text-secondary">{t('loading')}</p>}
      {services.isError &&  <p role="alert" className="text-sm text-error">{getErrorMessage(services.error)}</p>}
      {services.data && !services.data.data.length &&  <p className="text-sm text-secondary">{t('noServicesFound')}</p>}
      <ul className="grid gap-3 sm:grid-cols-2">
        {services.data?.data.map((service) => (
          
          <li key={service.id}>
            <Link
              href={`/portal/request/${service.id}`}
              className="block h-full rounded-xl border border-border bg-surface p-4 hover:bg-surface-hover"
            >
              <span className="block break-words font-semibold">{service.name}</span>
              {service.short_description && (
                
                <span className="block break-words text-sm text-secondary">{service.short_description}</span>
              )}
            </Link>
          </li>
        ))}
      </ul>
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
