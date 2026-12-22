'use client';

import { plainField } from '@/lib/rich-text';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowDownLeft,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  GitPullRequest,
  Inbox,
  ListChecks,
  RefreshCw,
} from 'lucide-react';
import { api, getErrorMessage } from '@/lib/api';
import styles from './work.module.css';

const types = {
  all: { label: 'All work', icon: ListChecks, path: '' },
  issue: { label: 'Issues', icon: CircleAlert, path: '/issues' },
  request: { label: 'Requests', icon: ArrowDownLeft, path: '/requests' },
  change: { label: 'Changes', icon: GitPullRequest, path: '/changes' },
};
type Bucket = keyof typeof types;
interface Item {
  id: string;
  kind: Exclude<Bucket, 'all'>;
  reference: string;
  title: string;
  status: string;
  priority: string;
  due_at: string | null;
}
interface Work {
  items: Item[];
  counts: Partial<Record<Item['kind'], number>>;
  total: number;
  page: number;
  limit: number;
}
const buckets = Object.keys(types) as Bucket[];
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const readable = (value: string) => value.replaceAll('_', ' ');

export default function MyWorkPage() {
  const [bucket, setBucket] = useState<Bucket>('all');
  const [page, setPage] = useState(1);
  const work = useQuery({
    queryKey: ['my-work', bucket, page],
    queryFn: async ({ signal }) =>
      (await api.get<Work>('/v1/my-work', { params: { type: bucket, page }, signal })).data,
  });
  const data = work.data;
  const total = Object.values(data?.counts ?? {}).reduce((sum, n) => sum + n, 0);
  return (
    <div className={styles.page}>
      <header className={styles.heading}>
        <div>
          <h1>My work</h1>
          <p>Open issues, requests, and changes assigned to you.</p>
        </div>
        <button className={styles.button} onClick={() => work.refetch()} disabled={work.isFetching}>
          <RefreshCw size={15} aria-hidden /> Refresh
        </button>
      </header>
      <section className={styles.section} aria-label="Assignments">
        <nav aria-label="Work type" className={styles.filters}>
          {buckets.map((key) => {
            const Icon = types[key].icon;
            return (
              <button
                key={key}
                aria-pressed={key === bucket}
                onClick={() => {
                  setBucket(key);
                  setPage(1);
                }}
              >
                <Icon size={16} aria-hidden />
                {types[key].label}
                {data && <span>{key === 'all' ? total : (data.counts[key] ?? 0)}</span>}
              </button>
            );
          })}
        </nav>
        {work.isPending ? (
          <p role="status" className={styles.state}>
            Loading your assignments…
          </p>
        ) : work.isError ? (
          <div role="alert" className={styles.state}>
            {getErrorMessage(work.error)}{' '}
            <button className={styles.button} onClick={() => work.refetch()}>
              Retry
            </button>
          </div>
        ) : !data?.items.length ? (
          <div role="status" className={styles.state}>
            <Inbox size={26} />
            <strong>No assignments here</strong>
            <p>Work assigned to you will appear here.</p>
          </div>
        ) : (
          <ul className={styles.rows}>
            {data.items.map((item) => {
              const { icon: Icon, path } = types[item.kind];
              return (
                <li key={item.id}>
                  <Link href={path + '/' + item.id} className={styles.row}>
                    <span className={styles.icon}>
                      <Icon size={18} aria-hidden />
                    </span>
                    <div className={styles.record}>
                      <small>{item.reference}</small>
                      <strong>{plainField(item.title)}</strong>
                    </div>
                    <div className={styles.meta}>
                      <span data-level={item.priority} className={styles.priority}>
                        {item.priority}
                      </span>
                      <small>{readable(item.status)}</small>
                    </div>
                    <div className={styles.due}>
                      {item.due_at && (
                        <>
                          <small>{item.kind === 'change' ? 'Scheduled' : 'Due'}</small>
                          <time dateTime={item.due_at}>{date.format(new Date(item.due_at))}</time>
                        </>
                      )}
                    </div>
                    <ArrowUpRight size={16} className={styles.arrow} aria-hidden />
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
        {data && data.total > data.limit && (
          <div className={styles.paging}>
            <button className={styles.button} disabled={page === 1} onClick={() => setPage(page - 1)}>
              <ChevronLeft size={15} /> Previous
            </button>
            <span>
              Page {page} of {Math.ceil(data.total / data.limit)}
            </span>
            <button
              className={styles.button}
              disabled={page * data.limit >= data.total}
              onClick={() => setPage(page + 1)}
            >
              Next <ChevronRight size={15} />
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
