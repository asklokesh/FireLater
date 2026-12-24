'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { isAxiosError } from 'axios';
import { mergeDraftFields } from '@/lib/edit-draft';
import { localDateTimeInput } from '@/lib/local-date-time';
import { useAuthStore, usePermission } from '@/stores/auth';
import { RichText } from '@/components/ui/rich-text';
import { richTextForEdit } from '@/lib/rich-text';

import { RecordAttachments } from '@/components/RecordAttachments';
import { ImportedHistory } from '@/components/ImportedHistory';
import { RecordBreadcrumb } from '@/components/layout/workspace-breadcrumbs';

import { useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  Edit,
  X,
  Save,
  Clock,
  Calendar,
  CheckCircle,
  XCircle,
  MessageSquare,
  Send,
  Play,
  RotateCcw,
  Loader2,
  AlertCircle,
  FileText,
  Users,
  AlertTriangle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useChange, useChangeComments, useAddChangeComment, useUpdateChange, useApplications, useUsers, useGroups, type Change, ChangeComment } from '@/hooks/useApi';
import { changesApi } from '@/lib/api';

const statusColors: Record<string, { bg: string; text: string }> = {
  draft: { bg: 'bg-surface-hover', text: 'text-foreground' },
  submitted: { bg: 'bg-primary-subtle', text: 'text-primary' },
  review: { bg: 'bg-primary-subtle', text: 'text-primary' },
  approved: { bg: 'bg-success-subtle', text: 'text-success' },
  rejected: { bg: 'bg-error-subtle', text: 'text-error' },
  scheduled: { bg: 'bg-primary-subtle', text: 'text-primary' },
  implementing: { bg: 'bg-warning-subtle', text: 'text-warning' },
  completed: { bg: 'bg-success-subtle', text: 'text-success' },
  failed: { bg: 'bg-error-subtle', text: 'text-error' },
  rolled_back: { bg: 'bg-warning-subtle', text: 'text-warning' },
  cancelled: { bg: 'bg-surface-hover', text: 'text-foreground' },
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

const typeColors: Record<string, { bg: string; text: string }> = {
  standard: { bg: 'bg-primary-subtle', text: 'text-primary' },
  normal: { bg: 'bg-surface-hover', text: 'text-foreground' },
  emergency: { bg: 'bg-error-subtle', text: 'text-error' },
};

const riskColors: Record<string, { bg: string; text: string }> = {
  low: { bg: 'bg-success-subtle', text: 'text-success' },
  medium: { bg: 'bg-warning-subtle', text: 'text-warning' },
  high: { bg: 'bg-warning-subtle', text: 'text-warning' },
  critical: { bg: 'bg-error-subtle', text: 'text-error' },
};

function changeFields(change?: Change) {
  return {
    title: change?.title || '',
    description: richTextForEdit(change?.description),
    justification: richTextForEdit(change?.justification),
    type: change?.type || 'normal',
    riskLevel: change?.risk_level || 'medium',
    impact: change?.impact ?? '' as const,
    applicationId: change?.application_id || '',
    implementerId: change?.implementer_id || '',
    assignedGroup: change?.assigned_group || '',
    plannedStart: localDateTimeInput(change?.planned_start),
    plannedEnd: localDateTimeInput(change?.planned_end),
    implementationPlan: richTextForEdit(change?.implementation_plan),
    rollbackPlan: richTextForEdit(change?.rollback_plan),
    testPlan: richTextForEdit(change?.test_plan),
  };
}

const makeFieldLabels = (t: Translator) => ({
  title: t('title'), description: t('description'), justification: t('justification'), type: t('type'), riskLevel: t('riskLevel'),
  impact: t('impact'), applicationId: t('application'), implementerId: t('implementer'), assignedGroup: t('assignmentGroup'),
  plannedStart: t('plannedStart'), plannedEnd: t('plannedEnd'), implementationPlan: t('implementationPlan'),
  rollbackPlan: t('rollbackPlan'), testPlan: t('testPlan'),
});

export default function ChangeDetailPage() {
  const locale = useLocale();
  const t = useTranslations('changes.detail');
  const statusLabels = useMemo(() => makeStatusLabels(t), [t]);
  const fieldLabels = useMemo(() => makeFieldLabels(t), [t]);
  const params = useParams();
  const router = useRouter();
  const [newComment, setNewComment] = useState('');
  const [internalNote, setInternalNote] = useState(false);
  const canUpdate = usePermission('changes:update');
  const canApprove = usePermission('changes:approve');
  const userId = useAuthStore(state => state.user?.id);
  const canImplement = usePermission('changes:implement');
  const canCancel = usePermission('changes:delete');
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const changeId = params.id as string;
  const { data: change, isLoading, error: fetchError, refetch } = useChange(changeId);
  const { data: commentsData, isLoading: commentsLoading } = useChangeComments(changeId);
  const addComment = useAddChangeComment();
  const updateChange = useUpdateChange();
  const { data: applicationsData } = useApplications();
  const { data: usersData } = useUsers();
  const { data: groupsData } = useGroups();

  const applications = applicationsData?.data ?? [];
  const users = usersData?.data ?? [];
  const groups = groupsData?.data ?? [];
  const comments = commentsData?.data ?? [];

  const [editForm, setEditForm] = useState(changeFields);
  const [original, setOriginal] = useState(changeFields);
  const [revision, setRevision] = useState<string>();
  const [conflicts, setConflicts] = useState<(keyof typeof editForm)[]>([]);
  const [saving, setSaving] = useState(false);

  const handleSaveEdit = async () => {
    if (saving || conflicts.length) return;
    setError(null);
    setSaving(true);
    let baseline = original, draft = editForm, expectedRevision = revision;
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const dirty = (Object.keys(draft) as (keyof typeof draft)[]).filter(key => draft[key] !== baseline[key]);
        if (!dirty.length) { setIsEditing(false); return; }
        if (draft.plannedStart && draft.plannedEnd && new Date(draft.plannedEnd) <= new Date(draft.plannedStart)) {
          setError(t('thePlannedEndMustFollowThe')); return;
        }
        const patch = Object.fromEntries(dirty.map(key => {
          const value = draft[key];
          if (key === 'plannedStart' || key === 'plannedEnd') return [key, value ? new Date(value).toISOString() : null];
          if (['applicationId', 'assignedGroup', 'implementerId', 'impact'].includes(key)) return [key, value || null];
          return [key, value];
        }));
        try {
          await updateChange.mutateAsync({ id: changeId, data: { ...patch, expectedRevision } });
          setIsEditing(false);
          return;
        } catch (err) {
          if (!isAxiosError(err) || err.response?.status !== 409) throw err;
          const { data: latest } = await refetch({ throwOnError: true });
          if (!latest || !['draft','submitted','review'].includes(latest.status)) {
            setError(t('thisChangeHasLeftTheEditing')); return;
          }
          const latestFields = changeFields(latest);
          const merged = mergeDraftFields(baseline, draft, latestFields);
          baseline = latestFields;
          draft = merged.values;
          expectedRevision = latest.revision;
          setOriginal(baseline); setEditForm(draft); setRevision(expectedRevision); setConflicts(merged.conflicts);
          if (merged.conflicts.length) return;
        }
      }
      setError(t('thisChangeWasUpdatedAgainSave'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('failedToUpdateChange'));
    } finally {
      setSaving(false);
    }
  };

  const editRequest = (editing: boolean) => {
    const fields = changeFields(change);
    setOriginal(fields); setEditForm(fields); setRevision(change?.revision); setConflicts([]);
    setIsEditing(editing); setError(null);
  };

  function resolveField(key: keyof typeof editForm, latest: boolean) {
    if (latest) setEditForm(current => ({ ...current, [key]: original[key] }));
    setConflicts(current => current.filter(field => field !== key));
  }

  const formatDate = (dateString: string | null | undefined) => {
    if (!dateString) return '-';
    const date = new Date(dateString);
    return date.toLocaleDateString(locale, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const formatRelativeTime = (dateString: string) => {
    const date = new Date(dateString);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);

    if (diffMins < 60) return t('diffminsMAgo', { diffMins });
    if (diffHours < 24) return t('diffhoursHAgo', { diffHours });
    return t('diffdaysDAgo', { diffDays });
  };

  const handleSubmitComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newComment.trim()) return;
    setError(null);

    try {
      await addComment.mutateAsync({ id: changeId, content: newComment.trim(), ...(canUpdate && internalNote ? { isInternal: true } : {}) });
      setNewComment('');
      setInternalNote(false);
    } catch (err) {
      console.error('Failed to add comment:', err);
      setError(err instanceof Error ? err.message : t('failedToAddCommentPleaseTry'));
    }
  };

  const handleAction = async (action: string) => {
    setActionLoading(action);
    setError(null);
    try {
      switch (action) {
        case 'submit':
          await changesApi.submit(changeId);
          break;
        case 'approve':
          await changesApi.approve(changeId);
          break;
        case 'reject': {
          const reason = window.prompt(t('pleaseProvideAReasonForRejection'));
          if (!reason) {
            setActionLoading(null);
            return;
          }
          await changesApi.reject(changeId, reason);
          break;
        }
        case 'schedule':
          await changesApi.schedule(changeId);
          break;
        case 'start':
          await changesApi.start(changeId);
          break;
        case 'complete':
          await changesApi.complete(changeId);
          break;
        case 'fail': {
          const failNotes = window.prompt(t('pleaseDescribeWhatWentWrong'));
          if (!failNotes) {
            setActionLoading(null);
            return;
          }
          await changesApi.fail(changeId, failNotes);
          break;
        }
        case 'rollback': {
          const rollbackNotes = window.prompt(t('pleaseDescribeTheRollback'));
          if (!rollbackNotes) {
            setActionLoading(null);
            return;
          }
          await changesApi.rollback(changeId, rollbackNotes);
          break;
        }
        case 'cancel': {
          const cancelReason = window.prompt(t('pleaseProvideAReasonForCancellation'));
          if (cancelReason === null) return;
          await changesApi.cancel(changeId, cancelReason || undefined);
          break;
        }
      }
      refetch();
    } catch (err) {
      console.error(`Failed to ${action} change:`, err);
      setError(err instanceof Error ? err.message : t('failedToActionChangePleaseTry', { action }));
    } finally {
      setActionLoading(null);
    }
  };

  if (isLoading) {
    return (
      
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (fetchError || !change) {
    return (
      
      <div className="flex flex-col items-center justify-center h-64">
        <AlertCircle className="h-12 w-12 text-error mb-4" />
        <h2 className="text-xl font-semibold text-foreground mb-2">{t('changeNotFound')}</h2>
        <p className="text-muted mb-4">{t('theChangeRequestYoureLookingFor')}</p>
        <Button onClick={() => router.push('/changes')}>{t('backToChanges')}</Button>
      </div>
    );
  }

  const changeType = change.type || 'normal';
  const riskLevel = change.risk_level || 'medium';
  const status = change.status || 'draft';
  const typeStyle = typeColors[changeType] || typeColors.normal;
  const awaitingCabVote = status === 'approved' && change.cab_required && (change.approval_count ?? 0) < 2;
  const alreadyApproved = Boolean(userId && change.approvals?.some(vote => vote.status === 'approved' && vote.approver?.id === userId));
  const riskStyle = riskColors[riskLevel] || riskColors.medium;
  const statusStyle = statusColors[status] || statusColors.draft;

  return (
    
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center space-x-4">
          <button
            onClick={() => router.back()}
            className="p-2 hover:bg-surface-hover rounded-md"
          >
            <ArrowLeft className="h-5 w-5 text-muted" />
          </button>
          <div>
            <div className="flex items-center space-x-3">
              <h1 className="text-2xl font-bold text-foreground"><RecordBreadcrumb name={change.change_number} />{change.change_number}</h1>
              <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${typeStyle.bg} ${typeStyle.text}`}>
                {changeType.charAt(0).toUpperCase() + changeType.slice(1)}
              </span>
              <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${riskStyle.bg} ${riskStyle.text}`}>
                {t('valueRisk', { value: riskLevel.charAt(0).toUpperCase() + riskLevel.slice(1) })}
              </span>
              <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${statusStyle.bg} ${statusStyle.text}`}>
                {statusLabels[status] || status}
              </span>
            </div>
            {isEditing ? (
              <Input
                value={editForm.title}
                onChange={(e) => setEditForm({ ...editForm, title: e.target.value })}
                className="mt-1 text-lg"
                placeholder={t('changeTitle')}
              />
            ) : (
              
              <p className="mt-1 text-lg text-secondary">{change.title}</p>
            )}
          </div>
        </div>
        <div className="flex items-center space-x-2">
          {isEditing ? (
            
            <>
              <Button variant="outline" onClick={() => editRequest(false)} disabled={updateChange.isPending}>
                <X className="h-4 w-4 me-2" />
                {t('cancel')}
              </Button>
              <Button onClick={handleSaveEdit} disabled={saving || conflicts.length > 0 || updateChange.isPending}>
                {updateChange.isPending ? (
                  <Loader2 className="h-4 w-4 me-2 animate-spin" />
                ) : (
                  <Save className="h-4 w-4 me-2" />
                )}
                {t('save')}
              </Button>
            </>
          ) : canUpdate && ['draft', 'submitted', 'review'].includes(status) && (
            
            <Button variant="outline" onClick={() => editRequest(true)}>
              <Edit className="h-4 w-4 me-2" />
              {t('edit')}
            </Button>
          )}
        </div>
      </div>

      {isEditing && conflicts.length > 0 && (
        
        <section aria-label={t('conflictingChanges')} className="rounded-xl border border-border bg-surface p-4">
          <h2 className="font-semibold">{t('chooseWhichChangesToSave')}</h2>
          {conflicts.map(key =>  <div key={key} className="mt-3 space-y-2">
            <h3 className="font-medium">{fieldLabels[key]}</h3>
            <p className="whitespace-pre-wrap break-words">{t('yourDraftValue', { value: editForm[key] || t('none') })}</p>
            <p className="whitespace-pre-wrap break-words">{t('latestSavedValueValue', { value: original[key] || t('none') })}</p>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => resolveField(key, false)}>{t('keepMyValue', { value: fieldLabels[key].toLowerCase() })}</Button>
              <Button size="sm" variant="outline" onClick={() => resolveField(key, true)}>{t('useLatestValue', { value: fieldLabels[key].toLowerCase() })}</Button>
            </div>
          </div>)}
        </section>
      )}
      {error && (
        
        <div className="bg-error-subtle border border-error rounded-md p-4">
          <div className="flex">
            <AlertCircle className="h-5 w-5 text-error me-2" />
            <p className="text-sm text-error">{error}</p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Main Content */}
        <div className="lg:col-span-2 space-y-6">
          {/* Description */}
          <div className="bg-surface rounded-xl shadow-sm p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">{t('description')}</h2>
            {isEditing ? (
              <textarea
                value={editForm.description}
                onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                rows={4}
                placeholder={t('describeTheChange')}
              />
            ) : (
              <RichText className="text-secondary" value={change.description || t('noDescriptionProvided')} />
            )}
          </div>

          {/* Justification */}
          <div className="bg-surface rounded-xl shadow-sm p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">{t('justification')}</h2>
            {isEditing ? (
              <textarea
                value={editForm.justification}
                onChange={(e) => setEditForm({ ...editForm, justification: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                rows={3}
                placeholder={t('whyIsThisChangeNeeded')}
              />
            ) : (
              <RichText className="text-secondary" value={change.justification || t('noJustificationProvided')} />
            )}
          </div>

          {/* Quick Actions */}
          {!isEditing && (
            
            <div className="bg-surface rounded-xl shadow-sm p-6">
              <h2 className="text-lg font-semibold text-foreground mb-4">{t('actions')}</h2>
              <div className="flex flex-wrap gap-2">
                {canUpdate && status === 'draft' && (
                  
                  <Button size="sm" onClick={() => handleAction('submit')} disabled={actionLoading !== null}>
                    {actionLoading === 'submit' ? <Loader2 className="h-4 w-4 me-2 animate-spin" /> : <FileText className="h-4 w-4 me-2" />}
                    {t('submitForApproval')}
                  </Button>
                )}
                {canApprove && (status === 'submitted' || status === 'review') && (
                  
                  <>
                    <Button size="sm" onClick={() => handleAction('approve')} disabled={actionLoading !== null || alreadyApproved}>
                      {actionLoading === 'approve' ? <Loader2 className="h-4 w-4 me-2 animate-spin" /> : <CheckCircle className="h-4 w-4 me-2" />}
                      {alreadyApproved ? t('approvalRecorded') : t('approve')}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => handleAction('reject')} disabled={actionLoading !== null}>
                      {actionLoading === 'reject' ? <Loader2 className="h-4 w-4 me-2 animate-spin" /> : <XCircle className="h-4 w-4 me-2" />}
                      {t('reject')}
                    </Button>
                  </>
                )}
                {canApprove && awaitingCabVote && (
                  
                  <Button size="sm" onClick={() => handleAction('approve')} disabled={actionLoading !== null || alreadyApproved}>{alreadyApproved ? t('approvalRecorded') : t('recordCabApproval')}</Button>
                )}
                {canUpdate && status === 'approved' && !awaitingCabVote && (
                  
                  <Button size="sm" onClick={() => handleAction('schedule')} disabled={actionLoading !== null}>
                    {actionLoading === 'schedule' ? <Loader2 className="h-4 w-4 me-2 animate-spin" /> : <Calendar className="h-4 w-4 me-2" />}
                    {t('schedule')}
                  </Button>
                )}
                {canImplement && status === 'scheduled' && (
                  
                  <Button size="sm" onClick={() => handleAction('start')} disabled={actionLoading !== null}>
                    {actionLoading === 'start' ? <Loader2 className="h-4 w-4 me-2 animate-spin" /> : <Play className="h-4 w-4 me-2" />}
                    {t('startImplementation')}
                  </Button>
                )}
                {canImplement && status === 'implementing' && (
                  
                  <>
                    <Button size="sm" onClick={() => handleAction('complete')} disabled={actionLoading !== null}>
                      {actionLoading === 'complete' ? <Loader2 className="h-4 w-4 me-2 animate-spin" /> : <CheckCircle className="h-4 w-4 me-2" />}
                      {t('completeSuccessfully')}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => handleAction('fail')} disabled={actionLoading !== null}>
                      {actionLoading === 'fail' ? <Loader2 className="h-4 w-4 me-2 animate-spin" /> : <XCircle className="h-4 w-4 me-2" />}
                      {t('markAsFailed')}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => handleAction('rollback')} disabled={actionLoading !== null}>
                      {actionLoading === 'rollback' ? <Loader2 className="h-4 w-4 me-2 animate-spin" /> : <RotateCcw className="h-4 w-4 me-2" />}
                      {t('rollback')}
                    </Button>
                  </>
                )}
                {canCancel && ['draft', 'submitted', 'review', 'approved', 'scheduled'].includes(status) && (
                  
                  <Button size="sm" variant="outline" onClick={() => handleAction('cancel')} disabled={actionLoading !== null}>
                    {actionLoading === 'cancel' ? <Loader2 className="h-4 w-4 me-2 animate-spin" /> : <XCircle className="h-4 w-4 me-2" />}
                    {t('cancel')}
                  </Button>
                )}
                {['completed', 'failed', 'rolled_back', 'cancelled'].includes(status) && (
                  
                  <span className="text-sm text-muted">{t('thisChangeIsValue', { value: statusLabels[status] || status })}</span>
                )}
              </div>
            </div>
          )}

          {/* Implementation Plans */}
          <div className="bg-surface rounded-xl shadow-sm p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">{t('implementationPlan2')}</h2>
            {isEditing ? (
              <textarea
                value={editForm.implementationPlan}
                onChange={(e) => setEditForm({ ...editForm, implementationPlan: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                rows={4}
                placeholder={t('stepsToImplementThisChange')}
              />
            ) : (
              <RichText className="text-secondary" value={change.implementation_plan || t('noImplementationPlanProvided')} />
            )}
          </div>

          <div className="bg-surface rounded-xl shadow-sm p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">{t('rollbackPlan2')}</h2>
            {isEditing ? (
              <textarea
                value={editForm.rollbackPlan}
                onChange={(e) => setEditForm({ ...editForm, rollbackPlan: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                rows={4}
                placeholder={t('stepsToRollbackIfSomethingGoes')}
              />
            ) : (
              <RichText className="text-secondary" value={change.rollback_plan || t('noRollbackPlanProvided')} />
            )}
          </div>

          <div className="bg-surface rounded-xl shadow-sm p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">{t('testPlan2')}</h2>
            {isEditing ? (
              <textarea
                value={editForm.testPlan}
                onChange={(e) => setEditForm({ ...editForm, testPlan: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                rows={4}
                placeholder={t('howWillThisChangeBeTested')}
              />
            ) : (
              <RichText className="text-secondary" value={change.test_plan || t('noTestPlanProvided')} />
            )}
          </div>

          {/* Approvals */}
          {!isEditing && change.approvals && change.approvals.length > 0 && (
            
            <div className="bg-surface rounded-xl shadow-sm p-6">
              <h2 className="text-lg font-semibold text-foreground mb-4">{t('approvals')}</h2>
              <div className="space-y-4">
                {change.approvals.map((approval) => (
                  
                  <div key={approval.id} className="flex items-start space-x-3 p-3 bg-surface-hover rounded-lg">
                    <div className="flex-shrink-0">
                      {approval.status === 'approved' ? (
                        <CheckCircle className="h-5 w-5 text-success" />
                      ) : approval.status === 'rejected' ? (
                        <XCircle className="h-5 w-5 text-error" />
                      ) : (
                        <Clock className="h-5 w-5 text-warning" />
                      )}
                    </div>
                    <div className="flex-1">
                      <div className="flex items-center justify-between">
                        <p className="text-sm font-medium text-foreground">{approval.approver?.name || t('unknown')}</p>
                        <p className="text-xs text-muted">{formatDate(approval.approved_at)}</p>
                      </div>
                      {approval.comments && <RichText className="text-sm text-muted mt-1" value={approval.comments} />}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Outcome Notes */}
          {!isEditing && change.outcome_notes && (
            
            <div className="bg-surface rounded-xl shadow-sm p-6">
              <h2 className="text-lg font-semibold text-foreground mb-4">
                <div className="flex items-center">
                  {change.outcome === 'successful' && <CheckCircle className="h-5 w-5 text-success me-2" />}
                  {change.outcome === 'failed' && <XCircle className="h-5 w-5 text-error me-2" />}
                  {change.outcome === 'rolled_back' && <RotateCcw className="h-5 w-5 text-warning me-2" />}
                  {t('outcomeNotes')}
                </div>
              </h2>
              <RichText className="text-secondary" value={change.outcome_notes} />
            </div>
          )}

          <RecordAttachments entityType="change" id={change.id} />
          <ImportedHistory recordType="changes" id={change.id} />
          {/* Activity / Comments */}
          {!isEditing && (
            
            <div className="bg-surface rounded-xl shadow-sm p-6">
              <h2 className="text-lg font-semibold text-foreground mb-4">{t('comments')}</h2>

              <form onSubmit={handleSubmitComment} className="mb-6">
                <div className="flex space-x-3">
                  <div className="flex-1">
                    <textarea
                      value={newComment}
                      onChange={(e) => setNewComment(e.target.value)}
                      placeholder={t('addAComment')}
                      rows={3}
                      className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary resize-none"
                    />
                    <div className="mt-2 flex justify-end">
                      {canUpdate &&  <label className="me-auto inline-flex items-center gap-2 text-sm text-secondary">
                      <input type="checkbox" checked={internalNote} onChange={e=>setInternalNote(e.target.checked)} />{' '}{t('internalNote')}
                    </label>}
                    <Button type="submit" size="sm" disabled={!newComment.trim() || addComment.isPending}>
                        {addComment.isPending ? <Loader2 className="h-4 w-4 me-2 animate-spin" /> : <Send className="h-4 w-4 me-2" />}
                        {t('send')}
                      </Button>
                    </div>
                  </div>
                </div>
              </form>

              <div className="space-y-4">
                {commentsLoading ? (
                  
                  <div className="flex items-center justify-center py-4">
                    <Loader2 className="h-5 w-5 animate-spin text-muted" />
                    <span className="ms-2 text-sm text-muted">{t('loadingComments')}</span>
                  </div>
                ) : comments.length > 0 ? (
                  comments.map((comment: ChangeComment) => (
                    
                    <div key={comment.id} className="flex space-x-3">
                      <div className="flex-shrink-0 mt-1">
                        <MessageSquare className="h-4 w-4 text-primary" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between">
                          <p className="text-sm font-medium text-foreground">{comment.user_name || t('unknownUser')}</p>
                          <p className="text-xs text-muted">{formatRelativeTime(comment.created_at)}</p>
                        </div>
                        <RichText className="text-sm text-secondary mt-1" value={comment.content} />
                        {comment.is_internal && (
                          
                          <span className="inline-flex items-center px-2 py-0.5 mt-1 rounded text-xs font-medium bg-warning-subtle text-warning">
                            {t('internalNote2')}
                          </span>
                        )}
                      </div>
                    </div>
                  ))
                ) : (
                  
                  <p className="text-sm text-muted">{t('noCommentsYet')}</p>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Sidebar */}
        <div className="space-y-6">
          {/* Schedule Card */}
          <div className="bg-surface rounded-xl shadow-sm p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">{t('schedule')}</h2>
            <dl className="space-y-4">
              <div>
                <dt className="text-sm font-medium text-muted">{t('plannedStart2')}</dt>
                {isEditing ? (
                  <input
                    type="datetime-local" aria-label={t('plannedStart')}
                    value={editForm.plannedStart}
                    onChange={(e) => setEditForm({ ...editForm, plannedStart: e.target.value })}
                    className="mt-1 w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                ) : (
                  
                  <dd className="mt-1 flex items-center text-sm text-foreground">
                    <Calendar className="h-4 w-4 me-2 text-muted" />
                    {formatDate(change.planned_start)}
                  </dd>
                )}
              </div>
              <div>
                <dt className="text-sm font-medium text-muted">{t('plannedEnd2')}</dt>
                {isEditing ? (
                  <input
                    type="datetime-local" aria-label={t('plannedEnd')}
                    value={editForm.plannedEnd}
                    onChange={(e) => setEditForm({ ...editForm, plannedEnd: e.target.value })}
                    className="mt-1 w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                ) : (
                  
                  <dd className="mt-1 flex items-center text-sm text-foreground">
                    <Calendar className="h-4 w-4 me-2 text-muted" />
                    {formatDate(change.planned_end)}
                  </dd>
                )}
              </div>
              {!isEditing && change.actual_start && (
                
                <div>
                  <dt className="text-sm font-medium text-muted">{t('actualStart')}</dt>
                  <dd className="mt-1 text-sm text-foreground">{formatDate(change.actual_start)}</dd>
                </div>
              )}
              {!isEditing && change.actual_end && (
                
                <div>
                  <dt className="text-sm font-medium text-muted">{t('actualEnd')}</dt>
                  <dd className="mt-1 text-sm text-foreground">{formatDate(change.actual_end)}</dd>
                </div>
              )}
              {!isEditing && change.downtime_minutes && (
                
                <div>
                  <dt className="text-sm font-medium text-muted">{t('estimatedDowntime')}</dt>
                  <dd className="mt-1 text-sm text-foreground">{t('downtimeminutesMinutes', { downtimeMinutes: change.downtime_minutes })}</dd>
                </div>
              )}
            </dl>
          </div>

          {/* Details Card */}
          <div className="bg-surface rounded-xl shadow-sm p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">{t('details')}</h2>
            <dl className="space-y-4">
              {isEditing ? (
                
                <>
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('type')}</dt>
                    <select
                      value={editForm.type}
                      onChange={(e) => setEditForm({ ...editForm, type: e.target.value as 'standard' | 'normal' | 'emergency' })}
                      className="mt-1 w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                    >
                      <option value="standard">{t('standard')}</option>
                      <option value="normal">{t('normal')}</option>
                      <option value="emergency">{t('emergency')}</option>
                    </select>
                  </div>
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('riskLevel2')}</dt>
                    <select
                      value={editForm.riskLevel}
                      onChange={(e) => setEditForm({ ...editForm, riskLevel: e.target.value as 'low' | 'medium' | 'high' | 'critical' })}
                      className="mt-1 w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                    >
                      <option value="low">{t('low')}</option>
                      <option value="medium">{t('medium')}</option>
                      <option value="high">{t('high')}</option>
                      <option value="critical">{t('critical')}</option>
                    </select>
                  </div>
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('impact')}</dt>
                    <select
                      value={editForm.impact}
                      onChange={(e) => setEditForm({ ...editForm, impact: e.target.value as '' | 'none' | 'minor' | 'moderate' | 'significant' | 'major' })}
                      className="mt-1 w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                    >
                      <option value="">{t('selectImpact')}</option>
                      <option value="none">{t('none')}</option>
                      <option value="minor">{t('minor')}</option>
                      <option value="moderate">{t('moderate')}</option>
                      <option value="significant">{t('significant')}</option>
                      <option value="major">{t('major')}</option>
                    </select>
                  </div>
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('implementer')}</dt>
                    <select
                      value={editForm.implementerId}
                      onChange={(e) => setEditForm({ ...editForm, implementerId: e.target.value })}
                      className="mt-1 w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                    >
                      <option value="">{t('selectImplementer')}</option>
                      {users.map((user: { id: string; name: string }) => (
                        
                        <option key={user.id} value={user.id}>{user.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('assignmentGroup2')}</dt>
                    <select
                      value={editForm.assignedGroup}
                      onChange={(e) => setEditForm({ ...editForm, assignedGroup: e.target.value })}
                      className="mt-1 w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                    >
                      <option value="">{t('selectGroup')}</option>
                      {groups.map((group: { id: string; name: string }) => (
                        
                        <option key={group.id} value={group.id}>{group.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('application')}</dt>
                    <select
                      value={editForm.applicationId}
                      onChange={(e) => setEditForm({ ...editForm, applicationId: e.target.value })}
                      className="mt-1 w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                    >
                      <option value="">{t('selectApplication')}</option>
                      {applications.map((app: { id: string; name: string }) => (
                        
                        <option key={app.id} value={app.id}>{app.name}</option>
                      ))}
                    </select>
                  </div>
                </>
              ) : (
                
                <>
                  {change.requester_name && (
                    
                    <div>
                      <dt className="text-sm font-medium text-muted">{t('requestedBy')}</dt>
                      <dd className="mt-1 flex items-center">
                        <div className="h-8 w-8 rounded-full bg-surface-hover flex items-center justify-center text-sm font-medium text-secondary">
                          {change.requester_name.charAt(0)}
                        </div>
                        <div className="ms-2">
                          <p className="text-sm font-medium text-foreground">{change.requester_name}</p>
                          {change.requester_email &&  <p className="text-xs text-muted">{change.requester_email}</p>}
                        </div>
                      </dd>
                    </div>
                  )}
                  {change.implementer_name && (
                    
                    <div>
                      <dt className="text-sm font-medium text-muted">{t('implementer')}</dt>
                      <dd className="mt-1 flex items-center">
                        <div className="h-8 w-8 rounded-full bg-surface-hover flex items-center justify-center text-sm font-medium text-secondary">
                          {change.implementer_name.charAt(0)}
                        </div>
                        <div className="ms-2">
                          <p className="text-sm font-medium text-foreground">{change.implementer_name}</p>
                          {change.implementer_email &&  <p className="text-xs text-muted">{change.implementer_email}</p>}
                        </div>
                      </dd>
                    </div>
                  )}
                  {change.assigned_group_name && (
                    
                    <div>
                      <dt className="text-sm font-medium text-muted">{t('assignmentGroup2')}</dt>
                      <dd className="mt-1 flex items-center text-sm text-foreground">
                        <Users className="h-4 w-4 me-2 text-muted" />
                        {change.assigned_group_name}
                      </dd>
                    </div>
                  )}
                  {change.application_name && (
                    
                    <div>
                      <dt className="text-sm font-medium text-muted">{t('application')}</dt>
                      <dd className="mt-1">
                        <Link
                          href={`/applications/${change.application_id}`}
                          className="text-sm text-primary hover:text-primary-hover"
                        >
                          {change.application_name}
                        </Link>
                      </dd>
                    </div>
                  )}
                  {change.environment_name && (
                    
                    <div>
                      <dt className="text-sm font-medium text-muted">{t('environment')}</dt>
                      <dd className="mt-1 text-sm text-foreground">{change.environment_name}</dd>
                    </div>
                  )}
                  {change.impact && (
                    
                    <div>
                      <dt className="text-sm font-medium text-muted">{t('impact')}</dt>
                      <dd className="mt-1 text-sm text-foreground capitalize">{change.impact}</dd>
                    </div>
                  )}
                  {change.urgency && (
                    
                    <div>
                      <dt className="text-sm font-medium text-muted">{t('urgency')}</dt>
                      <dd className="mt-1 text-sm text-foreground capitalize">{change.urgency}</dd>
                    </div>
                  )}
                  {change.cab_required && (
                    
                    <div>
                      <dt className="text-sm font-medium text-muted">{t('cabReview')}</dt>
                      <dd className="mt-1 flex items-center text-sm text-foreground">
                        <AlertTriangle className="h-4 w-4 me-2 text-warning" />
                        {t('required')}{' '}{change.cab_date && `(${formatDate(change.cab_date)})`}
                        <span className="ms-2">{t('approvalcountOf2Approvals', { approvalCount: change.approval_count ?? 0 })}</span>
                      </dd>
                    </div>
                  )}
                  <div className="border-t border-border pt-4">
                    <dt className="text-sm font-medium text-muted">{t('created')}</dt>
                    <dd className="mt-1 text-sm text-foreground">{formatDate(change.created_at)}</dd>
                  </div>
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('lastUpdated')}</dt>
                    <dd className="mt-1 text-sm text-foreground">{formatDate(change.updated_at)}</dd>
                  </div>
                </>
              )}
            </dl>
          </div>
        </div>
      </div>
    </div>
  );
}
