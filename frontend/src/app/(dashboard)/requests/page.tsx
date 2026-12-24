'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Search,
  Filter,
  ChevronDown,
  AlertCircle,
  Clock,
  MoreHorizontal,
  Loader2,
  Eye,
  CheckCircle,
  XCircle,
  Play,
  FileText,
  User,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuItem, DropdownMenuDivider } from '@/components/ui/dropdown-menu';
import {
  useServiceRequests,
  ServiceRequest,
  useStartServiceRequest,
  useCompleteServiceRequest,
  useCancelServiceRequest,
} from '@/hooks/useApi';

const makeStatusColors = (t: Translator): Record<string, { bg: string; text: string; label: string }> => ({
  submitted: { bg: 'bg-primary-subtle', text: 'text-primary', label: t('submitted') },
  pending_approval: { bg: 'bg-warning-subtle', text: 'text-warning', label: t('pendingApproval') },
  approved: { bg: 'bg-success-subtle', text: 'text-success', label: t('approved') },
  rejected: { bg: 'bg-error-subtle', text: 'text-error', label: t('rejected') },
  assigned: { bg: 'bg-primary-subtle', text: 'text-primary', label: t('assigned') },
  in_progress: { bg: 'bg-primary-subtle', text: 'text-primary', label: t('inProgress') },
  pending: { bg: 'bg-warning-subtle', text: 'text-warning', label: t('pending') },
  completed: { bg: 'bg-success-subtle', text: 'text-success', label: t('completed') },
  cancelled: { bg: 'bg-background', text: 'text-foreground', label: t('cancelled') },
});

const makePriorityColors = (t: Translator): Record<string, { bg: string; text: string; label: string }> => ({
  critical: { bg: 'bg-error-subtle', text: 'text-error', label: t('critical') },
  high: { bg: 'bg-warning-subtle', text: 'text-warning', label: t('high') },
  medium: { bg: 'bg-warning-subtle', text: 'text-warning', label: t('medium') },
  low: { bg: 'bg-primary-subtle', text: 'text-primary', label: t('low') },
});

export default function RequestsPage() {
  const locale = useLocale();
  const t = useTranslations('requests.list');
  const statusColors = useMemo(() => makeStatusColors(t), [t]);
  const priorityColors = useMemo(() => makePriorityColors(t), [t]);
  const router = useRouter();
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [priorityFilter, setPriorityFilter] = useState<string>('all');
  const [showFilters, setShowFilters] = useState(false);
  const [page, setPage] = useState(1);

  const { data, isLoading, error, refetch } = useServiceRequests({
    page,
    limit: 20,
    status: statusFilter !== 'all' ? statusFilter : undefined,
    priority: priorityFilter !== 'all' ? priorityFilter : undefined,
    search: searchQuery || undefined,
  });

  const requests = data?.data ?? [];
  const pagination = data?.pagination ?? { page: 1, limit: 20, total: 0, totalPages: 1 };

  const startMutation = useStartServiceRequest();
  const completeMutation = useCompleteServiceRequest();
  const cancelMutation = useCancelServiceRequest();

  const handleStart = async (requestId: string) => {
    try {
      await startMutation.mutateAsync(requestId);
      refetch();
    } catch (error) {
      console.error('Failed to start request:', error);
    }
  };

  const handleComplete = async (requestId: string) => {
    try {
      await completeMutation.mutateAsync({ id: requestId });
      refetch();
    } catch (error) {
      console.error('Failed to complete request:', error);
    }
  };

  const handleCancel = async (requestId: string, requestNumber: string) => {
    const reason = window.prompt(t('enterCancellationReasonForRequestnumber', { requestNumber }));
    if (reason) {
      try {
        await cancelMutation.mutateAsync({ id: requestId, reason });
        refetch();
      } catch (error) {
        console.error('Failed to cancel request:', error);
      }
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
      
      <div className="bg-error-subtle border border-red-200 rounded-lg p-6 text-center">
        <AlertCircle className="h-12 w-12 text-error mx-auto mb-4" />
        <h3 className="text-lg font-medium text-error mb-2">{t('errorLoadingServiceRequests')}</h3>
        <p className="text-error">{t('pleaseTryRefreshingThePage')}</p>
      </div>
    );
  }

  return (
    
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">{t('serviceRequests')}</h1>
          <p className="mt-1 text-sm text-muted">
            {t('viewAndManageAllServiceRequests')}
          </p>
        </div>
        <div className="flex space-x-3">
          <Link href="/requests/approvals">
            <Button variant="outline">
              <CheckCircle className="h-4 w-4 me-2" />
              {t('pendingApprovals')}
            </Button>
          </Link>
          <Link href="/catalog">
            <Button>
              <FileText className="h-4 w-4 me-2" />
              {t('serviceCatalog')}
            </Button>
          </Link>
        </div>
      </div>

      {/* Search and Filters */}
      <div className="bg-surface rounded-lg shadow p-4">
        <div className="flex flex-col sm:flex-row gap-4">
          <div className="flex-1 relative">
            <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted" />
            <input
              type="text"
              placeholder={t('searchByRequestNumberOrCatalog')}
              maxLength={200}
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setPage(1);
              }}
              className="w-full ps-10 pe-4 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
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
          
          <div className="mt-4 pt-4 border-t border-border grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-secondary mb-1">{t('status')}</label>
              <select
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="all">{t('allStatus')}</option>
                <option value="submitted">{t('submitted')}</option>
                <option value="pending_approval">{t('pendingApproval')}</option>
                <option value="approved">{t('approved')}</option>
                <option value="rejected">{t('rejected')}</option>
                <option value="in_progress">{t('inProgress')}</option>
                <option value="completed">{t('completed')}</option>
                <option value="cancelled">{t('cancelled')}</option>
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
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="all">{t('allPriorities')}</option>
                <option value="critical">{t('critical')}</option>
                <option value="high">{t('high')}</option>
                <option value="medium">{t('medium')}</option>
                <option value="low">{t('low')}</option>
              </select>
            </div>
          </div>
        )}
      </div>

      {/* Requests Table */}
      <div className="bg-surface rounded-lg shadow overflow-hidden">
        {isLoading ? (
          
          <div className="flex items-center justify-center h-64">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
            <span className="ms-2 text-muted">{t('loadingRequests')}</span>
          </div>
        ) : (
          
          <>
            <table className="min-w-full divide-y divide-border">
              <thead className="bg-surface-hover">
                <tr>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('request')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('catalogItem')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('priority')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('status')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('requester')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('created')}
                  </th>
                  <th className="px-6 py-3 text-end text-xs font-medium text-muted uppercase tracking-wider">
                    {t('actions')}
                  </th>
                </tr>
              </thead>
              <tbody className="bg-surface divide-y divide-border">
                {requests.map((request: ServiceRequest) => {
                  const priority = request.priority || 'medium';
                  const status = request.status || 'submitted';
                  const priorityStyle = priorityColors[priority] || priorityColors.medium;
                  const statusStyle = statusColors[status] || statusColors.submitted;

                  return (
                    
                    <tr key={request.id} className="hover:bg-surface-hover">
                      <td className="px-6 py-4">
                        <div className="flex items-start">
                          <FileText className="h-5 w-5 me-3 mt-0.5 text-muted" />
                          <div>
                            <Link
                              href={`/requests/${request.id}`}
                              className="text-sm font-medium text-primary hover:text-primary"
                            >
                              {request.request_number}
                            </Link>
                            {request.notes && (
                              
                              <p className="text-xs text-muted mt-1 truncate max-w-xs">
                                {request.notes}
                              </p>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-6 py-4">
                        <div>
                          <p className="text-sm text-foreground">{request.catalog_item_name}</p>
                          {request.catalog_item_category && (
                            
                            <p className="text-xs text-muted">{request.catalog_item_category}</p>
                          )}
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${priorityStyle.bg} ${priorityStyle.text}`}
                        >
                          {priorityStyle.label}
                        </span>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${statusStyle.bg} ${statusStyle.text}`}
                        >
                          {statusStyle.label}
                        </span>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="flex items-center">
                          <div className="h-8 w-8 rounded-full bg-surface-hover flex items-center justify-center text-sm font-medium text-secondary">
                            {request.requester_name?.charAt(0) || <User className="h-4 w-4" />}
                          </div>
                          <div className="ms-2">
                            <p className="text-sm text-foreground">{request.requester_name || t('unknown')}</p>
                            {request.requested_for_name && request.requested_for_name !== request.requester_name && (
                              
                              <p className="text-xs text-muted">{t('forRequestedforname', { requestedForName: request.requested_for_name })}</p>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="flex items-center text-sm text-muted">
                          <Clock className="h-4 w-4 me-1" />
                          {formatDate(request.created_at)}
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-end">
                        <DropdownMenu
                          trigger={
                            
                            <button className="text-muted hover:text-secondary p-1 rounded hover:bg-surface-hover">
                              <MoreHorizontal className="h-5 w-5" />
                            </button>
                          }
                        >
                          <DropdownMenuItem onClick={() => router.push(`/requests/${request.id}`)}>
                            <Eye className="h-4 w-4 me-2" />
                            {t('viewDetails')}
                          </DropdownMenuItem>
                          <DropdownMenuDivider />
                          {(request.status === 'approved' || request.status === 'assigned') && (
                            
                            <DropdownMenuItem onClick={() => handleStart(request.id)}>
                              <Play className="h-4 w-4 me-2" />
                              {t('startFulfillment')}
                            </DropdownMenuItem>
                          )}
                          {request.status === 'in_progress' && (
                            
                            <DropdownMenuItem onClick={() => handleComplete(request.id)}>
                              <CheckCircle className="h-4 w-4 me-2" />
                              {t('markComplete')}
                            </DropdownMenuItem>
                          )}
                          {!['completed', 'cancelled', 'rejected'].includes(request.status) && (
                            
                            <>
                              <DropdownMenuDivider />
                              <DropdownMenuItem
                                variant="danger"
                                onClick={() => handleCancel(request.id, request.request_number)}
                              >
                                <XCircle className="h-4 w-4 me-2" />
                                {t('cancelRequest')}
                              </DropdownMenuItem>
                            </>
                          )}
                        </DropdownMenu>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {requests.length === 0 && (
              
              <div className="text-center py-12">
                <FileText className="h-12 w-12 text-muted mx-auto mb-4" />
                <h3 className="text-lg font-medium text-foreground mb-2">{t('noRequestsFound')}</h3>
                <p className="text-muted mb-4">{t('tryAdjustingYourSearchOrFilters')}</p>
                <Link href="/catalog">
                  <Button>{t('browseServiceCatalog')}</Button>
                </Link>
              </div>
            )}

            {/* Pagination */}
            {requests.length > 0 && (
              
              <div className="px-6 py-4 border-t border-border flex items-center justify-between">
                <div className="text-sm text-muted">
                  {t('showingCountOfTotalRequests', { count: requests.length, total: pagination.total })}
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
            )}
          </>
        )}
      </div>
    </div>
  );
}
