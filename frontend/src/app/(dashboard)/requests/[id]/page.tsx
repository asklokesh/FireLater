'use client';

import { useLocale, useTranslations } from 'next-intl';

import { usePermission } from '@/stores/auth';
import { richTextForEdit } from '@/lib/rich-text';
import { RichText } from '@/components/ui/rich-text';


import { RecordAttachments } from '@/components/RecordAttachments';
import { ImportedHistory } from '@/components/ImportedHistory';
import { RecordBreadcrumb } from '@/components/layout/workspace-breadcrumbs';

import { useState, useEffect, useCallback } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  Clock,
  User,
  MessageSquare,
  CheckCircle,
  XCircle,
  AlertCircle,
  Send,
  Loader2,
  Play,
  Ban,
  History,
  ShoppingCart,
  Edit,
  Save,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { WatchButton } from '@/components/WatchButton';
import { Input } from '@/components/ui/input';
import { requestsApi, usersApi } from '@/lib/api';

interface RequestData {
  id: string;
  request_id: string;
  status: string;
  priority: string;
  form_data: Record<string, unknown>;
  notes: string | null;
  cost_center: string | null;
  due_date: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  catalog_item: {
    id: string;
    name: string;
    description: string;
  };
  requester: {
    id: string;
    name: string;
    email: string;
  };
  requested_for: {
    id: string;
    name: string;
    email: string;
  } | null;
  assigned_to: {
    id: string;
    name: string;
    email: string;
  } | null;
}

interface ApprovalData {
  can_decide: boolean;
  id: string;
  step_name: string;
  status: string;
  approver_id: string | null;
  approver_name: string | null;
  comments: string | null;
  approved_at: string | null;
  rejected_at: string | null;
  delegated_to_id: string | null;
  delegated_to_name: string | null;
  created_at: string;
}

interface CommentData {
  id: string;
  content: string;
  is_internal: boolean;
  user_name?: string | null;
  user_email?: string | null;
  user?: {name: string};
  created_at: string;
}

interface HistoryData {
  id: string;
  from_status: string | null;
  to_status: string;
  changed_by_name: string;
  notes: string | null;
  created_at: string;
}

interface UserData {
  id: string;
  name: string;
  email: string;
}

const statusConfig: Record<string, { bg: string; text: string; icon: typeof CheckCircle }> = {
  submitted: { bg: 'bg-primary-subtle', text: 'text-primary', icon: Clock },
  pending_approval: { bg: 'bg-warning-subtle', text: 'text-warning', icon: Clock },
  approved: { bg: 'bg-success-subtle', text: 'text-success', icon: CheckCircle },
  rejected: { bg: 'bg-error-subtle', text: 'text-error', icon: XCircle },
  in_progress: { bg: 'bg-primary-subtle', text: 'text-primary', icon: Play },
  completed: { bg: 'bg-success-subtle', text: 'text-success', icon: CheckCircle },
  cancelled: { bg: 'bg-background', text: 'text-foreground', icon: Ban },
};

const priorityConfig: Record<string, { bg: string; text: string }> = {
  low: { bg: 'bg-background', text: 'text-foreground' },
  medium: { bg: 'bg-primary-subtle', text: 'text-primary' },
  high: { bg: 'bg-orange-100', text: 'text-orange-800' },
  critical: { bg: 'bg-error-subtle', text: 'text-error' },
};

export default function RequestDetailPage() {
  const locale = useLocale();
  const t = useTranslations('requests.detail');
  const params = useParams();
  const _router = useRouter();
  const requestId = params.id as string;

  const [request, setRequest] = useState<RequestData | null>(null);
  const [approvals, setApprovals] = useState<ApprovalData[]>([]);
  const [comments, setComments] = useState<CommentData[]>([]);
  const [history, setHistory] = useState<HistoryData[]>([]);
  const [users, setUsers] = useState<UserData[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'details' | 'approvals' | 'comments' | 'history'>('details');

  // Action states
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [newComment, setNewComment] = useState('');
  const [isInternal, setIsInternal] = useState(false);
  const canWriteInternal = usePermission('requests:update');
  const [approvalComment, setApprovalComment] = useState('');
  const [cancelReason, setCancelReason] = useState('');
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [selectedAssignee, setSelectedAssignee] = useState('');

  // Inline editing states
  const [isEditing, setIsEditing] = useState(false);
  const [editForm, setEditForm] = useState({
    priority: 'medium' as 'low' | 'medium' | 'high' | 'critical',
    notes: '',
    costCenter: '',
  });

  const loadRequest = useCallback((signal?: AbortSignal) => {
    return requestsApi.get(requestId).then((data) => {
      if (signal?.aborted) return;
      setError(null);
      setRequest(data);
    }).catch((err) => {
      if (signal?.aborted) return;
      console.error('Failed to load request:', err);
      setError(t('failedToLoadRequestDetails'));
    }).finally(() => {
      if (signal?.aborted) return;
      setIsLoading(false);
    });
  }, [requestId, t]);

  const loadApprovals = useCallback((signal?: AbortSignal) => {
    return requestsApi.getApprovals(requestId).then((response) => {
      if (signal?.aborted) return;
      setApprovals(response.data || []);
    }).catch((err) => {
      if (signal?.aborted) return;
      console.error('Failed to load approvals:', err);
    });
  }, [requestId]);

  const loadComments = useCallback((signal?: AbortSignal) => {
    return requestsApi.getComments(requestId).then((response) => {
      if (signal?.aborted) return;
      setComments(response.data || []);
    }).catch((err) => {
      if (signal?.aborted) return;
      console.error('Failed to load comments:', err);
    });
  }, [requestId]);

  const loadHistory = useCallback((signal?: AbortSignal) => {
    return requestsApi.getHistory(requestId).then((response) => {
      if (signal?.aborted) return;
      setHistory(response.data || []);
    }).catch((err) => {
      if (signal?.aborted) return;
      console.error('Failed to load history:', err);
    });
  }, [requestId]);

  const loadUsers = useCallback((signal?: AbortSignal) => {
    return usersApi.list({ limit: 100 }).then((response) => {
      if (signal?.aborted) return;
      setUsers(response.data || []);
    }).catch((err) => {
      if (signal?.aborted) return;
      console.error('Failed to load users:', err);
    });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadRequest(controller.signal);
    loadApprovals(controller.signal);
    loadComments(controller.signal);
    loadHistory(controller.signal);
    loadUsers(controller.signal);
    return () => controller.abort();
  }, [loadRequest, loadApprovals, loadComments, loadHistory, loadUsers]);



  const handleSaveEdit = async () => {
    try {
      setIsSubmitting(true);
      setActionError(null);
      await requestsApi.update(requestId, {
        priority: editForm.priority,
        notes: editForm.notes === richTextForEdit(request?.notes) ? undefined : editForm.notes,
        costCenter: editForm.costCenter || undefined,
      });
      setIsEditing(false);
      loadRequest();
      loadHistory();
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToUpdateRequest');
      setActionError(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const editRequest = (editing: boolean) => {
    if (request) {
      setEditForm({
        priority: (request.priority as 'low' | 'medium' | 'high' | 'critical') || 'medium',
        notes: richTextForEdit(request.notes),
        costCenter: request.cost_center || '',
      });
    }
    setIsEditing(editing);
    setActionError(null);
  };

  const handleApprove = async (approvalId: string) => {
    try {
      setIsSubmitting(true);
      setActionError(null);
      await requestsApi.approve(requestId, approvalId, approvalComment);
      setApprovalComment('');
      loadRequest();
      loadApprovals();
      loadHistory();
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToApproveRequest');
      setActionError(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleReject = async (approvalId: string) => {
    try {
      setIsSubmitting(true);
      setActionError(null);
      await requestsApi.reject(requestId, approvalId, approvalComment);
      setApprovalComment('');
      loadRequest();
      loadApprovals();
      loadHistory();
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToRejectRequest');
      setActionError(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWriteInternal || !newComment.trim()) return;

    try {
      setIsSubmitting(true);
      setActionError(null);
      await requestsApi.addComment(requestId, newComment, canWriteInternal && isInternal);
      setNewComment('');
      loadComments();
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToAddComment');
      setActionError(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleAssign = async () => {
    if (!selectedAssignee) return;

    try {
      setIsSubmitting(true);
      setActionError(null);
      await requestsApi.assign(requestId, selectedAssignee);
      setSelectedAssignee('');
      loadRequest();
      loadHistory();
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToAssignRequest');
      setActionError(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleStart = async () => {
    try {
      setIsSubmitting(true);
      setActionError(null);
      await requestsApi.start(requestId);
      loadRequest();
      loadHistory();
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToStartRequest');
      setActionError(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleComplete = async () => {
    try {
      setIsSubmitting(true);
      setActionError(null);
      await requestsApi.complete(requestId);
      loadRequest();
      loadHistory();
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToCompleteRequest');
      setActionError(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCancel = async () => {
    if (!cancelReason.trim()) return;

    try {
      setIsSubmitting(true);
      setActionError(null);
      await requestsApi.cancel(requestId, cancelReason);
      setShowCancelModal(false);
      setCancelReason('');
      loadRequest();
      loadHistory();
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToCancelRequest');
      setActionError(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const formatDate = (dateString: string) => {
    const date = new Date(dateString);
    return date.toLocaleDateString(locale, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  if (isLoading) {
    return (
      
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (error || !request) {
    return (
      
      <div className="bg-error-subtle border border-red-200 rounded-lg p-6 text-center">
        <AlertCircle className="h-12 w-12 text-error mx-auto mb-4" />
        <h3 className="text-lg font-medium text-error mb-2">{error || t('requestNotFound')}</h3>
        <Link href="/catalog">
          <Button variant="outline">{t('backToCatalog')}</Button>
        </Link>
      </div>
    );
  }

  const statusCfg = statusConfig[request.status] || statusConfig.submitted;
  const priorityCfg = priorityConfig[request.priority] || priorityConfig.medium;
  const StatusIcon = statusCfg.icon;

  const canStart = request.status === 'approved' && request.assigned_to;
  const canComplete = request.status === 'in_progress';
  const canCancel = !['completed', 'cancelled'].includes(request.status);
  const canEdit = !['completed', 'cancelled', 'rejected'].includes(request.status);

  return (
    
    <div className="space-y-6">
      {/* Action Error Alert */}
      {actionError && (
        
        <div className="flex items-center gap-2 p-4 text-sm text-error bg-error-subtle rounded-md">
          <AlertCircle className="h-4 w-4" />
          {actionError}
          <button
            onClick={() => setActionError(null)}
            className="ms-auto text-error hover:text-error"
          >
            {t('dismiss')}
          </button>
        </div>
      )}

      {/* Header */}
      <div className="flex items-start justify-between">
        <div className="flex items-start space-x-4">
          <Link href="/catalog" className="mt-1">
            <Button variant="ghost" size="sm">
              <ArrowLeft className="h-4 w-4" />
            </Button>
          </Link>
          <div>
            <div className="flex items-center space-x-3">
              <h1 className="text-2xl font-bold text-foreground"><RecordBreadcrumb name={request.request_id} />{request.request_id}</h1>
              <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${statusCfg.bg} ${statusCfg.text}`}>
                <StatusIcon className="h-3 w-3 me-1" />
                {request.status.replace('_', ' ')}
              </span>
              {isEditing ? (
                
                <select
                  value={editForm.priority}
                  onChange={(e) => setEditForm({ ...editForm, priority: e.target.value as 'low' | 'medium' | 'high' | 'critical' })}
                  className="px-2 py-1 border border-border-strong rounded-md text-xs focus:outline-none focus:ring-2 focus:ring-primary"
                >
                  <option value="low">{t('low')}</option>
                  <option value="medium">{t('medium')}</option>
                  <option value="high">{t('high')}</option>
                  <option value="critical">{t('critical')}</option>
                </select>
              ) : (
                
                <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${priorityCfg.bg} ${priorityCfg.text}`}>
                  {request.priority}
                </span>
              )}
            </div>
            <p className="mt-1 text-lg text-secondary">{request.catalog_item.name || String(request.form_data?.title || t('serviceRequest'))}</p>
          </div>
        </div>
        <div className="flex items-center space-x-2">
          <WatchButton resource="requests" id={requestId} />
          {isEditing ? (
            
            <>
              <Button variant="outline" onClick={() => editRequest(false)} disabled={isSubmitting}>
                <X className="h-4 w-4 me-2" />
                {t('cancel')}
              </Button>
              <Button onClick={handleSaveEdit} disabled={isSubmitting}>
                {isSubmitting ? (
                  <Loader2 className="h-4 w-4 me-2 animate-spin" />
                ) : (
                  <Save className="h-4 w-4 me-2" />
                )}
                {t('save')}
              </Button>
            </>
          ) : (
            
            <>
              {canEdit && (
                
                <Button variant="outline" onClick={() => editRequest(true)}>
                  <Edit className="h-4 w-4 me-2" />
                  {t('edit')}
                </Button>
              )}
              {canStart && (
                
                <Button onClick={handleStart} disabled={isSubmitting}>
                  <Play className="h-4 w-4 me-2" />
                  {t('startWork')}
                </Button>
              )}
              {canComplete && (
                
                <Button onClick={handleComplete} disabled={isSubmitting}>
                  <CheckCircle className="h-4 w-4 me-2" />
                  {t('complete')}
                </Button>
              )}
              {canCancel && (
                
                <Button variant="outline" onClick={() => setShowCancelModal(true)}>
                  <Ban className="h-4 w-4 me-2" />
                  {t('cancel')}
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Main Content */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column - Main Info */}
        <div className="lg:col-span-2 space-y-6">
          {/* Tabs */}
          <div className="bg-surface rounded-lg shadow">
            <div className="border-b border-border">
              <nav className="flex -mb-px">
                {[
                  { id: 'details', label: t('details'), icon: ShoppingCart },
                  { id: 'approvals', label: t('approvals'), icon: CheckCircle },
                  { id: 'comments', label: t('comments'), icon: MessageSquare },
                  { id: 'history', label: t('history'), icon: History },
                ].map((tab) => (
                  
                  <button
                    key={tab.id}
                    onClick={() => setActiveTab(tab.id as typeof activeTab)}
                    className={`flex items-center px-6 py-4 text-sm font-medium border-b-2 ${
                      activeTab === tab.id
                        ? 'border-blue-500 text-primary'
                        : 'border-transparent text-muted hover:text-secondary hover:border-border-strong'
                    }`}
                  >
                    <tab.icon className="h-4 w-4 me-2" />
                    {tab.label}
                    {tab.id === 'approvals' && approvals.filter((a) => a.status === 'pending').length > 0 && (
                      
                      <span className="ms-2 px-2 py-0.5 text-xs bg-warning-subtle text-warning rounded-full">
                        {approvals.filter((a) => a.status === 'pending').length}
                      </span>
                    )}
                    {tab.id === 'comments' && comments.length > 0 && (
                      
                      <span className="ms-2 px-2 py-0.5 text-xs bg-surface-hover text-secondary rounded-full">
                        {comments.length}
                      </span>
                    )}
                  </button>
                ))}
              </nav>
            </div>

            <div className="p-6">
              {/* Details Tab */}
              {activeTab === 'details' && (
                
                <div className="space-y-6">
                  <div>
                    <h3 className="text-sm font-medium text-muted mb-2">{t('description')}</h3>
                    <RichText className="text-foreground" value={request.catalog_item.description} />
                  </div>

                  <div>
                    <h3 className="text-sm font-medium text-muted mb-2">{t('additionalNotes')}</h3>
                    {isEditing ? (
                      <textarea
                        value={editForm.notes}
                        onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })}
                        className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                        rows={3}
                        placeholder={t('addAdditionalNotes')}
                      />
                    ) : (
                      <RichText className="text-foreground" value={request.notes || t('noAdditionalNotes')} />
                    )}
                  </div>

                  <div>
                    <h3 className="text-sm font-medium text-muted mb-2">{t('formData')}</h3>
                    <div className="bg-surface-hover rounded-lg p-4">
                      {Object.entries(request.form_data).length > 0 ? (
                        
                        <dl className="space-y-2">
                          {Object.entries(request.form_data).map(([key, value]) => (
                            
                            <div key={key} className="flex justify-between">
                              <dt className="text-sm text-muted capitalize">{key.replace(/_/g, ' ')}</dt>
                              <dd className="text-sm font-medium text-foreground">
                                {typeof value === 'object' ? JSON.stringify(value) : String(value)}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      ) : (
                        
                        <p className="text-sm text-muted">{t('noFormDataSubmitted')}</p>
                      )}
                    </div>
                  </div>

                  <RecordAttachments entityType="request" id={request.id} />
                  {request.cancel_reason && (
                    
                    <div className="bg-error-subtle border border-red-200 rounded-lg p-4">
                      <h3 className="text-sm font-medium text-error mb-1">{t('cancellationReason')}</h3>
                      <RichText className="text-sm text-error" value={request.cancel_reason} />
                    </div>
                  )}
                </div>
              )}

              {/* Approvals Tab */}
              {activeTab === 'approvals' && (
                
                <div className="space-y-4">
                  {approvals.length === 0 ? (
                    
                    <p className="text-muted text-center py-8">{t('noApprovalsRequiredForThisRequest')}</p>
                  ) : (
                    approvals.map((approval) => (
                      
                      <div key={approval.id} className="border border-border rounded-lg p-4">
                        <div className="flex items-center justify-between mb-3">
                          <div>
                            <h4 className="font-medium text-foreground">{approval.step_name}</h4>
                            <p className="text-sm text-muted">
                              {approval.approver_name || t('pendingAssignment')}
                            </p>
                          </div>
                          <span className={`px-2.5 py-0.5 rounded-full text-xs font-medium ${
                            approval.status === 'approved' ? 'bg-success-subtle text-success' :
                            approval.status === 'rejected' ? 'bg-error-subtle text-error' :
                            'bg-warning-subtle text-warning'
                          }`}>
                            {approval.status}
                          </span>
                        </div>

                        {approval.comments && (
                          <RichText className="text-sm text-secondary mb-3" value={approval.comments} />
                        )}

                        {approval.status === 'pending' && approval.can_decide && (
                          
                          <div className="space-y-3">
                            <textarea
                              value={approvalComment}
                              onChange={(e) => setApprovalComment(e.target.value)}
                              placeholder={t('addCommentsOptional')}
                              rows={2}
                              className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                            />
                            <div className="flex space-x-2">
                              <Button
                                onClick={() => handleApprove(approval.id)}
                                disabled={isSubmitting}
                                size="sm"
                              >
                                <CheckCircle className="h-4 w-4 me-1" />
                                {t('approve')}
                              </Button>
                              <Button
                                onClick={() => handleReject(approval.id)}
                                disabled={isSubmitting}
                                variant="outline"
                                size="sm"
                                className="text-error border-red-300 hover:bg-error-subtle"
                              >
                                <XCircle className="h-4 w-4 me-1" />
                                {t('reject')}
                              </Button>
                            </div>
                          </div>
                        )}

                        {(approval.approved_at || approval.rejected_at) && (
                          
                          <p className="text-xs text-muted mt-2">
                            {approval.status === 'approved' ? t('approved') : t('rejected')}{' '}{t('onDate', { date: formatDate(approval.approved_at || approval.rejected_at || '') })}
                          </p>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}

              {/* Comments Tab */}
              {activeTab === 'comments' && (
                
                <div className="space-y-4">
                  {/* Comment Form */}
                  {canWriteInternal && (<form onSubmit={handleAddComment} className="space-y-3">
                    <textarea
                      value={newComment}
                      onChange={(e) => setNewComment(e.target.value)}
                      placeholder={t('addAComment')}
                      rows={3}
                      className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                    />
                    <div className="flex items-center justify-between">
                      {canWriteInternal &&  <label className="flex items-center text-sm text-secondary">
                        <input
                          type="checkbox"
                          checked={isInternal}
                          onChange={(e) => setIsInternal(e.target.checked)}
                          className="me-2 rounded"
                        />
                        {t('internalNoteNotVisibleToRequester')}
                      </label>}
                      <Button type="submit" disabled={isSubmitting || !newComment.trim()} size="sm">
                        <Send className="h-4 w-4 me-1" />
                        {t('send')}
                      </Button>
                    </div>
                  </form>)}

                  {/* Comments List */}
                  <div className="space-y-4">
                    {comments.length === 0 ? (
                      
                      <p className="text-muted text-center py-8">{t('noCommentsYet')}</p>
                    ) : (
                      comments.map((comment) => (
                        
                        <div
                          key={comment.id}
                          className={`p-4 rounded-lg ${
                            comment.is_internal ? 'bg-warning-subtle border border-yellow-200' : 'bg-surface-hover'
                          }`}
                        >
                          <div className="flex items-center justify-between mb-2">
                            <div className="flex items-center">
                              <div className="h-8 w-8 rounded-full bg-surface-hover flex items-center justify-center text-sm font-medium text-secondary">
                                {(comment.user_name || comment.user?.name || t('workspaceMember')).charAt(0)}
                              </div>
                              <div className="ms-3">
                                <p className="text-sm font-medium text-foreground">{comment.user_name || comment.user?.name || t('workspaceMember')}</p>
                                <p className="text-xs text-muted">{formatDate(comment.created_at)}</p>
                              </div>
                            </div>
                            {comment.is_internal && (
                              
                              <span className="text-xs bg-warning-subtle text-warning px-2 py-0.5 rounded">
                                {t('internal')}
                              </span>
                            )}
                          </div>
                          <RichText className="text-sm text-secondary" value={comment.content} />
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}

              {/* History Tab */}
              {activeTab === 'history' && (
                
                <div className="space-y-4">
                  <ImportedHistory recordType="requests" id={request.id} />
                  {history.length === 0 ? (
                    
                    <p className="text-muted text-center py-8">{t('noNativeStatusChangesRecorded')}</p>
                  ) : (
                    
                    <div className="flow-root">
                      <ul className="-mb-8">
                        {history.map((item, idx) => (
                          
                          <li key={item.id}>
                            <div className="relative pb-8">
                              {idx !== history.length - 1 && (
                                <span className="absolute top-4 start-4 -ms-px h-full w-0.5 bg-surface-hover" />
                              )}
                              <div className="relative flex space-x-3">
                                <div>
                                  <span className="h-8 w-8 rounded-full bg-primary-subtle flex items-center justify-center">
                                    <History className="h-4 w-4 text-primary" />
                                  </span>
                                </div>
                                <div className="flex-1 min-w-0">
                                  <div className="text-sm text-muted">
                                    <span className="font-medium text-foreground">{item.changed_by_name}</span>
                                    {t('changedStatus')}
                                    {item.from_status && (
                                      
                                      <>
                                        {t('from')}{' '}
                                        <span className="font-medium">{item.from_status.replace('_', ' ')}</span>
                                        {' '}
                                      </>
                                    )}
                                    {t('to')}{' '}
                                    <span className="font-medium">{item.to_status.replace('_', ' ')}</span>
                                  </div>
                                  {item.notes && (
                                    <RichText className="mt-1 text-sm text-secondary" value={item.notes} />
                                  )}
                                  <p className="mt-1 text-xs text-muted">{formatDate(item.created_at)}</p>
                                </div>
                              </div>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right Column - Sidebar */}
        <div className="space-y-6">
          {/* Request Info */}
          <div className="bg-surface rounded-lg shadow p-6">
            <h3 className="text-lg font-medium text-foreground mb-4">{t('requestInformation')}</h3>
            <dl className="space-y-4">
              <div>
                <dt className="text-sm text-muted">{t('requester')}</dt>
                <dd className="mt-1 flex items-center">
                  <User className="h-4 w-4 text-muted me-2" />
                  <span className="text-sm font-medium text-foreground">{request.requester.name}</span>
                </dd>
              </div>

              {request.requested_for && request.requested_for.id !== request.requester.id && (
                
                <div>
                  <dt className="text-sm text-muted">{t('requestedFor')}</dt>
                  <dd className="mt-1 flex items-center">
                    <User className="h-4 w-4 text-muted me-2" />
                    <span className="text-sm font-medium text-foreground">{request.requested_for.name}</span>
                  </dd>
                </div>
              )}

              <div>
                <dt className="text-sm text-muted">{t('created')}</dt>
                <dd className="mt-1 flex items-center">
                  <Clock className="h-4 w-4 text-muted me-2" />
                  <span className="text-sm text-foreground">{formatDate(request.created_at)}</span>
                </dd>
              </div>

              {request.due_date && (
                
                <div>
                  <dt className="text-sm text-muted">{t('dueDate')}</dt>
                  <dd className="mt-1 flex items-center">
                    <Clock className="h-4 w-4 text-muted me-2" />
                    <span className="text-sm text-foreground">{formatDate(request.due_date)}</span>
                  </dd>
                </div>
              )}

              <div>
                <dt className="text-sm text-muted">{t('costCenter')}</dt>
                {isEditing ? (
                  
                  <dd className="mt-1">
                    <Input
                      value={editForm.costCenter}
                      onChange={(e) => setEditForm({ ...editForm, costCenter: e.target.value })}
                      placeholder={t('enterCostCenter')}
                      className="text-sm"
                    />
                  </dd>
                ) : (
                  
                  <dd className="mt-1 text-sm text-foreground">{request.cost_center || '-'}</dd>
                )}
              </div>

              {request.completed_at && (
                
                <div>
                  <dt className="text-sm text-muted">{t('completed')}</dt>
                  <dd className="mt-1 flex items-center">
                    <CheckCircle className="h-4 w-4 text-success me-2" />
                    <span className="text-sm text-foreground">{formatDate(request.completed_at)}</span>
                  </dd>
                </div>
              )}
            </dl>
          </div>

          {/* Assignment */}
          <div className="bg-surface rounded-lg shadow p-6">
            <h3 className="text-lg font-medium text-foreground mb-4">{t('assignment')}</h3>
            {request.assigned_to ? (
              
              <div className="flex items-center">
                <div className="h-10 w-10 rounded-full bg-surface-hover flex items-center justify-center text-sm font-medium text-secondary">
                  {request.assigned_to.name.charAt(0)}
                </div>
                <div className="ms-3">
                  <p className="text-sm font-medium text-foreground">{request.assigned_to.name}</p>
                  <p className="text-xs text-muted">{request.assigned_to.email}</p>
                </div>
              </div>
            ) : (
              
              <div className="space-y-3">
                <p className="text-sm text-muted">{t('notAssigned')}</p>
                <div className="flex space-x-2">
                  <select
                    value={selectedAssignee}
                    onChange={(e) => setSelectedAssignee(e.target.value)}
                    className="flex-1 px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  >
                    <option value="">{t('selectUser')}</option>
                    {users.map((user) => (
                      
                      <option key={user.id} value={user.id}>
                        {user.name}
                      </option>
                    ))}
                  </select>
                  <Button onClick={handleAssign} disabled={!selectedAssignee || isSubmitting} size="sm">
                    {t('assign')}
                  </Button>
                </div>
              </div>
            )}
          </div>

          {/* Timeline Summary */}
          <div className="bg-surface rounded-lg shadow p-6">
            <h3 className="text-lg font-medium text-foreground mb-4">{t('progress')}</h3>
            <div className="space-y-3">
              {['submitted', 'pending_approval', 'approved', 'in_progress', 'completed'].map((status, _idx) => {
                const isActive = request.status === status;
                const isPast = [
                  'submitted',
                  ...(request.status !== 'submitted' ? ['pending_approval'] : []),
                  ...(request.status === 'approved' || request.status === 'in_progress' || request.status === 'completed' ? ['approved'] : []),
                  ...(request.status === 'in_progress' || request.status === 'completed' ? ['in_progress'] : []),
                  ...(request.status === 'completed' ? ['completed'] : []),
                ].includes(status);

                return (
                  
                  <div key={status} className="flex items-center">
                    <div className={`h-3 w-3 rounded-full ${
                      isActive ? 'bg-primary' : isPast ? 'bg-success' : 'bg-border-strong'
                    }`} />
                    <span className={`ms-3 text-sm ${
                      isActive ? 'text-primary font-medium' : isPast ? 'text-foreground' : 'text-muted'
                    }`}>
                      {status.replace('_', ' ').charAt(0).toUpperCase() + status.replace('_', ' ').slice(1)}
                    </span>
                  </div>
                );
              })}
              {request.status === 'cancelled' && (
                
                <div className="flex items-center">
                  <div className="h-3 w-3 rounded-full bg-error" />
                  <span className="ms-3 text-sm text-error font-medium">{t('cancelled')}</span>
                </div>
              )}
              {request.status === 'rejected' && (
                
                <div className="flex items-center">
                  <div className="h-3 w-3 rounded-full bg-error" />
                  <span className="ms-3 text-sm text-error font-medium">{t('rejected')}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Cancel Modal */}
      {showCancelModal && (
        
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-surface rounded-lg shadow-xl max-w-md w-full mx-4 p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">{t('cancelRequest')}</h2>
            <p className="text-sm text-secondary mb-4">
              {t('pleaseProvideAReasonForCancelling')}
            </p>
            <textarea
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder={t('reasonForCancellation')}
              rows={3}
              className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary mb-4"
            />
            <div className="flex justify-end space-x-3">
              <Button variant="outline" onClick={() => setShowCancelModal(false)}>
                {t('keepRequest')}
              </Button>
              <Button
                onClick={handleCancel}
                disabled={!cancelReason.trim() || isSubmitting}
                className="bg-error hover:bg-error"
              >
                {t('cancelRequest')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
