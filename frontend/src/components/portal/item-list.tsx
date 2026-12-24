import Link from 'next/link';
import { plainStatus, type PortalItem } from '@/lib/portal';

export function ItemList({ items, label }: { items: PortalItem[]; label: string }) {
  return (
    <ul aria-label={label} className="divide-y divide-border rounded-xl border border-border bg-surface">
      {items.map((item) => (
        <li key={item.type + item.id}>
          <Link
            href={`/portal/items/${item.type}/${item.id}`}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 p-4 hover:bg-surface-hover"
          >
            <span className="min-w-0 flex-1 basis-48">
              <span className="block break-words font-medium">{item.title}</span>
              <span className="block text-xs text-muted">
                {item.number} · {item.type === 'issue' ? 'Issue' : 'Request'} · Updated{' '}
                <time dateTime={item.updated_at}>{new Date(item.updated_at).toLocaleDateString()}</time>
              </span>
            </span>
            <span className="rounded-full bg-info-subtle px-2.5 py-1 text-xs font-medium text-info">
              {plainStatus(item.type, item.status)}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
