'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { usePermission } from '@/stores/auth';
import { getErrorMessage } from '@/lib/errorMessages';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Plus,
  Search,
  Filter,
  ChevronDown,
  AlertCircle,
  Clock,
  MoreHorizontal,
  Loader2,
  CheckCircle,
  XCircle,
  Eye,
  Edit,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuItem, DropdownMenuDivider } from '@/components/ui/dropdown-menu';
import { useIssues, Issue, useChangeIssueStatus } from '@/hooks/useApi';

const statusColors: Record<string, { bg: string; text: string; ring: string }> = {
  new: { bg: 'bg-info-subtle', text: 'text-info', ring: 'ring-info/20' },
  assigned: { bg: 'bg-info-subtle', text: 'text-info', ring: 'ring-info/20' },
  in_progress: { bg: 'bg-warning-subtle', text: 'text-warning', ring: 'ring-warning/20' },
  pending: { bg: 'bg-warning-subtle', text: 'text-warning', ring: 'ring-warning/20' },
  resolved: { bg: 'bg-success-subtle', text: 'text-success', ring: 'ring-success/20' },
  closed: { bg: 'bg-surface-hover', text: 'text-secondary', ring: 'ring-border-strong' },
};

const makePriorityColors = (t: Translator): Record<string, { bg: string; text: string; ring: string; label: string }> => ({
  critical: { bg: 'bg-error-subtle', text: 'text-error', ring: 'ring-error/20', label: t('critical') },
  high: { bg: 'bg-error-subtle', text: 'text-error', ring: 'ring-error/20', label: t('high') },
  medium: { bg: 'bg-warning-subtle', text: 'text-warning', ring: 'ring-warning/20', label: t('medium') },
  low: { bg: 'bg-info-subtle', text: 'text-info', ring: 'ring-info/20', label: t('low') },
});

const makeStatusLabels = (t: Translator): Record<string, string> => ({
  new: t('new'),
  assigned: t('assigned'),
  in_progress: t('inProgress'),
  pending: t('pending'),
  resolved: t('resolved'),
  closed: t('closed'),
});

export default function IssuesPage() {
  const locale = useLocale();
  const t = useTranslations('issues.list');
  const priorityColors = useMemo(() => makePriorityColors(t), [t]);
  const statusLabels = useMemo(() => makeStatusLabels(t), [t]);
  const [actionError, setActionError] = useState('');
  const canUpdate = usePermission('issues:update');
  const canResolve = usePermission('issues:resolve');
  const router = useRouter();
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [priorityFilter, setPriorityFilter] = useState<string>('all');
  const [assignedFilter, setAssignedFilter] = useState<string>('all');
  const [showFilters, setShowFilters] = useState(false);
  const [page, setPage] = useState(1);

  const { data, isLoading, error, refetch } = useIssues({
    page,
    limit: 20,
    status: statusFilter !== 'all' ? statusFilter : undefined,
    priority: priorityFilter !== 'all' ? priorityFilter : undefined,
    search: searchQuery || undefined,
    assignedTo: assignedFilter === 'me' ? 'me' : assignedFilter === 'unassigned' ? 'unassigned' : undefined,
  });

  const issues = data?.data ?? [];
  const pagination = data?.pagination ?? { page: 1, limit: 20, total: 0, totalPages: 1 };

  const changeStatusMutation = useChangeIssueStatus();

  const handleStatusChange = async (issueId: string, newStatus: string) => {
    setActionError('');
    try {
      await changeStatusMutation.mutateAsync({ id: issueId, status: newStatus });
    } catch (error) {
      setActionError(getErrorMessage(error));
    } finally {
      void refetch();
    }
  };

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
      
      <div className="bg-error-subtle border border-error rounded-lg p-6 text-center">
        <AlertCircle className="h-12 w-12 text-error mx-auto mb-4" />
        <h3 className="text-lg font-medium text-error mb-2">{t('errorLoadingIssues')}</h3>
        <p className="text-error">{t('pleaseTryRefreshingThePage')}</p>
      </div>
    );
  }

  return (
    
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">{t('issues')}</h1>
          <p className="mt-1 text-sm text-secondary">
            {t('manageAndTrackItIncidentsAnd')}
          </p>
        </div>
        <Link href="/issues/new">
          <Button>
            <Plus className="h-4 w-4 me-2" />
            {t('newIssue')}
          </Button>
        </Link>
      </div>

      {actionError &&  <p role="alert" className="rounded-lg bg-error-subtle p-3 text-error">{actionError}</p>}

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
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setPage(1);
              }}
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
                <option value="all">{t('allStatus')}</option>
                <option value="new">{t('new')}</option>
                <option value="assigned">{t('assigned')}</option>
                <option value="in_progress">{t('inProgress')}</option>
                <option value="pending">{t('pending')}</option>
                <option value="resolved">{t('resolved')}</option>
                <option value="closed">{t('closed')}</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-foreground mb-1">{t('priority')}</label>
              <select
                value={priorityFilter}
                onChange={(e) => {
                  setPriorityFilter(e.target.value);
                  setPage(1);
                }}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="all">{t('allPriorities')}</option>
                <option value="critical">{t('critical')}</option>
                <option value="high">{t('high')}</option>
                <option value="medium">{t('medium')}</option>
                <option value="low">{t('low')}</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-foreground mb-1">{t('assignedTo')}</label>
              <select
                value={assignedFilter}
                onChange={(e) => {
                  setAssignedFilter(e.target.value);
                  setPage(1);
                }}
                className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="all">{t('allUsers')}</option>
                <option value="me">{t('assignedToMe')}</option>
                <option value="unassigned">{t('unassigned')}</option>
              </select>
            </div>
          </div>
        )}
      </div>

      {/* Issues Table */}
      <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
        {isLoading ? (
          
          <div className="flex items-center justify-center h-64">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
            <span className="ms-2 text-secondary">{t('loadingIssues')}</span>
          </div>
        ) : (
          
          <>
            <table className="min-w-full divide-y divide-border">
              <thead className="bg-background">
                <tr>
                  <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-muted bg-background border-b border-border">
                    {t('issue')}
                  </th>
                  <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-muted bg-background border-b border-border">
                    {t('priority')}
                  </th>
                  <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-muted bg-background border-b border-border">
                    {t('status')}
                  </th>
                  <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-muted bg-background border-b border-border">
                    {t('assignedTo')}
                  </th>
                  <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-muted bg-background border-b border-border">
                    {t('updated')}
                  </th>
                  <th className="px-4 py-3 text-end text-xs font-medium uppercase tracking-wider text-muted bg-background border-b border-border">
                    {t('actions')}
                  </th>
                </tr>
              </thead>
              <tbody className="bg-surface divide-y divide-border">
                {issues.map((issue: Issue) => {
                  const priority = issue.priority || 'medium';
                  const status = issue.status || 'new';
                  const priorityStyle = priorityColors[priority] || priorityColors.medium;
                  const statusStyle = statusColors[status] || statusColors.new;

                  return (
                    
                    <tr key={issue.id} className="border-b border-border last:border-0 hover:bg-surface-hover transition-colors duration-150">
                      <td className="px-4 py-3">
                        <div className="flex items-start">
                          <AlertCircle className={`h-5 w-5 me-3 mt-0.5 ${
                            priority === 'critical' || priority === 'high' ? 'text-error' : 'text-muted'
                          }`} />
                          <div>
                            <Link
                              href={`/issues/${issue.id}`}
                              className="text-sm font-medium text-primary hover:text-primary-hover"
                            >
                              {issue.issue_number}
                            </Link>
                            <p className="text-sm text-foreground mt-1">{issue.title}</p>
                            {issue.application_name && (
                              
                              <p className="text-xs text-muted mt-1">
                                {t('appApplicationname', { applicationName: issue.application_name })}
                              </p>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ring-1 ring-inset ${priorityStyle.bg} ${priorityStyle.text} ${priorityStyle.ring}`}
                        >
                          {priorityStyle.label}
                        </span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ring-1 ring-inset ${statusStyle.bg} ${statusStyle.text} ${statusStyle.ring}`}
                        >
                          {statusLabels[status] || status}
                        </span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {issue.assignee_name ? (
                          
                          <div className="flex items-center">
                            <div className="h-8 w-8 rounded-full bg-primary-subtle flex items-center justify-center text-sm font-medium text-primary">
                              {issue.assignee_name.charAt(0)}
                            </div>
                            <span className="ms-2 text-sm text-foreground">
                              {issue.assignee_name}
                            </span>
                          </div>
                        ) : (
                          
                          <span className="text-sm text-secondary italic">{t('unassigned')}</span>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="flex items-center text-sm text-secondary">
                          <Clock className="h-4 w-4 me-1" />
                          {formatDate(issue.updated_at)}
                        </div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-end">
                        <DropdownMenu
                          trigger={
                            
                            <button aria-label={t('actionsForNumber', { number: issue.issue_number })} className="text-muted hover:text-foreground p-1 rounded hover:bg-surface-hover">
                              <MoreHorizontal className="h-5 w-5" />
                            </button>
                          }
                        >
                          <DropdownMenuItem onClick={() => router.push(`/issues/${issue.id}`)}>
                            <Eye className="h-4 w-4 me-2" />
                            {t('viewDetails')}
                          </DropdownMenuItem>
                          {canUpdate &&  <DropdownMenuItem onClick={() => router.push(`/issues/${issue.id}/edit`)}>
                            <Edit className="h-4 w-4 me-2" />{' '}{t('edit')}
                          </DropdownMenuItem>}
                          {canUpdate && <DropdownMenuDivider />}
                          {canUpdate && issue.status !== 'in_progress' && (
                            
                            <DropdownMenuItem onClick={() => handleStatusChange(issue.id, 'in_progress')}>
                              <CheckCircle className="h-4 w-4 me-2" />
                              {t('markInProgress')}
                            </DropdownMenuItem>
                          )}
                          {canUpdate && canResolve && ['assigned','in_progress','pending'].includes(issue.status) && (
                            
                            <DropdownMenuItem onClick={() => handleStatusChange(issue.id, 'resolved')}>
                              <CheckCircle className="h-4 w-4 me-2" />
                              {t('markResolved')}
                            </DropdownMenuItem>
                          )}
                          {canUpdate && ['new','assigned','in_progress','pending','resolved'].includes(issue.status) && (
                            
                            <DropdownMenuItem onClick={() => handleStatusChange(issue.id, 'closed')}>
                              <XCircle className="h-4 w-4 me-2" />
                              {t('closeIssue')}
                            </DropdownMenuItem>
                          )}
                        </DropdownMenu>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {issues.length === 0 && (
              
              <div className="text-center py-12">
                <AlertCircle className="h-12 w-12 text-muted mx-auto mb-4" />
                <h3 className="text-lg font-medium text-foreground mb-2">{t('noIssuesFound')}</h3>
                <p className="text-secondary">{t('tryAdjustingYourSearchOrFilters')}</p>
              </div>
            )}

            {/* Pagination */}
            <div className="px-4 py-3 border-t border-border flex items-center justify-between">
              <div className="text-sm text-secondary">
                {t('showingCountOfTotalIssues', { count: issues.length, total: pagination.total })}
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
