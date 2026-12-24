'use client';

import { activeLocale } from '@/i18n/active';

import { useTranslations } from 'next-intl';

import { useId } from 'react';
import { useQuery } from '@tanstack/react-query';
import { dashboardApi } from '@/lib/api';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

export interface TrendPoint {
  date: string;
  created: number;
  resolved: number;
}

const shortDate = (value: string) =>
  new Date(value).toLocaleDateString(activeLocale(), { month: 'short', day: 'numeric', timeZone: 'UTC' });

export function ChangeVolume({ days, live }: { days: number; live: boolean }) {
  const t = useTranslations('dashboard.issueVolume');
  const changes = useQuery({
    queryKey: ['dashboard', 'change-trends', days],
    queryFn: () => dashboardApi.getChangeTrends(days),
    refetchInterval: live ? 30000 : false,
  });
  if (changes.isLoading || changes.isError)
    return (
      
      <p className="overview-empty">
        {changes.isLoading ? t('loadingTrends') : t('couldNotLoadChangeVolume')}
      </p>
    );
  const points = (changes.data?.data ?? []).map(
    (row: { date: string; total: string | number; success: string | number }) => ({
      date: row.date,
      created: Number(row.total),
      resolved: Number(row.success),
    }),
  );
  return <IssueVolume data={points} changes />;
}

export function IssueVolume({ data, changes = false }: { data: TrendPoint[]; changes?: boolean }) {
  const t = useTranslations('dashboard.issueVolume');
  const completedLabel = changes ? t('successful') : t('resolved');
  const fillId = useId().replace(/:/g, '');
  const points = data.map((point) => ({
    ...point,
    created: Number(point.created),
    resolved: Number(point.resolved),
  }));
  const created = points.reduce((n, p) => n + p.created, 0);
  const resolved = points.reduce((n, p) => n + p.resolved, 0);
  if (!points.length)
    return  <p className="overview-empty">{t('noActivity', { kind: changes ? 'change' : 'issue' })}</p>;
  return (
    
    <>
      <div className="volume-legend">
        <span>
          <i className="volume-created" />
          {t('created')}{' '}<b>{created}</b>
        </span>
        <span>
          <i className="volume-resolved" />
          {completedLabel} <b>{resolved}</b>
        </span>
      </div>
      <div
        className="volume-chart"
        aria-label={t('createdValueCreatedAndResolvedValue2', { created, value: changes ? 'changes' : 'issues', resolved, value2: completedLabel.toLowerCase() })}
      >
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <ComposedChart data={points} margin={{ left: 0, right: 22, top: 8, bottom: 0 }} accessibilityLayer>
            <defs>
              <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#45bb9c" stopOpacity={0.34} />
                <stop offset="100%" stopColor="#45bb9c" stopOpacity={0.025} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 4" stroke="var(--color-border)" vertical={false} />
            <XAxis
              dataKey="date"
              tickFormatter={shortDate}
              tick={{ fontSize: 10, fill: 'var(--color-muted)' }}
              axisLine={false}
              tickLine={false}
              tickMargin={8}
              minTickGap={28}
              height={25}
            />
            <YAxis
              allowDecimals={false}
              domain={[0, (max: number) => Math.max(2, max)]}
              width={25}
              tickCount={4}
              axisLine={false}
              tickLine={false}
              tick={{ fontSize: 10, fill: 'var(--color-muted)' }}
            />
            <Tooltip
              labelFormatter={(value) => shortDate(String(value))}
              cursor={{ stroke: 'var(--color-border-strong)' }}
              contentStyle={{
                backgroundColor: 'var(--color-surface)',
                color: 'var(--color-foreground)',
                border: '1px solid var(--color-border)',
                borderRadius: 8,
                fontSize: 12,
              }}
            />
            <Area
              type="monotone"
              dataKey="created"
              name="Created"
              stroke="var(--chart-created)"
              strokeWidth={2.6}
              fill={`url(#${fillId})`}
              isAnimationActive={false}
            />
            <Line
              type="monotone"
              dataKey="resolved"
              name={completedLabel}
              dot={false}
              stroke="var(--chart-resolved)"
              strokeDasharray="5 4"
              strokeWidth={2}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </>
  );
}
