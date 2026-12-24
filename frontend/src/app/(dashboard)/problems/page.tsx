'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { plainField } from '@/lib/rich-text';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Plus,
  Search,
  Filter,
  ChevronDown,
  AlertTriangle,
  Clock,
  MoreHorizontal,
  Loader2,
  CheckCircle,
  Lightbulb,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useProblems, Problem } from '@/hooks/useApi';

const statusColors: Record<string, { bg: string; text: string }> = {
  new: { bg: 'bg-info-subtle', text: 'text-foreground' },
  assigned: { bg: 'bg-info-subtle', text: 'text-info' },
  investigating: { bg: 'bg-warning-subtle', text: 'text-warning' },
  root_cause_identified: { bg: 'bg-warning-subtle', text: 'text-warning' },
  known_error: { bg: 'bg-info-subtle', text: 'text-info' },
  resolved: { bg: 'bg-success-subtle', text: 'text-success' },
  closed: { bg: 'bg-background', text: 'text-foreground' },
};

const makePriorityColors = (t: Translator): Record<string, { bg: string; text: string; label: string }> => ({
  critical: { bg: 'bg-error-subtle', text: 'text-error', label: t('critical') },
  high: { bg: 'bg-warning-subtle', text: 'text-warning', label: t('high') },
  medium: { bg: 'bg-warning-subtle', text: 'text-warning', label: t('medium') },
  low: { bg: 'bg-info-subtle', text: 'text-foreground', label: t('low') },
});

const makeStatusLabels = (t: Translator): Record<string, string> => ({
  new: t('new'),
  assigned: t('assigned'),
  investigating: t('investigating'),
  root_cause_identified: t('rootCauseIdentified'),
  known_error: t('knownError'),
  resolved: t('resolved'),
  closed: t('closed'),
});

const typeColors: Record<string, { bg: string; text: string }> = {
  reactive: { bg: 'bg-error-subtle', text: 'text-error' },
  proactive: { bg: 'bg-success-subtle', text: 'text-success' },
};

export default function ProblemsPage() {
  const locale = useLocale();
  const t = useTranslations('problems.list');
  const priorityColors = useMemo(() => makePriorityColors(t), [t]);
  const statusLabels = useMemo(() => makeStatusLabels(t), [t]);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [priorityFilter, setPriorityFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [showFilters, setShowFilters] = useState(false);
  const [page, setPage] = useState(1);

  const { data, isLoading, error } = useProblems({
    page,
    limit: 20,
    status: statusFilter !== 'all' ? statusFilter : undefined,
    priority: priorityFilter !== 'all' ? priorityFilter : undefined,
    problemType: typeFilter !== 'all' ? typeFilter : undefined,
    search: searchQuery || undefined,
  });

  const problems = data?.data ?? [];
  const pagination = data?.pagination ?? { page: 1, limit: 20, total: 0, totalPages: 1 };

  const formatDate = (dateString: string) => {
    const date = new Date(dateString);
    return date.toLocaleDateString(locale, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  if (error) {
    return (
      
      <div className="bg-error-subtle border border-red-200 rounded-xl p-6 text-center">
        <AlertTriangle className="h-12 w-12 text-error mx-auto mb-4" />
        <h3 className="text-lg font-medium text-error mb-2">{t('errorLoadingProblems')}</h3>
        <p className="text-error">{t('pleaseTryRefreshingThePage')}</p>
      </div>
    );
  }

  return (
    
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">{t('problems')}</h1>
          <p className="mt-1 text-sm text-muted">
            {t('rootCauseAnalysisAndKnownError')}
          </p>
        </div>
        <Link href="/problems/new">
          <Button>
            <Plus className="h-4 w-4 me-2" />
            {t('newProblem')}
          </Button>
        </Link>
      </div>

      {/* Quick Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        <div className="bg-surface rounded-xl shadow-sm p-4">
          <div className="flex items-center">
            <AlertTriangle className="h-8 w-8 text-warning me-3" />
            <div>
              <p className="text-sm text-muted">{t('openProblems')}</p>
              <p className="text-2xl font-bold text-foreground">{data?.summary?.open ?? '…'}</p>
            </div>
          </div>
        </div>
        <div className="bg-surface rounded-xl shadow-sm p-4">
          <div className="flex items-center">
            <Lightbulb className="h-8 w-8 text-purple-500 me-3" />
            <div>
              <p className="text-sm text-muted">{t('knownErrors')}</p>
              <p className="text-2xl font-bold text-foreground">{data?.summary?.knownErrors ?? '…'}</p>
            </div>
          </div>
        </div>
        <div className="bg-surface rounded-xl shadow-sm p-4">
          <div className="flex items-center">
            <Search className="h-8 w-8 text-primary me-3" />
            <div>
              <p className="text-sm text-muted">{t('investigating')}</p>
              <p className="text-2xl font-bold text-foreground">{data?.summary?.investigating ?? '…'}</p>
            </div>
          </div>
        </div>
        <div className="bg-surface rounded-xl shadow-sm p-4">
          <div className="flex items-center">
            <CheckCircle className="h-8 w-8 text-success me-3" />
            <div>
              <p className="text-sm text-muted">{t('resolved')}</p>
              <p className="text-2xl font-bold text-foreground">{data?.summary?.resolved ?? '…'}</p>
            </div>
          </div>
        </div>
      </div>

      {/* Search and Filters */}
      <div className="bg-surface rounded-xl shadow-sm p-4">
        <div className="flex flex-col sm:flex-row gap-4">
          <div className="flex-1 relative">
            <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted" />
            <input
              type="text"
              placeholder={t('searchByNumberOrTitle')}
              maxLength={200}
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setPage(1);
              }}
              className="w-full ps-10 pe-4 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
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
              <label className="block text-sm font-medium text-secondary mb-1">{t('status')}</label>
              <select
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
              >
                <option value="all">{t('allStatus')}</option>
                <option value="new">{t('new')}</option>
                <option value="assigned">{t('assigned')}</option>
                <option value="investigating">{t('investigating')}</option>
                <option value="root_cause_identified">{t('rootCauseIdentified')}</option>
                <option value="known_error">{t('knownError')}</option>
                <option value="resolved">{t('resolved')}</option>
                <option value="closed">{t('closed')}</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-secondary mb-1">{t('priority')}</label>
              <select
                value={priorityFilter}
                onChange={(e) => {
                  setPriorityFilter(e.target.value);
                  setPage(1);
                }}
                className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
              >
                <option value="all">{t('allPriorities')}</option>
                <option value="critical">{t('critical')}</option>
                <option value="high">{t('high')}</option>
                <option value="medium">{t('medium')}</option>
                <option value="low">{t('low')}</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-secondary mb-1">{t('problemType')}</label>
              <select
                value={typeFilter}
                onChange={(e) => {
                  setTypeFilter(e.target.value);
                  setPage(1);
                }}
                className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
              >
                <option value="all">{t('allTypes')}</option>
                <option value="reactive">{t('reactive')}</option>
                <option value="proactive">{t('proactive')}</option>
              </select>
            </div>
          </div>
        )}
      </div>

      {/* Problems Table */}
      <div className="bg-surface rounded-xl shadow-sm overflow-hidden">
        {isLoading ? (
          
          <div className="flex items-center justify-center h-64">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
            <span className="ms-2 text-muted">{t('loadingProblems')}</span>
          </div>
        ) : (
          
          <>
            <table className="min-w-full divide-y divide-border">
              <thead className="bg-background">
                <tr>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('problem')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('priorityType')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('status')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('assignedTo')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('linkedIssues')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('updated')}
                  </th>
                  <th className="px-6 py-3 text-end text-xs font-medium text-muted uppercase tracking-wider">
                    {t('actions')}
                  </th>
                </tr>
              </thead>
              <tbody className="bg-surface divide-y divide-border">
                {problems.map((problem: Problem) => {
                  const priority = problem.priority || 'medium';
                  const status = problem.status || 'new';
                  const problemType = problem.problem_type || 'reactive';
                  const priorityStyle = priorityColors[priority] || priorityColors.medium;
                  const statusStyle = statusColors[status] || statusColors.new;
                  const typeStyle = typeColors[problemType] || typeColors.reactive;

                  return (
                    
                    <tr key={problem.id} className="hover:bg-background">
                      <td className="px-6 py-4">
                        <div className="flex items-start">
                          <AlertTriangle className={`h-5 w-5 me-3 mt-0.5 ${
                            priority === 'critical' || priority === 'high' ? 'text-error' : 'text-warning'
                          }`} />
                          <div>
                            <div className="flex items-center gap-2">
                              <Link
                                href={`/problems/${problem.id}`}
                                className="text-sm font-medium text-primary hover:text-foreground"
                              >
                                {problem.problem_number}
                              </Link>
                              {problem.is_known_error && (
                                
                                <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-info-subtle text-info">
                                  <Lightbulb className="h-3 w-3 me-1" />
                                  {t('kedb')}
                                </span>
                              )}
                            </div>
                            <p className="text-sm text-foreground mt-1">{plainField(problem.title)}</p>
                            {problem.application_name && (
                              
                              <p className="text-xs text-muted mt-1">
                                {t('appApplicationname', { applicationName: problem.application_name })}
                              </p>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="space-y-1">
                          <span
                            className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${priorityStyle.bg} ${priorityStyle.text}`}
                          >
                            {priorityStyle.label}
                          </span>
                          <br />
                          <span
                            className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${typeStyle.bg} ${typeStyle.text}`}
                          >
                            {problemType.charAt(0).toUpperCase() + problemType.slice(1)}
                          </span>
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${statusStyle.bg} ${statusStyle.text}`}
                        >
                          {statusLabels[status] || status}
                        </span>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        {problem.assignee_name ? (
                          
                          <div className="flex items-center">
                            <div className="h-8 w-8 rounded-full bg-surface-hover flex items-center justify-center text-sm font-medium text-secondary">
                              {problem.assignee_name.charAt(0)}
                            </div>
                            <span className="ms-2 text-sm text-foreground">
                              {problem.assignee_name}
                            </span>
                          </div>
                        ) : (
                          
                          <span className="text-sm text-muted italic">{t('unassigned')}</span>
                        )}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <span className="text-sm text-foreground">
                          {t('linkedissuescountIssues', { linkedIssuesCount: problem.linked_issues_count || 0 })}
                        </span>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="flex items-center text-sm text-muted">
                          <Clock className="h-4 w-4 me-1" />
                          {formatDate(problem.updated_at)}
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-end">
                        <button className="text-muted hover:text-secondary">
                          <MoreHorizontal className="h-5 w-5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {problems.length === 0 && (
              
              <div className="text-center py-12">
                <AlertTriangle className="h-12 w-12 text-muted mx-auto mb-4" />
                <h3 className="text-lg font-medium text-foreground mb-2">{t('noProblemsFound')}</h3>
                <p className="text-muted">{t('tryAdjustingYourSearchOrFilters')}</p>
              </div>
            )}

            {/* Pagination */}
            <div className="px-6 py-4 border-t border-border flex items-center justify-between">
              <div className="text-sm text-muted">
                {t('showingCountOfTotalProblems', { count: problems.length, total: pagination.total })}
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
