'use client';

import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ItemList } from '@/components/portal/item-list';
import { Button } from '@/components/ui/button';
import { getErrorMessage } from '@/lib/api';
import { listMyItems } from '@/lib/portal';

const tabs = [
  { state: 'open', label: 'Open' },
  { state: 'closed', label: 'Closed' },
] as const;

export default function MyItemsPage() {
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
      <h1 className="text-2xl font-semibold">My items</h1>
      <div role="group" aria-label="Show" className="flex gap-2">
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
      {items.isPending && <p role="status" className="text-sm text-secondary">Loading…</p>}
      {items.isError && <p role="alert" className="text-sm text-error">{getErrorMessage(items.error)}</p>}
      {items.data && !items.data.data.length && <p className="text-sm text-secondary">No {state} items.</p>}
      {!!items.data?.data.length && <ItemList items={items.data.data} label={state === 'open' ? 'Open items' : 'Closed items'} />}
      {pages > 1 && (
        <nav aria-label="Pages" className="flex flex-wrap items-center justify-between gap-3">
          <Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
          <span role="status" className="text-sm text-secondary">Page {page} of {pages}</span>
          <Button variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Button>
        </nav>
      )}
    </>
  );
}
