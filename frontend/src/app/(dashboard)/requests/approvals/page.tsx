'use client';

import { useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Search,
  AlertCircle,
  Clock,
  Loader2,
  Eye,
  CheckCircle,
  XCircle,
  FileText,
  User,
  ChevronLeft,
  MessageSquare,
  Forward,
} from 'lucide-react';
import type { PendingRequestApproval } from '@/lib/api';
import { getErrorMessage } from '@/lib/errorMessages';
import { Button } from '@/components/ui/button';
import {
  usePendingRequestApprovals,
  useApproveRequest,
  useRejectRequest,
  useDelegateApproval,
  useApprovalDelegates,
} from '@/hooks/useApi';

const makePriorityColors = (t: Translator): Record<string, { bg: string; text: string; label: string }> => ({
  critical: { bg: 'bg-error-subtle', text: 'text-error', label: t('critical') },
  high: { bg: 'bg-warning-subtle', text: 'text-warning', label: t('high') },
  medium: { bg: 'bg-warning-subtle', text: 'text-warning', label: t('medium') },
  low: { bg: 'bg-primary-subtle', text: 'text-primary', label: t('low') },
});

interface ApprovalModalProps {
  request: PendingRequestApproval;
  action: 'approve' | 'reject';
  onClose: () => void;
  onSubmit: (comments: string) => void;
  isLoading: boolean;
  error: string;
}

function ApprovalModal({ request, action, onClose, onSubmit, isLoading, error }: ApprovalModalProps) {
  const t = useTranslations('requests.approvals');
  const [comments, setComments] = useState('');


  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSubmit(comments);
  };

  return (
    
    <div role="dialog" aria-modal="true" aria-labelledby="approval-dialog-title" className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-surface rounded-lg shadow-xl max-w-md w-full mx-4">
        <div className="p-6">
          <h3 id="approval-dialog-title" className="text-lg font-semibold text-foreground mb-2">
            {action === 'approve' ? t('approveRequest') : t('rejectRequest')}
          </h3>
          <p className="text-sm text-secondary mb-4">
            {action === 'approve'
              ? t('areYouSureYouWantTo', { requestNumber: request.request_number })
              : t('areYouSureYouWantTo2', { requestNumber: request.request_number })}
          </p>

          <div className="bg-surface-hover rounded-lg p-4 mb-4">
            <p className="text-sm font-medium text-foreground">{request.catalog_item_name}</p>
            <p className="text-xs text-muted mt-1">{t('requestedByRequestername', { requesterName: request.requester_name ?? '' })}</p>
          </div>

          {error &&  <p role="alert" className="mb-3 rounded-md bg-error-subtle p-3 text-sm text-error">{error}</p>}
          <form onSubmit={handleSubmit}>
            <div className="mb-4">
              <label className="block text-sm font-medium text-secondary mb-1">
                {t('comments')}{' '}{action === 'reject' &&  <span className="text-error">*</span>}
              </label>
              <textarea
                aria-label={t('comments')}
                maxLength={2000}
                value={comments}
                onChange={(e) => setComments(e.target.value)}
                placeholder={action === 'approve' ? t('optionalApprovalComments') : t('pleaseProvideAReasonForRejection')}
                required={action === 'reject'}
                rows={3}
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </div>

            <div className="flex justify-end space-x-3">
              <Button type="button" variant="outline" onClick={onClose} disabled={isLoading}>
                {t('cancel')}
              </Button>
              <Button
                type="submit"
                variant={action === 'approve' ? 'primary' : 'danger'}
                disabled={isLoading || (action === 'reject' && !comments.trim())}
              >
                {isLoading ? (
                  
                  <>
                    <Loader2 className="h-4 w-4 me-2 animate-spin" />
                    {t('processing')}
                  </>
                ) : action === 'approve' ? (
                  
                  <>
                    <CheckCircle className="h-4 w-4 me-2" />
                    {t('approve')}
                  </>
                ) : (
                  
                  <>
                    <XCircle className="h-4 w-4 me-2" />
                    {t('reject')}
                  </>
                )}
              </Button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}

interface DelegationModalProps {
  request: PendingRequestApproval;
  onClose: () => void;
  onSubmit: (delegateTo: string, comments: string) => void;
  isLoading: boolean;
  error: string;
}

function DelegationModal({ request, onClose, onSubmit, isLoading, error }: DelegationModalProps) {
  const t = useTranslations('requests.approvals');
  const [selectedUserId, setSelectedUserId] = useState('');
  const [comments, setComments] = useState('');
  const [userSearch, setUserSearch] = useState('');

  const { data: usersData, isLoading: loadingUsers, error: userError } = useApprovalDelegates(userSearch.trim());
  const users = usersData?.data ?? [];


  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedUserId) {
      onSubmit(selectedUserId, comments);
    }
  };

  return (
    
    <div role="dialog" aria-modal="true" aria-labelledby="approval-dialog-title" className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-surface rounded-lg shadow-xl max-w-md w-full mx-4">
        <div className="p-6">
          <h3 id="approval-dialog-title" className="text-lg font-semibold text-foreground mb-2">
            {t('delegateApproval')}
          </h3>
          <p className="text-sm text-secondary mb-4">
            {t('delegateTheApprovalOfRequestnumberTo', { requestNumber: request.request_number })}
          </p>

          <div className="bg-surface-hover rounded-lg p-4 mb-4">
            <p className="text-sm font-medium text-foreground">{request.catalog_item_name}</p>
            <p className="text-xs text-muted mt-1">{t('requestedByRequestername', { requesterName: request.requester_name ?? '' })}</p>
          </div>

          {error &&  <p role="alert" className="mb-3 rounded-md bg-error-subtle p-3 text-sm text-error">{error}</p>}
          <form onSubmit={handleSubmit}>
            <div className="mb-4">
              <label className="block text-sm font-medium text-secondary mb-1">
                {t('delegateTo')}{' '}<span className="text-error">*</span>
              </label>
              <input
                type="text"
                placeholder={t('searchForAUser')}
                value={userSearch}
                aria-label={t('searchEligibleDelegates')}
                onChange={e => { setSelectedUserId(''); setUserSearch(e.target.value); }}
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary mb-2"
              />
              {loadingUsers &&  <p role="status" className="text-sm text-muted">{t('findingEligibleDelegates')}</p>}
              {userError &&  <p role="alert" className="text-sm text-error">{getErrorMessage(userError)}</p>}
              {!loadingUsers && !userError && !users.length &&  <p className="text-sm text-muted">{t('noEligibleDelegatesFound')}</p>}
              {users.length > 0 && (
                
                <div className="max-h-40 overflow-y-auto border border-border rounded-md">
                  {users.map(user => (
                    
                    <button
                      key={user.id}
                      type="button"
                      onClick={() => {
                        setSelectedUserId(user.id);
                        setUserSearch(user.name);
                      }}
                      className={`w-full px-3 py-2 text-start text-sm hover:bg-surface-hover flex items-center ${
                        selectedUserId === user.id ? 'bg-primary-subtle' : ''
                      }`}
                    >
                      <div className="h-6 w-6 rounded-full bg-surface-hover flex items-center justify-center text-xs font-medium text-secondary me-2">
                        {user.name.charAt(0)}
                      </div>
                      <div>
                        <p className="font-medium text-foreground">{user.name}</p>
                        <p className="text-xs text-muted">{user.email}</p>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="mb-4">
              <label className="block text-sm font-medium text-secondary mb-1">
                {t('comments')}
              </label>
              <textarea
                aria-label={t('comments')}
                maxLength={2000}
                value={comments}
                onChange={(e) => setComments(e.target.value)}
                placeholder={t('optionalCommentsForTheDelegate')}
                rows={3}
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </div>

            <div className="flex justify-end space-x-3">
              <Button type="button" variant="outline" onClick={onClose} disabled={isLoading}>
                {t('cancel')}
              </Button>
              <Button
                type="submit"
                disabled={isLoading || !selectedUserId}
              >
                {isLoading ? (
                  
                  <>
                    <Loader2 className="h-4 w-4 me-2 animate-spin" />
                    {t('delegating')}
                  </>
                ) : (
                  
                  <>
                    <Forward className="h-4 w-4 me-2" />
                    {t('delegate')}
                  </>
                )}
              </Button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}

export default function PendingApprovalsPage() {
  const t = useTranslations('requests.approvals');
  const priorityColors = useMemo(() => makePriorityColors(t), [t]);
  const router = useRouter();
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [selectedRequest, setSelectedRequest] = useState<PendingRequestApproval | null>(null);
  const [actionType, setActionType] = useState<'approve' | 'reject' | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [delegationRequest, setDelegationRequest] = useState<PendingRequestApproval | null>(null);

  const [actionError, setActionError] = useState('');
  const [bulkMessage, setBulkMessage] = useState('');
  const [isBulkApproving, setIsBulkApproving] = useState(false);
  const { data, isLoading, error, refetch } = usePendingRequestApprovals();
  const allApprovals = data?.data ?? [];
  const search = searchQuery.trim().toLowerCase();
  const filtered = allApprovals.filter(approval =>
    [approval.request_number, approval.catalog_item_name, approval.requester_name, approval.requested_for_name, approval.notes]
      .some(value => value?.toLowerCase().includes(search)));
  const totalPages = Math.max(1, Math.ceil(filtered.length / 20));
  const currentPage = Math.min(page, totalPages);
  const requests = filtered.slice((currentPage - 1) * 20, currentPage * 20);
  const selected = requests.filter(approval => selectedIds.has(approval.id));

  const changePage = (next: number) => {
    setPage(next);
    setSelectedIds(new Set());
  };

  const approveMutation = useApproveRequest();
  const rejectMutation = useRejectRequest();
  const delegateMutation = useDelegateApproval();

  const handleOpenModal = (request: PendingRequestApproval, action: 'approve' | 'reject') => {
    setActionError('');
    setSelectedRequest(request);
    setActionType(action);
  };

  const handleCloseModal = () => {
    setActionError('');
    setSelectedRequest(null);
    setActionType(null);
  };

  const handleSubmitApproval = async (comments: string) => {
    if (!selectedRequest || !actionType) return;

    try {
      setActionError('');
      const approvalId = selectedRequest.id;
      if (actionType === 'approve') {
        await approveMutation.mutateAsync({
          requestId: selectedRequest.request_id,
          approvalId,
          comments: comments || undefined,
        });
      } else {
        await rejectMutation.mutateAsync({
          requestId: selectedRequest.request_id,
          approvalId,
          comments,
        });
      }
      handleCloseModal();
      refetch();
    } catch (error) {
      setActionError(getErrorMessage(error));
    }
  };

  const handleSelectAll = () => {
    if (selected.length === requests.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(requests.map(r => r.id)));
    }
  };

  const handleSelectOne = (id: string) => {
    const newSelected = new Set(selectedIds);
    if (newSelected.has(id)) {
      newSelected.delete(id);
    } else {
      newSelected.add(id);
    }
    setSelectedIds(newSelected);
  };

  const handleBulkApprove = async () => {
    if (isBulkApproving || !selected.length) return;
    if (!window.confirm(t('areYouSureYouWantTo3', { count: selected.length }))) return;
    setIsBulkApproving(true);
    setBulkMessage('');
    const failed = new Set<string>();
    const errors: string[] = [];
    try {
      for (const approval of selected) {
        try {
          await approveMutation.mutateAsync({
            requestId: approval.request_id, approvalId: approval.id, comments: 'Bulk approved',
          });
        } catch (cause) {
          failed.add(approval.id);
          errors.push(`${approval.request_number} (step ${approval.step_number}): ${getErrorMessage(cause)}`);
        }
      }
      setSelectedIds(failed);
      setBulkMessage(errors.length ? t('approvedValueOfCountValue2', { value: selected.length - failed.size, count: selected.length, value2: errors.join(' ') }) : '');
      refetch();
    } finally { setIsBulkApproving(false); }
  };

  const handleDelegateSubmit = async (delegateTo: string, comments: string) => {
    if (!delegationRequest) return;

    try {
      setActionError('');
      const approvalId = delegationRequest.id;

      await delegateMutation.mutateAsync({
        requestId: delegationRequest.request_id,
        approvalId,
        delegateTo,
        comments: comments || undefined,
      });
      setDelegationRequest(null);
      refetch();
    } catch (error) {
      setActionError(getErrorMessage(error));
    }
  };

  const getWaitingTime = (createdAt: string) => {
    const created = new Date(createdAt);
    const now = new Date();
    const diffHours = Math.floor((now.getTime() - created.getTime()) / (1000 * 60 * 60));

    if (diffHours < 1) return t('lessThanAnHour');
    if (diffHours < 24) return `${diffHours}h`;
    const days = Math.floor(diffHours / 24);
    return `${days}d ${diffHours % 24}h`;
  };

  if (error) {
    return (
      
      <div className="bg-error-subtle border border-red-200 rounded-lg p-6 text-center">
        <AlertCircle className="h-12 w-12 text-error mx-auto mb-4" />
        <h3 className="text-lg font-medium text-error mb-2">{t('errorLoadingPendingApprovals')}</h3>
        <p className="text-error">{t('pleaseTryRefreshingThePage')}</p>
      </div>
    );
  }

  return (
    
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center space-x-4">
          <Link href="/requests">
            <Button variant="ghost" size="sm">
              <ChevronLeft className="h-4 w-4 me-1" />
              {t('backToRequests')}
            </Button>
          </Link>
          <div>
            <h1 className="text-2xl font-bold text-foreground">{t('pendingApprovals')}</h1>
            <p className="mt-1 text-sm text-muted">
              {t('reviewAndApproveServiceRequestsAwaiting')}
            </p>
          </div>
        </div>
        {selected.length > 0 && (
          
          <Button onClick={handleBulkApprove} disabled={isBulkApproving}>
            <CheckCircle className="h-4 w-4 me-2" />
            {t('approveSelectedCount', { count: selected.length })}
          </Button>
        )}
      </div>

      {bulkMessage &&  <p role="alert" className="rounded-md bg-error-subtle p-3 text-sm text-error">{bulkMessage}</p>}
      {/* Search */}
      <div className="bg-surface rounded-lg shadow p-4">
        <div className="relative">
          <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted" />
          <input
            type="text"
            placeholder={t('searchPendingApprovals')}
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              changePage(1);
            }}
            className="w-full ps-10 pe-4 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
          />
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-surface rounded-lg shadow p-4">
          <div className="flex items-center">
            <div className="p-2 bg-warning-subtle rounded-lg">
              <Clock className="h-5 w-5 text-warning" />
            </div>
            <div className="ms-3">
              <p className="text-sm text-muted">{t('pending')}</p>
              <p className="text-xl font-semibold text-foreground">{allApprovals.length}</p>
            </div>
          </div>
        </div>
        <div className="bg-surface rounded-lg shadow p-4">
          <div className="flex items-center">
            <div className="p-2 bg-error-subtle rounded-lg">
              <AlertCircle className="h-5 w-5 text-error" />
            </div>
            <div className="ms-3">
              <p className="text-sm text-muted">{t('criticalHighPriority')}</p>
              <p className="text-xl font-semibold text-foreground">
                {allApprovals.filter((r: PendingRequestApproval) => r.priority === 'critical' || r.priority === 'high').length}
              </p>
            </div>
          </div>
        </div>
        <div className="bg-surface rounded-lg shadow p-4">
          <div className="flex items-center">
            <div className="p-2 bg-primary-subtle rounded-lg">
              <CheckCircle className="h-5 w-5 text-primary" />
            </div>
            <div className="ms-3">
              <p className="text-sm text-muted">{t('selected')}</p>
              <p className="text-xl font-semibold text-foreground">{selected.length}</p>
            </div>
          </div>
        </div>
      </div>

      {/* Approvals Table */}
      <div className="bg-surface rounded-lg shadow overflow-hidden">
        {isLoading ? (
          
          <div className="flex items-center justify-center h-64">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
            <span className="ms-2 text-muted">{t('loadingPendingApprovals')}</span>
          </div>
        ) : (
          
          <>
            <table className="min-w-full divide-y divide-border">
              <thead className="bg-surface-hover">
                <tr>
                  <th className="px-6 py-3 text-start">
                    <input
                      type="checkbox"
                      aria-label={t('selectAllApprovalsOnThisPage')}
                      disabled={isBulkApproving}
                      checked={selected.length === requests.length && requests.length > 0}
                      onChange={handleSelectAll}
                      className="h-4 w-4 rounded border-border-strong text-primary focus:ring-primary"
                    />
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('request')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('priority')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('requester')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('waiting')}
                  </th>
                  <th className="px-6 py-3 text-end text-xs font-medium text-muted uppercase tracking-wider">
                    {t('actions')}
                  </th>
                </tr>
              </thead>
              <tbody className="bg-surface divide-y divide-border">
                {requests.map((request: PendingRequestApproval) => {
                  const priority = request.priority || 'medium';
                  const priorityStyle = priorityColors[priority] || priorityColors.medium;
                  const isSelected = selectedIds.has(request.id);

                  return (
                    
                    <tr key={request.id} className={`hover:bg-surface-hover ${isSelected ? 'bg-primary-subtle' : ''}`}>
                      <td className="px-6 py-4">
                        <input
                          type="checkbox"
                          aria-label={t('selectRequestnumberStepStepnumber', { requestNumber: request.request_number, stepNumber: request.step_number })}
                          disabled={isBulkApproving}
                          checked={isSelected}
                          onChange={() => handleSelectOne(request.id)}
                          className="h-4 w-4 rounded border-border-strong text-primary focus:ring-primary"
                        />
                      </td>
                      <td className="px-6 py-4">
                        <div className="flex items-start">
                          <FileText className="h-5 w-5 me-3 mt-0.5 text-muted" />
                          <div>
                            <Link
                              href={`/requests/${request.request_id}`}
                              className="text-sm font-medium text-primary hover:text-primary"
                            >
                              {request.request_number}
                            </Link>
                            <p className="text-sm text-foreground mt-1">{request.catalog_item_name}</p>
                            <p className="text-xs text-muted">{t('approvalStepStepnumber', { stepNumber: request.step_number })}</p>
                            {request.notes && (
                              
                              <p className="text-xs text-muted mt-1 flex items-center">
                                <MessageSquare className="h-3 w-3 me-1" />
                                {request.notes.substring(0, 50)}...
                              </p>
                            )}
                          </div>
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
                          {getWaitingTime(request.created_at)}
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-end">
                        <div className="flex items-center justify-end space-x-2">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => router.push(`/requests/${request.request_id}`)}
                            title={t('viewDetails')}
                          >
                            <Eye className="h-4 w-4" />
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => { setActionError(''); setDelegationRequest(request); }}
                            title={t('delegateApproval2')}
                          >
                            <Forward className="h-4 w-4" />
                          </Button>
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() => handleOpenModal(request, 'approve')}
                            title={t('approve')}
                          >
                            <CheckCircle className="h-4 w-4" />
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={() => handleOpenModal(request, 'reject')}
                            title={t('reject')}
                          >
                            <XCircle className="h-4 w-4" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {requests.length === 0 && (
              
              <div className="text-center py-12">
                <CheckCircle className="h-12 w-12 text-success/60 mx-auto mb-4" />
                <h3 className="text-lg font-medium text-foreground mb-2">{search ? t('noMatchingApprovals') : t('allCaughtUp')}</h3>
                <p className="text-muted">{search ? t('tryADifferentSearch') : t('noPendingApprovalsAtThisTime')}</p>
              </div>
            )}

            {/* Pagination */}
            {requests.length > 0 && (
              
              <div className="px-6 py-4 border-t border-border flex items-center justify-between">
                <div className="text-sm text-muted">
                  {t('showingCountOfCount2PendingApprovals', { count: requests.length, count2: filtered.length })}
                </div>
                <div className="flex space-x-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={currentPage <= 1 || isBulkApproving}
                    onClick={() => changePage(currentPage - 1)}
                  >
                    {t('previous')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={currentPage >= totalPages || isBulkApproving}
                    onClick={() => changePage(currentPage + 1)}
                  >
                    {t('next')}
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Approval Modal */}
      {selectedRequest && actionType && <ApprovalModal key={selectedRequest.id + actionType} error={actionError}
        request={selectedRequest}
        action={actionType}
        onClose={handleCloseModal}
        onSubmit={handleSubmitApproval}
        isLoading={approveMutation.isPending || rejectMutation.isPending}
      />}

      {/* Delegation Modal */}
      {delegationRequest && <DelegationModal key={delegationRequest.id} error={actionError}
        request={delegationRequest}
        onClose={() => setDelegationRequest(null)}
        onSubmit={handleDelegateSubmit}
        isLoading={delegateMutation.isPending}
      />}
    </div>
  );
}
