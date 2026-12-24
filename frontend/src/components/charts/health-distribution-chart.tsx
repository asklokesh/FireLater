'use client';

import { useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { useMemo } from 'react';
import { Server, AlertTriangle, CheckCircle, XCircle } from 'lucide-react';

interface HealthDistributionData {
  range: string;
  count: number;
  percentage: number;
}

type Distribution = HealthDistributionData[] | Record<'excellent' | 'good' | 'warning' | 'critical', number | string>;
function distributionRows(source: Distribution): HealthDistributionData[] {
  if (Array.isArray(source)) return source;
  const counts = Object.entries(source).map(([range, count]) => ({ range, count: Number(count) }));
  const total = counts.reduce((sum, row) => sum + row.count, 0);
  return total ? counts.map(row => ({ ...row, percentage: 100 * row.count / total })) : [];
}

interface HealthDistributionChartProps {
  data: Distribution;
  title?: string;
  showPercentages?: boolean;
  className?: string;
}

// Health score ranges and their configurations
const makeHealthRanges = (t: Translator) => ({
  critical: { label: t('critical025'), color: 'bg-red-500', textColor: 'text-error', icon: XCircle },
  poor: { label: t('poor2650'), color: 'bg-orange-500', textColor: 'text-orange-600', icon: AlertTriangle },
  fair: { label: t('fair5175'), color: 'bg-yellow-500', textColor: 'text-yellow-600', icon: AlertTriangle },
  good: { label: t('good7690'), color: 'bg-green-400', textColor: 'text-success', icon: CheckCircle },
  excellent: { label: t('excellent91100'), color: 'bg-green-600', textColor: 'text-success', icon: CheckCircle },
});

const makeScoreBands = (t: Translator) => {
  const healthRanges = makeHealthRanges(t);
  return {
  critical: { ...healthRanges.critical, label: t('criticalBelow50') },
  warning: { ...healthRanges.fair, label: t('warning5074') },
  good: { ...healthRanges.good, label: t('good7589') },
  excellent: { ...healthRanges.excellent, label: t('excellent90100') },
};
};
function bandsFor(source: Distribution, t: Translator): Record<string, ReturnType<typeof makeHealthRanges>['critical']> {
  return Array.isArray(source) ? makeHealthRanges(t) : makeScoreBands(t);
}

export function HealthDistributionChart({
  data: source,
  title: titleProp,
  showPercentages = true,
  className = '',
}: HealthDistributionChartProps) {
  const t = useTranslations('charts.healthDistributionChart');
  const title = titleProp ?? t('applicationHealthDistribution');
  const data = useMemo(() => distributionRows(source), [source]);
  const bands = bandsFor(source, t);
  const totals = useMemo(() => {
    const total = data.reduce((sum, d) => sum + d.count, 0);
    const healthy = data
      .filter((d) => ['good', 'excellent'].includes(d.range))
      .reduce((sum, d) => sum + d.count, 0);
    const critical = data
      .filter((d) => d.range === 'critical')
      .reduce((sum, d) => sum + d.count, 0);

    return {
      total,
      healthy,
      critical,
      healthyPercentage: total > 0 ? (healthy / total) * 100 : 0,
    };
  }, [data]);

  if (data.length === 0) {
    return (
      
      <div className={`bg-surface border border-border rounded-xl shadow-sm p-6 ${className}`}>
        <h3 className="text-lg font-medium text-foreground mb-4">{title}</h3>
        <div className="flex items-center justify-center h-48 text-muted">
          {t('noDataAvailable')}
        </div>
      </div>
    );
  }

  return (
    
    <div className={`bg-surface border border-border rounded-xl shadow-sm ${className}`}>
      <div className="px-6 py-4 border-b border-border">
        <h3 className="text-lg font-medium text-foreground">{title}</h3>
      </div>

      <div className="p-6">
        {/* Summary Stats */}
        <div className="grid grid-cols-3 gap-4 mb-6">
          <div className="text-center p-4 bg-surface-hover rounded-lg">
            <div className="flex items-center justify-center mb-1">
              <Server className="h-5 w-5 text-muted me-2" />
              <span className="text-2xl font-bold text-foreground">{totals.total}</span>
            </div>
            <p className="text-sm text-muted">{t('totalApps')}</p>
          </div>
          <div className="text-center p-4 bg-success-subtle rounded-lg">
            <div className="flex items-center justify-center mb-1">
              <CheckCircle className="h-5 w-5 text-success me-2" />
              <span className="text-2xl font-bold text-success">{totals.healthy}</span>
            </div>
            <p className="text-sm text-success">{t('healthy')}</p>
            <p className="text-xs text-success">{totals.healthyPercentage.toFixed(0)}%</p>
          </div>
          <div className="text-center p-4 bg-error-subtle rounded-lg">
            <div className="flex items-center justify-center mb-1">
              <XCircle className="h-5 w-5 text-error me-2" />
              <span className="text-2xl font-bold text-error">{totals.critical}</span>
            </div>
            <p className="text-sm text-error">{t('critical')}</p>
          </div>
        </div>

        {/* Horizontal Stacked Bar */}
        <div className="mb-6">
          <div className="h-8 flex rounded-lg overflow-hidden">
            {data.map((item) => {
              const config = bands[item.range];
              if (!config || item.count === 0) return null;

              return (
                
                <div
                  key={item.range}
                  className={`${config.color} flex items-center justify-center transition-all hover:opacity-80`}
                  style={{ width: `${item.percentage}%` }}
                  title={t('labelCountAppsValue', { label: config.label, count: item.count, value: item.percentage.toFixed(1) })}
                >
                  {item.percentage > 10 && (
                    
                    <span className="text-white text-xs font-medium">{item.count}</span>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Legend / Distribution List */}
        <div className="space-y-3">
          {Object.entries(bands).map(([key, config]) => {
            const item = data.find((d) => d.range === key);
            const count = item?.count || 0;
            const percentage = item?.percentage || 0;
            const Icon = config.icon;

            return (
              
              <div key={key} className="flex items-center justify-between">
                <div className="flex items-center">
                  <div className={`h-3 w-3 rounded ${config.color} me-3`} />
                  <Icon className={`h-4 w-4 ${config.textColor} me-2`} />
                  <span className="text-sm text-secondary">{config.label}</span>
                </div>
                <div className="flex items-center space-x-4">
                  <span className="text-sm font-medium text-foreground">{count}</span>
                  {showPercentages && (
                    
                    <span className="text-sm text-muted w-12 text-end">
                      {percentage.toFixed(1)}%
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// Donut chart representation
interface HealthDonutChartProps {
  data: Distribution;
  size?: number;
  className?: string;
}

export function HealthDonutChart({ data: source, size = 120, className = '' }: HealthDonutChartProps) {
  const t = useTranslations('charts.healthDistributionChart');
  const data = useMemo(() => distributionRows(source), [source]);
  const bands = bandsFor(source, t);
  const total = data.reduce((sum, d) => sum + d.count, 0);
  const healthyCount = data
    .filter((d) => ['good', 'excellent'].includes(d.range))
    .reduce((sum, d) => sum + d.count, 0);
  const healthyPercentage = total > 0 ? (healthyCount / total) * 100 : 0;

  // Calculate SVG donut segments
  const segments = useMemo(() => {
    const circumference = 2 * Math.PI * 45; // radius = 45

    return data.reduce<{ offset: number; length: number; color: string }[]>(
      (acc, item) => {
        const config = bands[item.range];
        const segmentLength = (item.percentage / 100) * circumference;
        const currentOffset = acc.length > 0
          ? acc[acc.length - 1].offset + acc[acc.length - 1].length
          : 0;

        acc.push({
          offset: currentOffset,
          length: segmentLength,
          color: config?.color.replace('bg-', '') || 'gray-400',
        });

        return acc;
      },
      []
    );
  }, [data, bands]);

  return (
    
    <div className={`flex items-center justify-center ${className}`}>
      <div className="relative" style={{ width: size, height: size }}>
        <svg viewBox="0 0 100 100" className="transform -rotate-90">
          {/* Background circle */}
          <circle
            cx="50"
            cy="50"
            r="45"
            fill="none"
            stroke="var(--color-border)"
            strokeWidth="10"
          />
          {/* Segments - simplified without recharts */}
          {segments.map((segment, index) => (
            <circle
              key={index}
              cx="50"
              cy="50"
              r="45"
              fill="none"
              stroke={getColorValue(segment.color)}
              strokeWidth="10"
              strokeDasharray={`${segment.length} ${2 * Math.PI * 45}`}
              strokeDashoffset={-segment.offset}
              className="transition-all"
            />
          ))}
        </svg>
        {/* Center text */}
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-2xl font-bold text-foreground">{healthyPercentage.toFixed(0)}%</span>
          <span className="text-xs text-muted">{t('healthy')}</span>
        </div>
      </div>
    </div>
  );
}

// Mini health indicator for cards
interface HealthIndicatorProps {
  score: number;
  size?: 'sm' | 'md' | 'lg';
  showLabel?: boolean;
}

export function HealthIndicator({ score, size = 'md', showLabel = true }: HealthIndicatorProps) {
  const t = useTranslations('charts.healthDistributionChart');
  const getHealthConfig = (value: number) => {
    if (value <= 25) return { label: t('critical'), color: 'text-error', bg: 'bg-error-subtle' };
    if (value <= 50) return { label: t('poor'), color: 'text-orange-600', bg: 'bg-orange-100' };
    if (value <= 75) return { label: t('fair'), color: 'text-yellow-600', bg: 'bg-yellow-100' };
    if (value <= 90) return { label: t('good'), color: 'text-success', bg: 'bg-success-subtle' };
    return { label: t('excellent'), color: 'text-success', bg: 'bg-success-subtle' };
  };

  const config = getHealthConfig(score);

  const sizeClasses = {
    sm: 'h-6 w-12 text-xs',
    md: 'h-8 w-16 text-sm',
    lg: 'h-10 w-20 text-base',
  };

  return (
    
    <div className="flex items-center space-x-2">
      <div className={`${sizeClasses[size]} ${config.bg} ${config.color} font-medium rounded flex items-center justify-center`}>
        {score}%
      </div>
      {showLabel && (
        
        <span className={`text-sm ${config.color}`}>{config.label}</span>
      )}
    </div>
  );
}

// Helper function to convert Tailwind color class to actual color value
function getColorValue(colorClass: string): string {
  const colorMap: Record<string, string> = {
    'red-500': '#ef4444',
    'orange-500': '#f97316',
    'yellow-500': '#eab308',
    'green-400': '#4ade80',
    'green-600': '#16a34a',
    'gray-400': '#9ca3af',
  };
  return colorMap[colorClass] || '#9ca3af';
}
