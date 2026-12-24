'use client';

import { isAxiosError } from 'axios';
import { mergeDraftFields } from '@/lib/edit-draft';
import { localDateTimeInput } from '@/lib/local-date-time';
import { useAuthStore, usePermission } from '@/stores/auth';
import { RichText } from '@/components/ui/rich-text';
import { richTextForEdit } from '@/lib/rich-text';

import { RecordAttachments } from '@/components/RecordAttachments';
import { ImportedHistory } from '@/components/ImportedHistory';
import { AutomationHistory } from '@/components/AutomationHistory';
import { RecordBreadcrumb } from '@/components/layout/workspace-breadcrumbs';

import { useState } from 'react';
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

const statusLabels: Record<string, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  review: 'In Review',
  approved: 'Approved',
  rejected: 'Rejected',
  scheduled: 'Scheduled',
  implementing: 'Implementing',
  completed: 'Completed',
  failed: 'Failed',
  rolled_back: 'Rolled Back',
  cancelled: 'Cancelled',
};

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

const fieldLabels = {
  title: 'Title', description: 'Description', justification: 'Justification', type: 'Type', riskLevel: 'Risk level',
  impact: 'Impact', applicationId: 'Application', implementerId: 'Implementer', assignedGroup: 'Assignment group',
  plannedStart: 'Planned start', plannedEnd: 'Planned end', implementationPlan: 'Implementation plan',
  rollbackPlan: 'Rollback plan', testPlan: 'Test plan',
};

export default function ChangeDetailPage() {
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
          setError('The planned end must follow the start.'); return;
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
            setError('This change has left the editing stage. Your draft is still available to copy.'); return;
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
      setError('This change was updated again. Save to retry with your draft.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update change');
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
    return date.toLocaleDateString('en-US', {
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

    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    return `${diffDays}d ago`;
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
      setError(err instanceof Error ? err.message : 'Failed to add comment. Please try again.');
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
          const reason = window.prompt('Please provide a reason for rejection:');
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
          const failNotes = window.prompt('Please describe what went wrong:');
          if (!failNotes) {
            setActionLoading(null);
            return;
          }
          await changesApi.fail(changeId, failNotes);
          break;
        }
        case 'rollback': {
          const rollbackNotes = window.prompt('Please describe the rollback:');
          if (!rollbackNotes) {
            setActionLoading(null);
            return;
          }
          await changesApi.rollback(changeId, rollbackNotes);
          break;
        }
        case 'cancel': {
          const cancelReason = window.prompt('Please provide a reason for cancellation (optional):');
          if (cancelReason === null) return;
          await changesApi.cancel(changeId, cancelReason || undefined);
          break;
        }
      }
      refetch();
    } catch (err) {
      console.error(`Failed to ${action} change:`, err);
      setError(err instanceof Error ? err.message : `Failed to ${action} change. Please try again.`);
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
        <h2 className="text-xl font-semibold text-foreground mb-2">Change not found</h2>
        <p className="text-muted mb-4">The change request you&apos;re looking for doesn&apos;t exist or you don&apos;t have access to it.</p>
        <Button onClick={() => router.push('/changes')}>Back to Changes</Button>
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
                {riskLevel.charAt(0).toUpperCase() + riskLevel.slice(1)} Risk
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
                placeholder="Change title"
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
                <X className="h-4 w-4 mr-2" />
                Cancel
              </Button>
              <Button onClick={handleSaveEdit} disabled={saving || conflicts.length > 0 || updateChange.isPending}>
                {updateChange.isPending ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <Save className="h-4 w-4 mr-2" />
                )}
                Save
              </Button>
            </>
          ) : canUpdate && ['draft', 'submitted', 'review'].includes(status) && (
            <Button variant="outline" onClick={() => editRequest(true)}>
              <Edit className="h-4 w-4 mr-2" />
              Edit
            </Button>
          )}
        </div>
      </div>

      {isEditing && conflicts.length > 0 && (
        <section aria-label="Conflicting changes" className="rounded-xl border border-border bg-surface p-4">
          <h2 className="font-semibold">Choose which changes to save</h2>
          {conflicts.map(key => <div key={key} className="mt-3 space-y-2">
            <h3 className="font-medium">{fieldLabels[key]}</h3>
            <p className="whitespace-pre-wrap break-words">Your draft: {editForm[key] || 'None'}</p>
            <p className="whitespace-pre-wrap break-words">Latest saved value: {original[key] || 'None'}</p>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => resolveField(key, false)}>Keep my {fieldLabels[key].toLowerCase()}</Button>
              <Button size="sm" variant="outline" onClick={() => resolveField(key, true)}>Use latest {fieldLabels[key].toLowerCase()}</Button>
            </div>
          </div>)}
        </section>
      )}
      {error && (
        <div className="bg-error-subtle border border-error rounded-md p-4">
          <div className="flex">
            <AlertCircle className="h-5 w-5 text-error mr-2" />
            <p className="text-sm text-error">{error}</p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Main Content */}
        <div className="lg:col-span-2 space-y-6">
          {/* Description */}
          <div className="bg-surface rounded-xl shadow-sm p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">Description</h2>
            {isEditing ? (
              <textarea
                value={editForm.description}
                onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                rows={4}
                placeholder="Describe the change..."
              />
            ) : (
              <RichText className="text-secondary" value={change.description || 'No description provided.'} />
            )}
          </div>

          {/* Justification */}
          <div className="bg-surface rounded-xl shadow-sm p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">Justification</h2>
            {isEditing ? (
              <textarea
                value={editForm.justification}
                onChange={(e) => setEditForm({ ...editForm, justification: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                rows={3}
                placeholder="Why is this change needed?"
              />
            ) : (
              <RichText className="text-secondary" value={change.justification || 'No justification provided.'} />
            )}
          </div>

          {/* Quick Actions */}
          {!isEditing && (
            <div className="bg-surface rounded-xl shadow-sm p-6">
              <h2 className="text-lg font-semibold text-foreground mb-4">Actions</h2>
              <div className="flex flex-wrap gap-2">
                {canUpdate && status === 'draft' && (
                  <Button size="sm" onClick={() => handleAction('submit')} disabled={actionLoading !== null}>
                    {actionLoading === 'submit' ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <FileText className="h-4 w-4 mr-2" />}
                    Submit for Approval
                  </Button>
                )}
                {canApprove && (status === 'submitted' || status === 'review') && (
                  <>
                    <Button size="sm" onClick={() => handleAction('approve')} disabled={actionLoading !== null || alreadyApproved}>
                      {actionLoading === 'approve' ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <CheckCircle className="h-4 w-4 mr-2" />}
                      {alreadyApproved ? 'Approval recorded' : 'Approve'}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => handleAction('reject')} disabled={actionLoading !== null}>
                      {actionLoading === 'reject' ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <XCircle className="h-4 w-4 mr-2" />}
                      Reject
                    </Button>
                  </>
                )}
                {canApprove && awaitingCabVote && (
                  <Button size="sm" onClick={() => handleAction('approve')} disabled={actionLoading !== null || alreadyApproved}>{alreadyApproved ? 'Approval recorded' : 'Record CAB approval'}</Button>
                )}
                {canUpdate && status === 'approved' && !awaitingCabVote && (
                  <Button size="sm" onClick={() => handleAction('schedule')} disabled={actionLoading !== null}>
                    {actionLoading === 'schedule' ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Calendar className="h-4 w-4 mr-2" />}
                    Schedule
                  </Button>
                )}
                {canImplement && status === 'scheduled' && (
                  <Button size="sm" onClick={() => handleAction('start')} disabled={actionLoading !== null}>
                    {actionLoading === 'start' ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Play className="h-4 w-4 mr-2" />}
                    Start Implementation
                  </Button>
                )}
                {canImplement && status === 'implementing' && (
                  <>
                    <Button size="sm" onClick={() => handleAction('complete')} disabled={actionLoading !== null}>
                      {actionLoading === 'complete' ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <CheckCircle className="h-4 w-4 mr-2" />}
                      Complete Successfully
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => handleAction('fail')} disabled={actionLoading !== null}>
                      {actionLoading === 'fail' ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <XCircle className="h-4 w-4 mr-2" />}
                      Mark as Failed
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => handleAction('rollback')} disabled={actionLoading !== null}>
                      {actionLoading === 'rollback' ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <RotateCcw className="h-4 w-4 mr-2" />}
                      Rollback
                    </Button>
                  </>
                )}
                {canCancel && ['draft', 'submitted', 'review', 'approved', 'scheduled'].includes(status) && (
                  <Button size="sm" variant="outline" onClick={() => handleAction('cancel')} disabled={actionLoading !== null}>
                    {actionLoading === 'cancel' ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <XCircle className="h-4 w-4 mr-2" />}
                    Cancel
                  </Button>
                )}
                {['completed', 'failed', 'rolled_back', 'cancelled'].includes(status) && (
                  <span className="text-sm text-muted">This change is {statusLabels[status] || status}.</span>
                )}
              </div>
            </div>
          )}

          {/* Implementation Plans */}
          <div className="bg-surface rounded-xl shadow-sm p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">Implementation Plan</h2>
            {isEditing ? (
              <textarea
                value={editForm.implementationPlan}
                onChange={(e) => setEditForm({ ...editForm, implementationPlan: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                rows={4}
                placeholder="Steps to implement this change..."
              />
            ) : (
              <RichText className="text-secondary" value={change.implementation_plan || 'No implementation plan provided.'} />
            )}
          </div>

          <div className="bg-surface rounded-xl shadow-sm p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">Rollback Plan</h2>
            {isEditing ? (
              <textarea
                value={editForm.rollbackPlan}
                onChange={(e) => setEditForm({ ...editForm, rollbackPlan: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                rows={4}
                placeholder="Steps to rollback if something goes wrong..."
              />
            ) : (
              <RichText className="text-secondary" value={change.rollback_plan || 'No rollback plan provided.'} />
            )}
          </div>

          <div className="bg-surface rounded-xl shadow-sm p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">Test Plan</h2>
            {isEditing ? (
              <textarea
                value={editForm.testPlan}
                onChange={(e) => setEditForm({ ...editForm, testPlan: e.target.value })}
                className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                rows={4}
                placeholder="How will this change be tested?"
              />
            ) : (
              <RichText className="text-secondary" value={change.test_plan || 'No test plan provided.'} />
            )}
          </div>

          {/* Approvals */}
          {!isEditing && change.approvals && change.approvals.length > 0 && (
            <div className="bg-surface rounded-xl shadow-sm p-6">
              <h2 className="text-lg font-semibold text-foreground mb-4">Approvals</h2>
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
                        <p className="text-sm font-medium text-foreground">{approval.approver?.name || 'Unknown'}</p>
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
                  {change.outcome === 'successful' && <CheckCircle className="h-5 w-5 text-success mr-2" />}
                  {change.outcome === 'failed' && <XCircle className="h-5 w-5 text-error mr-2" />}
                  {change.outcome === 'rolled_back' && <RotateCcw className="h-5 w-5 text-warning mr-2" />}
                  Outcome Notes
                </div>
              </h2>
              <RichText className="text-secondary" value={change.outcome_notes} />
            </div>
          )}

          <RecordAttachments entityType="change" id={change.id} />
          <ImportedHistory recordType="changes" id={change.id} />
          <AutomationHistory recordType="changes" id={change.id} />
          {/* Activity / Comments */}
          {!isEditing && (
            <div className="bg-surface rounded-xl shadow-sm p-6">
              <h2 className="text-lg font-semibold text-foreground mb-4">Comments</h2>

              <form onSubmit={handleSubmitComment} className="mb-6">
                <div className="flex space-x-3">
                  <div className="flex-1">
                    <textarea
                      value={newComment}
                      onChange={(e) => setNewComment(e.target.value)}
                      placeholder="Add a comment..."
                      rows={3}
                      className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary resize-none"
                    />
                    <div className="mt-2 flex justify-end">
                      {canUpdate && <label className="mr-auto inline-flex items-center gap-2 text-sm text-secondary">
                      <input type="checkbox" checked={internalNote} onChange={e=>setInternalNote(e.target.checked)} /> Internal note
                    </label>}
                    <Button type="submit" size="sm" disabled={!newComment.trim() || addComment.isPending}>
                        {addComment.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Send className="h-4 w-4 mr-2" />}
                        Send
                      </Button>
                    </div>
                  </div>
                </div>
              </form>

              <div className="space-y-4">
                {commentsLoading ? (
                  <div className="flex items-center justify-center py-4">
                    <Loader2 className="h-5 w-5 animate-spin text-muted" />
                    <span className="ml-2 text-sm text-muted">Loading comments...</span>
                  </div>
                ) : comments.length > 0 ? (
                  comments.map((comment: ChangeComment) => (
                    <div key={comment.id} className="flex space-x-3">
                      <div className="flex-shrink-0 mt-1">
                        <MessageSquare className="h-4 w-4 text-primary" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between">
                          <p className="text-sm font-medium text-foreground">{comment.user_name || 'Unknown User'}</p>
                          <p className="text-xs text-muted">{formatRelativeTime(comment.created_at)}</p>
                        </div>
                        <RichText className="text-sm text-secondary mt-1" value={comment.content} />
                        {comment.is_internal && (
                          <span className="inline-flex items-center px-2 py-0.5 mt-1 rounded text-xs font-medium bg-warning-subtle text-warning">
                            Internal Note
                          </span>
                        )}
                      </div>
                    </div>
                  ))
                ) : (
                  <p className="text-sm text-muted">No comments yet</p>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Sidebar */}
        <div className="space-y-6">
          {/* Schedule Card */}
          <div className="bg-surface rounded-xl shadow-sm p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">Schedule</h2>
            <dl className="space-y-4">
              <div>
                <dt className="text-sm font-medium text-muted">Planned Start</dt>
                {isEditing ? (
                  <input
                    type="datetime-local" aria-label="Planned start"
                    value={editForm.plannedStart}
                    onChange={(e) => setEditForm({ ...editForm, plannedStart: e.target.value })}
                    className="mt-1 w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                ) : (
                  <dd className="mt-1 flex items-center text-sm text-foreground">
                    <Calendar className="h-4 w-4 mr-2 text-muted" />
                    {formatDate(change.planned_start)}
                  </dd>
                )}
              </div>
              <div>
                <dt className="text-sm font-medium text-muted">Planned End</dt>
                {isEditing ? (
                  <input
                    type="datetime-local" aria-label="Planned end"
                    value={editForm.plannedEnd}
                    onChange={(e) => setEditForm({ ...editForm, plannedEnd: e.target.value })}
                    className="mt-1 w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                ) : (
                  <dd className="mt-1 flex items-center text-sm text-foreground">
                    <Calendar className="h-4 w-4 mr-2 text-muted" />
                    {formatDate(change.planned_end)}
                  </dd>
                )}
              </div>
              {!isEditing && change.actual_start && (
                <div>
                  <dt className="text-sm font-medium text-muted">Actual Start</dt>
                  <dd className="mt-1 text-sm text-foreground">{formatDate(change.actual_start)}</dd>
                </div>
              )}
              {!isEditing && change.actual_end && (
                <div>
                  <dt className="text-sm font-medium text-muted">Actual End</dt>
                  <dd className="mt-1 text-sm text-foreground">{formatDate(change.actual_end)}</dd>
                </div>
              )}
              {!isEditing && change.downtime_minutes && (
                <div>
                  <dt className="text-sm font-medium text-muted">Estimated Downtime</dt>
                  <dd className="mt-1 text-sm text-foreground">{change.downtime_minutes} minutes</dd>
                </div>
              )}
            </dl>
          </div>

          {/* Details Card */}
          <div className="bg-surface rounded-xl shadow-sm p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">Details</h2>
            <dl className="space-y-4">
              {isEditing ? (
                <>
                  <div>
                    <dt className="text-sm font-medium text-muted">Type</dt>
                    <select
                      value={editForm.type}
                      onChange={(e) => setEditForm({ ...editForm, type: e.target.value as 'standard' | 'normal' | 'emergency' })}
                      className="mt-1 w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                    >
                      <option value="standard">Standard</option>
                      <option value="normal">Normal</option>
                      <option value="emergency">Emergency</option>
                    </select>
                  </div>
                  <div>
                    <dt className="text-sm font-medium text-muted">Risk Level</dt>
                    <select
                      value={editForm.riskLevel}
                      onChange={(e) => setEditForm({ ...editForm, riskLevel: e.target.value as 'low' | 'medium' | 'high' | 'critical' })}
                      className="mt-1 w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                    >
                      <option value="low">Low</option>
                      <option value="medium">Medium</option>
                      <option value="high">High</option>
                      <option value="critical">Critical</option>
                    </select>
                  </div>
                  <div>
                    <dt className="text-sm font-medium text-muted">Impact</dt>
                    <select
                      value={editForm.impact}
                      onChange={(e) => setEditForm({ ...editForm, impact: e.target.value as '' | 'none' | 'minor' | 'moderate' | 'significant' | 'major' })}
                      className="mt-1 w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                    >
                      <option value="">Select impact...</option>
                      <option value="none">None</option>
                      <option value="minor">Minor</option>
                      <option value="moderate">Moderate</option>
                      <option value="significant">Significant</option>
                      <option value="major">Major</option>
                    </select>
                  </div>
                  <div>
                    <dt className="text-sm font-medium text-muted">Implementer</dt>
                    <select
                      value={editForm.implementerId}
                      onChange={(e) => setEditForm({ ...editForm, implementerId: e.target.value })}
                      className="mt-1 w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                    >
                      <option value="">Select implementer...</option>
                      {users.map((user: { id: string; name: string }) => (
                        <option key={user.id} value={user.id}>{user.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <dt className="text-sm font-medium text-muted">Assignment Group</dt>
                    <select
                      value={editForm.assignedGroup}
                      onChange={(e) => setEditForm({ ...editForm, assignedGroup: e.target.value })}
                      className="mt-1 w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                    >
                      <option value="">Select group...</option>
                      {groups.map((group: { id: string; name: string }) => (
                        <option key={group.id} value={group.id}>{group.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <dt className="text-sm font-medium text-muted">Application</dt>
                    <select
                      value={editForm.applicationId}
                      onChange={(e) => setEditForm({ ...editForm, applicationId: e.target.value })}
                      className="mt-1 w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                    >
                      <option value="">Select application...</option>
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
                      <dt className="text-sm font-medium text-muted">Requested By</dt>
                      <dd className="mt-1 flex items-center">
                        <div className="h-8 w-8 rounded-full bg-surface-hover flex items-center justify-center text-sm font-medium text-secondary">
                          {change.requester_name.charAt(0)}
                        </div>
                        <div className="ml-2">
                          <p className="text-sm font-medium text-foreground">{change.requester_name}</p>
                          {change.requester_email && <p className="text-xs text-muted">{change.requester_email}</p>}
                        </div>
                      </dd>
                    </div>
                  )}
                  {change.implementer_name && (
                    <div>
                      <dt className="text-sm font-medium text-muted">Implementer</dt>
                      <dd className="mt-1 flex items-center">
                        <div className="h-8 w-8 rounded-full bg-surface-hover flex items-center justify-center text-sm font-medium text-secondary">
                          {change.implementer_name.charAt(0)}
                        </div>
                        <div className="ml-2">
                          <p className="text-sm font-medium text-foreground">{change.implementer_name}</p>
                          {change.implementer_email && <p className="text-xs text-muted">{change.implementer_email}</p>}
                        </div>
                      </dd>
                    </div>
                  )}
                  {change.assigned_group_name && (
                    <div>
                      <dt className="text-sm font-medium text-muted">Assignment Group</dt>
                      <dd className="mt-1 flex items-center text-sm text-foreground">
                        <Users className="h-4 w-4 mr-2 text-muted" />
                        {change.assigned_group_name}
                      </dd>
                    </div>
                  )}
                  {change.application_name && (
                    <div>
                      <dt className="text-sm font-medium text-muted">Application</dt>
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
                      <dt className="text-sm font-medium text-muted">Environment</dt>
                      <dd className="mt-1 text-sm text-foreground">{change.environment_name}</dd>
                    </div>
                  )}
                  {change.impact && (
                    <div>
                      <dt className="text-sm font-medium text-muted">Impact</dt>
                      <dd className="mt-1 text-sm text-foreground capitalize">{change.impact}</dd>
                    </div>
                  )}
                  {change.urgency && (
                    <div>
                      <dt className="text-sm font-medium text-muted">Urgency</dt>
                      <dd className="mt-1 text-sm text-foreground capitalize">{change.urgency}</dd>
                    </div>
                  )}
                  {change.cab_required && (
                    <div>
                      <dt className="text-sm font-medium text-muted">CAB Review</dt>
                      <dd className="mt-1 flex items-center text-sm text-foreground">
                        <AlertTriangle className="h-4 w-4 mr-2 text-warning" />
                        Required {change.cab_date && `(${formatDate(change.cab_date)})`}
                        <span className="ml-2">{change.approval_count ?? 0} of 2 approvals</span>
                      </dd>
                    </div>
                  )}
                  <div className="border-t border-border pt-4">
                    <dt className="text-sm font-medium text-muted">Created</dt>
                    <dd className="mt-1 text-sm text-foreground">{formatDate(change.created_at)}</dd>
                  </div>
                  <div>
                    <dt className="text-sm font-medium text-muted">Last Updated</dt>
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
