'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Plus,
  Search,
  Filter,
  ChevronDown,
  GitBranch,
  Calendar,
  MoreHorizontal,
  Loader2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useChanges, Change } from '@/hooks/useApi';

const statusColors: Record<string, { bg: string; text: string; ring: string }> = {
  draft: { bg: 'bg-surface-hover', text: 'text-secondary', ring: 'ring-border-strong' },
  submitted: { bg: 'bg-info-subtle', text: 'text-info', ring: 'ring-info/20' },
  review: { bg: 'bg-warning-subtle', text: 'text-warning', ring: 'ring-warning/20' },
  approved: { bg: 'bg-success-subtle', text: 'text-success', ring: 'ring-success/20' },
  rejected: { bg: 'bg-error-subtle', text: 'text-error', ring: 'ring-error/20' },
  scheduled: { bg: 'bg-info-subtle', text: 'text-info', ring: 'ring-info/20' },
  implementing: { bg: 'bg-warning-subtle', text: 'text-warning', ring: 'ring-warning/20' },
  completed: { bg: 'bg-success-subtle', text: 'text-success', ring: 'ring-success/20' },
  failed: { bg: 'bg-error-subtle', text: 'text-error', ring: 'ring-error/20' },
  rolled_back: { bg: 'bg-warning-subtle', text: 'text-warning', ring: 'ring-warning/20' },
  cancelled: { bg: 'bg-surface-hover', text: 'text-secondary', ring: 'ring-border-strong' },
};

const makeStatusLabels = (t: Translator): Record<string, string> => ({
  draft: t('draft'),
  submitted: t('submitted'),
  review: t('inReview'),
  approved: t('approved'),
  rejected: t('rejected'),
  scheduled: t('scheduled'),
  implementing: t('implementing'),
  completed: t('completed'),
  failed: t('failed'),
  rolled_back: t('rolledBack'),
  cancelled: t('cancelled'),
});

const typeColors: Record<string, { bg: string; text: string; ring: string }> = {
  standard: { bg: 'bg-info-subtle', text: 'text-info', ring: 'ring-info/20' },
  normal: { bg: 'bg-surface-hover', text: 'text-secondary', ring: 'ring-border-strong' },
  emergency: { bg: 'bg-error-subtle', text: 'text-error', ring: 'ring-error/20' },
};

const riskColors: Record<string, { bg: string; text: string; ring: string }> = {
  low: { bg: 'bg-success-subtle', text: 'text-success', ring: 'ring-success/20' },
  medium: { bg: 'bg-warning-subtle', text: 'text-warning', ring: 'ring-warning/20' },
  high: { bg: 'bg-warning-subtle', text: 'text-warning', ring: 'ring-warning/20' },
  critical: { bg: 'bg-error-subtle', text: 'text-error', ring: 'ring-error/20' },
};

export default function ChangesPage() {
  const locale = useLocale();
  const t = useTranslations('changes.list');
  const statusLabels = useMemo(() => makeStatusLabels(t), [t]);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [riskFilter, setRiskFilter] = useState<string>('all');
  const [showFilters, setShowFilters] = useState(false);
  const [page, setPage] = useState(1);

  const { data, isLoading, error } = useChanges({
    page,
    limit: 20,
    status: statusFilter !== 'all' ? statusFilter : undefined,
    type: typeFilter !== 'all' ? typeFilter : undefined,
    search: searchQuery.trim() || undefined,
    riskLevel: riskFilter !== 'all' ? riskFilter : undefined,
  });

  const changes = data?.data ?? [];
  const pagination = data?.pagination ?? { page: 1, limit: 20, total: 0, totalPages: 1 };

  const formatDate = (dateString: string | null | undefined) => {
    if (!dateString) return '-';
    const date = new Date(dateString);
    return date.toLocaleDateString(locale, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const formatDateRange = (start: string | null | undefined, end: string | null | undefined) => {
    if (!start || !end) return t('notScheduled');
    const startDate = new Date(start);
    const endDate = new Date(end);
    const sameDay = startDate.toDateString() === endDate.toDateString();

    if (sameDay) {
      return `${startDate.toLocaleDateString(locale, { month: 'short', day: 'numeric' })} ${startDate.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })} - ${endDate.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}`;
    }

    return `${formatDate(start)} - ${formatDate(end)}`;
  };

  if (error) {
    return (
      
      <div className="bg-error-subtle border border-error rounded-lg p-6 text-center">
        <GitBranch className="h-12 w-12 text-error mx-auto mb-4" />
        <h3 className="text-lg font-medium text-error mb-2">{t('errorLoadingChanges')}</h3>
        <p className="text-error">{t('pleaseTryRefreshingThePage')}</p>
      </div>
    );
  }

  return (
    
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">{t('changes')}</h1>
          <p className="mt-1 text-sm text-secondary">
            {t('manageAndTrackChangeRequests')}
          </p>
        </div>
        <Link href="/changes/new">
          <Button>
            <Plus className="h-4 w-4 me-2" />
            {t('newChange')}
          </Button>
        </Link>
      </div>

      {/* Search and Filters */}
      <div className="bg-surface border border-border rounded-xl shadow-sm p-4">
        <div className="flex flex-col sm:flex-row gap-4">
          <div className="flex-1 relative">
            <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted" />
            <input
              type="text"
              placeholder={t('searchByNumberOrTitle')}
              maxLength={200}
              value={searchQuery}
              onChange={(e) => { setSearchQuery(e.target.value); setPage(1); }}
              className="w-full ps-10 pe-4 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>
          <Button
            variant="outline"
            onClick={() => setShowFilters(!showFilters)}
            className="flex items-center"
          >
            <Filter className="h-4 w-4 me-2" />
            {t('filters')}
            <ChevronDown className={`h-4 w-4 ms-2 transition-transform ${showFilters ? 'rotate-180' : ''}`} />
          </Button>
        </div>

        {showFilters && (
          
          <div className="mt-4 pt-4 border-t border-border grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-sm font-medium text-foreground mb-1">{t('status')}</label>
              <select
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="all">{t('allStatuses')}</option>
                <option value="draft">{t('draft')}</option>
                <option value="submitted">{t('submitted')}</option>
                <option value="review">{t('inReview')}</option>
                <option value="approved">{t('approved')}</option>
                <option value="scheduled">{t('scheduled')}</option>
                <option value="implementing">{t('implementing')}</option>
                <option value="completed">{t('completed')}</option>
                <option value="failed">{t('failed')}</option>
                <option value="rejected">{t('rejected')}</option>
                <option value="rolled_back">{t('rolledBack')}</option>
                <option value="cancelled">{t('cancelled')}</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-foreground mb-1">{t('type')}</label>
              <select
                value={typeFilter}
                onChange={(e) => {
                  setTypeFilter(e.target.value);
                  setPage(1);
                }}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="all">{t('allTypes')}</option>
                <option value="standard">{t('standard')}</option>
                <option value="normal">{t('normal')}</option>
                <option value="emergency">{t('emergency')}</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-foreground mb-1">{t('riskLevel')}</label>
              <select
                value={riskFilter}
                onChange={(e) => {
                  setRiskFilter(e.target.value);
                  setPage(1);
                }}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="all">{t('allRiskLevels')}</option>
                <option value="low">{t('low')}</option>
                <option value="medium">{t('medium')}</option>
                <option value="high">{t('high')}</option>
                <option value="critical">{t('critical')}</option>
              </select>
            </div>
          </div>
        )}
      </div>

      {/* Changes Table */}
      <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
        {isLoading ? (
          
          <div className="flex items-center justify-center h-64">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
            <span className="ms-2 text-secondary">{t('loadingChanges')}</span>
          </div>
        ) : (
          
          <>
            <table className="min-w-full divide-y divide-border">
              <thead className="bg-background">
                <tr>
                  <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-muted border-b border-border">
                    {t('change')}
                  </th>
                  <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-muted border-b border-border">
                    {t('typeRisk')}
                  </th>
                  <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-muted border-b border-border">
                    {t('status')}
                  </th>
                  <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-muted border-b border-border">
                    {t('scheduled')}
                  </th>
                  <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-muted border-b border-border">
                    {t('implementer')}
                  </th>
                  <th className="px-4 py-3 text-end text-xs font-medium uppercase tracking-wider text-muted border-b border-border">
                    {t('actions')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {changes.map((change: Change) => {
                  const changeType = change.type || 'normal';
                  const riskLevel = change.risk_level || 'medium';
                  const status = change.status || 'draft';
                  const typeStyle = typeColors[changeType] || typeColors.normal;
                  const riskStyle = riskColors[riskLevel] || riskColors.medium;
                  const statusStyle = statusColors[status] || statusColors.draft;

                  return (
                    
                    <tr key={change.id} className="hover:bg-surface-hover transition-colors duration-150 border-b border-border last:border-0">
                      <td className="px-4 py-3">
                        <div className="flex items-start">
                          <GitBranch className={`h-5 w-5 me-3 mt-0.5 ${
                            change.type === 'emergency' ? 'text-error' : 'text-muted'
                          }`} />
                          <div>
                            <div className="flex items-center space-x-2">
                              <Link
                                href={`/changes/${change.id}`}
                                className="text-sm font-medium text-primary hover:text-primary-hover"
                              >
                                {change.change_number}
                              </Link>
                            </div>
                            <p className="text-sm text-foreground mt-1">{change.title}</p>
                            {change.application_name && (
                              
                              <p className="text-xs text-secondary mt-1">
                                {t('appApplicationname', { applicationName: change.application_name })}
                              </p>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="space-y-1">
                          <span
                            className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ring-1 ring-inset ${typeStyle.bg} ${typeStyle.text} ${typeStyle.ring}`}
                          >
                            {changeType.charAt(0).toUpperCase() + changeType.slice(1)}
                          </span>
                          <br />
                          <span
                            className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ring-1 ring-inset ${riskStyle.bg} ${riskStyle.text} ${riskStyle.ring}`}
                          >
                            {t('valueRisk', { value: riskLevel.charAt(0).toUpperCase() + riskLevel.slice(1) })}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ring-1 ring-inset ${statusStyle.bg} ${statusStyle.text} ${statusStyle.ring}`}
                        >
                          {statusLabels[status] || status}
                        </span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {change.planned_start && change.planned_end ? (
                          
                          <div className="flex items-center text-sm text-foreground">
                            <Calendar className="h-4 w-4 me-2 text-muted" />
                            <span>{formatDateRange(change.planned_start, change.planned_end)}</span>
                          </div>
                        ) : (
                          
                          <span className="text-sm text-secondary italic">{t('notScheduled')}</span>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {change.implementer_name ? (
                          
                          <div className="flex items-center">
                            <div className="h-8 w-8 rounded-full bg-primary-subtle flex items-center justify-center text-sm font-medium text-primary">
                              {change.implementer_name.charAt(0)}
                            </div>
                            <span className="ms-2 text-sm text-foreground">
                              {change.implementer_name}
                            </span>
                          </div>
                        ) : change.requester_name ? (
                          
                          <div className="flex items-center">
                            <div className="h-8 w-8 rounded-full bg-primary-subtle flex items-center justify-center text-sm font-medium text-primary">
                              {change.requester_name.charAt(0)}
                            </div>
                            <div className="ms-2">
                              <span className="text-sm text-foreground">{change.requester_name}</span>
                              <p className="text-xs text-secondary">{t('requester')}</p>
                            </div>
                          </div>
                        ) : (
                          
                          <span className="text-sm text-secondary italic">{t('unassigned')}</span>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-end">
                        <button className="text-muted hover:text-foreground">
                          <MoreHorizontal className="h-5 w-5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {changes.length === 0 && (
              
              <div className="text-center py-12">
                <GitBranch className="h-12 w-12 text-muted mx-auto mb-4" />
                <h3 className="text-lg font-medium text-foreground mb-2">{t('noChangesFound')}</h3>
                <p className="text-secondary">{t('tryAdjustingYourSearchOrFilters')}</p>
              </div>
            )}

            {/* Pagination */}
            <div className="px-4 py-3 border-t border-border flex items-center justify-between">
              <div className="text-sm text-secondary">
                {t('showingCountOfTotalChanges', { count: changes.length, total: pagination.total })}
              </div>
              <div className="flex space-x-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page <= 1}
                  onClick={() => setPage(p => Math.max(1, p - 1))}
                >
                  {t('previous')}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page >= pagination.totalPages}
                  onClick={() => setPage(p => p + 1)}
                >
                  {t('next')}
                </Button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
