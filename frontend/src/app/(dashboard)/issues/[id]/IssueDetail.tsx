'use client';

import { activeTranslator } from '@/i18n/active';

import { useLocale, useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { RichText } from '@/components/ui/rich-text';
import { plainField, richTextPreview } from '@/lib/rich-text';

import { ImportedHistory } from '@/components/ImportedHistory';
import { RecordBreadcrumb } from '@/components/layout/workspace-breadcrumbs';

import { useMemo, useRef, useState } from 'react';
import { usePermission } from '@/stores/auth';
import { isAxiosError } from 'axios';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  Edit,
  Save,
  User,
  AlertCircle,
  AlertTriangle,
  MessageSquare,
  Paperclip,
  Send,
  CheckCircle,
  XCircle,
  Pause,
  Play,
  Loader2,
  X,
  Link2,
  Unlink,
  BookOpen,
  Plus,
} from 'lucide-react';
import { RecordAttachments } from '@/components/RecordAttachments';
import { Button } from '@/components/ui/button';
import { WatchButton } from '@/components/WatchButton';
import { Input } from '@/components/ui/input';
import {
  useIssue,
  useUpdateIssue,
  useChangeIssueStatus,
  useEscalateIssue,
  useIssueHistory,
  useAddIssueComment,
  useIssueComments,
  useAssignIssue,
  useUsers,
  useGroups,
  useApplications,
  useProblems,
  useIssueLinkedProblem,
  useLinkIssueToProblem,
  useUnlinkIssueFromProblem,
  useKBArticlesForIssue,
  useKBArticles,
  useLinkKBArticle,
  IssueComment,
  LinkedProblem,
  KBArticle,
} from '@/hooks/useApi';
import { SlaDueDates } from './SlaDueDates';
import { beginIssueDraft, changedIssueFields, issueFields, makeIssueFieldLabels, rebaseIssueDraft, type EditField, type IssueDraft } from './issue-edit';

const statusColors: Record<string, { bg: string; text: string }> = {
  new: { bg: 'bg-primary-subtle', text: 'text-primary' },
  assigned: { bg: 'bg-primary-subtle', text: 'text-primary' },
  in_progress: { bg: 'bg-warning-subtle', text: 'text-warning' },
  pending: { bg: 'bg-primary-subtle', text: 'text-primary' },
  resolved: { bg: 'bg-success-subtle', text: 'text-success' },
  closed: { bg: 'bg-surface-hover', text: 'text-foreground' },
};

const makePriorityColors = (t: Translator): Record<string, { bg: string; text: string; label: string }> => ({
  critical: { bg: 'bg-error-subtle', text: 'text-error', label: t('critical') },
  high: { bg: 'bg-warning-subtle', text: 'text-warning', label: t('high') },
  medium: { bg: 'bg-warning-subtle', text: 'text-warning', label: t('medium') },
  low: { bg: 'bg-primary-subtle', text: 'text-primary', label: t('low') },
});

const makeStatusLabels = (t: Translator): Record<string, string> => ({
  new: t('new'),
  assigned: t('assigned'),
  in_progress: t('inProgress'),
  pending: t('pending'),
  resolved: t('resolved'),
  closed: t('closed'),
});

export default function IssueDetail({ edit = false }: { edit?: boolean }) {
  const locale = useLocale();
  const t = useTranslations('issues.detailIssueDetail');
  const fieldNames = useTranslations('issues.fields');
  const priorityColors = useMemo(() => makePriorityColors(t), [t]);
  const statusLabels = useMemo(() => makeStatusLabels(t), [t]);
  const params = useParams();
  const router = useRouter();
  const [isEditing, setIsEditing] = useState(edit);
  const [newComment, setNewComment] = useState('');
  const [internalNote, setInternalNote] = useState(false);
  const canWriteInternal = usePermission('issues:update');
  const [error, setError] = useState<string | null>(null);
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [showLinkProblemModal, setShowLinkProblemModal] = useState(false);
  const [selectedProblemId, setSelectedProblemId] = useState('');
  const [linkRelationshipType, setLinkRelationshipType] = useState('caused_by');
  const [showLinkKBModal, setShowLinkKBModal] = useState(false);
  const [selectedKBArticleId, setSelectedKBArticleId] = useState('');

  const issueId = params.id as string;
  const { data: issue, isLoading, error: fetchError, refetch } = useIssue(issueId);
  const [draft, setDraft] = useState<IssueDraft | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [needsLatest, setNeedsLatest] = useState(false);
  const editForm = draft?.values ?? issueFields(isEditing ? issue : undefined);
  function setEditForm(values: ReturnType<typeof issueFields>) {
    if (issue) setDraft(current => ({ ...(current ?? beginIssueDraft(issue)), values }));
  }
  const { data: commentsData, isLoading: commentsLoading } = useIssueComments(issueId);
  const { data: usersData } = useUsers({ limit: 100 });
  const { data: groupsData } = useGroups({ limit: 100 });
  const { data: applicationsData } = useApplications({ limit: 100 });
  const { data: problemsData } = useProblems({ limit: 100 });
  const { data: linkedProblemData } = useIssueLinkedProblem(issueId);
  const { data: linkedKBArticlesData } = useKBArticlesForIssue(issueId);
  const { data: allKBArticlesData } = useKBArticles({ status: 'published', limit: 100 });

  const updateIssue = useUpdateIssue();
  const changeStatus = useChangeIssueStatus();
  const canEscalate = usePermission('issues:update');
  const canResolve = usePermission('issues:resolve');
  const escalation = useEscalateIssue();
  const escalationKey = useRef<string | null>(null);
  const history = useIssueHistory(issueId);
  const addComment = useAddIssueComment();
  const assignIssue = useAssignIssue();
  const linkToProblem = useLinkIssueToProblem();
  const unlinkFromProblem = useUnlinkIssueFromProblem();
  const linkKBArticle = useLinkKBArticle();

  const comments = commentsData?.data ?? [];
  const users = usersData?.data ?? [];
  const groups = groupsData?.data ?? [];
  const applications = applicationsData?.data ?? [];
  const problems = problemsData?.data ?? [];
  const linkedProblem: LinkedProblem | null = linkedProblemData?.data ?? null;
  const linkedKBArticles: KBArticle[] = linkedKBArticlesData?.data ?? [];
  const allKBArticles: KBArticle[] = allKBArticlesData?.data ?? [];

  const handleStartEditing = () => {
    if (!issue) return;
    setDraft(beginIssueDraft(issue));
    setNeedsLatest(false);
    setError(null);
    setIsEditing(true);
  };

  function finishEditing() {
    setIsEditing(false);
    setDraft(null);
    setNeedsLatest(false);
    if (edit) router.replace('/issues/' + issueId);
  }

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

  async function refreshDraft(current: IssueDraft) {
    const latest = await refetch({ throwOnError: true });
    if (!latest.data || latest.error || latest.data.id !== issue?.id) throw new Error(activeTranslator('issues.detailIssueDetail')('issueRefreshFailed'));
    const merged = rebaseIssueDraft(current, latest.data);
    setDraft(merged);
    setNeedsLatest(false);
    return merged;
  }

  const handleSaveEdit = async () => {
    if (!issue || savingEdit || draft?.conflicts.length) return;
    setSavingEdit(true);
    setError(null);
    let current = draft ?? beginIssueDraft(issue);
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (needsLatest || attempt > 0 || !current.version) {
          try {
            current = await refreshDraft(current);
          } catch {
            setNeedsLatest(true);
            setError(t('couldNotLoadTheLatestIssue'));
            return;
          }
          if (current.conflicts.length) return;
        }
        const changes = changedIssueFields(current);
        if (!Object.keys(changes).length) { finishEditing(); return; }
        if (!current.version) { setError(t('theIssueVersionIsUnavailableYour')); return; }
        try {
          await updateIssue.mutateAsync({ id: issueId, data: { ...changes, expectedVersion: current.version } });
          finishEditing();
          return;
        } catch (err) {
          if (!isAxiosError(err) || err.response?.status !== 409) throw err;
          if (attempt === 1) {
            setNeedsLatest(true);
            setError(t('theIssueChangedAgainSaveTo'));
          }
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('failedToUpdateIssue'));
    } finally {
      setSavingEdit(false);
    }
  };

  function resolveField(field: EditField, useLatest: boolean) {
    setDraft(current => current && ({
      ...current,
      values: useLatest ? { ...current.values, [field]: current.original[field] } : current.values,
      conflicts: current.conflicts.filter(key => key !== field),
    }));
  }

  function describeField(key: EditField, value: string) {
    if (!value) return t('none');
    if (key === 'assignedTo') return users.find((user: { id: string; name: string }) => user.id === value)?.name ?? value;
    if (key === 'assignedGroup') return groups.find((group: { id: string; name: string }) => group.id === value)?.name ?? value;
    if (key === 'applicationId') return applications.find((app: { id: string; name: string }) => app.id === value)?.name ?? value;
    return value;
  }

  const handleCancelEdit = () => {
    finishEditing();
    setError(null);
  };

  const handleSubmitComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWriteInternal || !newComment.trim()) return;
    setError(null);

    try {
      await addComment.mutateAsync({ id: issueId, content: newComment, ...(canWriteInternal && internalNote ? { isInternal: true } : {}) });
      setNewComment('');
      setInternalNote(false);
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToAddComment');
      setError(message);
    }
  };

  const handleEscalation = async () => {
    setError(null);
    escalationKey.current ??= crypto.randomUUID();
    try {
      await escalation.mutateAsync({ id: issueId, requestKey: escalationKey.current });
      escalationKey.current = null;
    } catch (err) {
      setError(err instanceof Error ? err.message : t('couldNotEscalateThisIssue'));
    }
  };

  const handleStatusChange = async (newStatus: string) => {
    setError(null);
    try {
      await changeStatus.mutateAsync({ id: issueId, status: newStatus });
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToUpdateStatus');
      setError(message);
    }
  };

  const handleAssign = async (userId: string) => {
    setError(null);
    try {
      await assignIssue.mutateAsync({ id: issueId, assignedTo: userId });
      setShowAssignModal(false);
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToAssignIssue');
      setError(message);
    }
  };

  const handleLinkToProblem = async () => {
    if (!selectedProblemId) return;
    setError(null);
    try {
      await linkToProblem.mutateAsync({
        issueId,
        problemId: selectedProblemId,
        relationshipType: linkRelationshipType,
      });
      setShowLinkProblemModal(false);
      setSelectedProblemId('');
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToLinkToProblem');
      setError(message);
    }
  };

  const handleUnlinkFromProblem = async () => {
    setError(null);
    try {
      await unlinkFromProblem.mutateAsync(issueId);
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToUnlinkFromProblem');
      setError(message);
    }
  };

  const handleLinkKBArticle = async () => {
    if (!selectedKBArticleId) return;
    setError(null);
    try {
      await linkKBArticle.mutateAsync({
        id: selectedKBArticleId,
        issueId,
      });
      setShowLinkKBModal(false);
      setSelectedKBArticleId('');
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToLinkKbArticle');
      setError(message);
    }
  };

  if (isLoading) {
    return (
      
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!issue || (fetchError && !isEditing)) {
    return (
      
      <div className="flex flex-col items-center justify-center h-64">
        <AlertCircle className="h-12 w-12 text-error mb-4" />
        <h2 className="text-xl font-semibold text-foreground mb-2">{t('issueNotFound')}</h2>
        <p className="text-muted mb-4">{t('theIssueYoureLookingForDoesnt')}</p>
        <Button onClick={() => router.push('/issues')}>{t('backToIssues')}</Button>
      </div>
    );
  }

  const currentStatus = issue.status || 'new';
  const currentPriority = issue.priority || 'medium';
  const statusColor = statusColors[currentStatus] || statusColors.new;
  const priorityColor = priorityColors[currentPriority] || priorityColors.medium;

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
              <h1 className="text-2xl font-bold text-foreground"><RecordBreadcrumb name={issue.issue_number} />{issue.issue_number}</h1>
              <span
                className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${priorityColor.bg} ${priorityColor.text}`}
              >
                {priorityColor.label}
              </span>
              <span
                className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${statusColor.bg} ${statusColor.text}`}
              >
                {statusLabels[currentStatus] || currentStatus}
              </span>
              {issue.sla?.paused && (
                
                <span
                  className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-warning-subtle text-warning"
                  title={t('theSlaClockIsStoppedWhile')}
                >
                  {t('paused')}
                </span>
              )}
            </div>
            {!isEditing ? (
              
              <p className="mt-1 text-lg text-secondary">{issue.title}</p>
            ) : null}
          </div>
        </div>
        <div className="flex items-center space-x-2">
          {/* The API takes the UUID, also when the page was opened by issue number. */}
          {issue.id && <WatchButton resource="issues" id={issue.id} />}
          {isEditing ? (
            
            <>
              <Button variant="outline" onClick={handleCancelEdit} disabled={savingEdit}>
                <X className="h-4 w-4 me-2" />
                {t('cancel')}
              </Button>
              <Button onClick={handleSaveEdit} disabled={savingEdit || updateIssue.isPending || Boolean(draft?.conflicts.length)}>
                {savingEdit || updateIssue.isPending ? (
                  <Loader2 className="h-4 w-4 me-2 animate-spin" />
                ) : (
                  <Save className="h-4 w-4 me-2" />
                )}
                {t('save')}
              </Button>
            </>
          ) : (
            
            <Button variant="outline" onClick={handleStartEditing}>
              <Edit className="h-4 w-4 me-2" />
              {t('edit')}
            </Button>
          )}
        </div>
      </div>

      {isEditing && draft && draft.conflicts.length > 0 && (
        
        <section aria-label={t('editConflicts')} className="space-y-3 rounded-md border border-warning/40 bg-warning-subtle p-4">
          <h2 className="font-semibold text-foreground">{t('chooseWhichChangesToSave')}</h2>
          <p className="text-sm text-secondary">{t('someoneElseEditedTheseFieldsWhile')}</p>
          {draft.conflicts.map(key => (
            
            <div key={key} className="rounded-md border border-border bg-surface p-3">
              <h3 className="font-semibold">{makeIssueFieldLabels(fieldNames)[key]}</h3>
              <dl className="my-2 grid gap-2 text-sm sm:grid-cols-2">
                <div><dt className="text-secondary">{t('yourDraft')}</dt><dd className="max-h-32 overflow-auto whitespace-pre-wrap break-words">{describeField(key, draft.values[key])}</dd></div>
                <div><dt className="text-secondary">{t('latestSavedValue')}</dt><dd className="max-h-32 overflow-auto whitespace-pre-wrap break-words">{describeField(key, draft.original[key])}</dd></div>
              </dl>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" aria-label={t('keepMyField', { field: makeIssueFieldLabels(fieldNames)[key].toLowerCase() })} onClick={() => resolveField(key, false)}>{t('keepMyEdit')}</Button>
                <Button variant="outline" aria-label={t('useLatestField', { field: makeIssueFieldLabels(fieldNames)[key].toLowerCase() })} onClick={() => resolveField(key, true)}>{t('useLatestValue')}</Button>
              </div>
            </div>
          ))}
        </section>
      )}

      {error && (
        
        <div role="alert" className="flex items-center gap-2 p-4 text-sm text-error bg-error-subtle rounded-md">
          <AlertCircle className="h-4 w-4" />
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Main Content */}
        <div className="lg:col-span-2 space-y-6">
          {/* Title & Description */}
          <div className="bg-surface rounded-xl shadow-sm p-6">
            {isEditing ? (
              
              <div className="space-y-4">
                <Input
                  id="title"
                  type="text"
                  label={t('title')}
                  disabled={savingEdit}
                  value={editForm.title}
                  onChange={(e) => setEditForm({ ...editForm, title: e.target.value })}
                  required
                />
                <div>
                  <label htmlFor="edit-issue-description" className="block text-sm font-medium text-secondary mb-1">
                    {t('description')}
                  </label>
                  <textarea
                    rows={5}
                    disabled={savingEdit}
                    value={editForm.description}
                    onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                    className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                    placeholder={t('describeTheIssue')}
                  />
                </div>
              </div>
            ) : (
              
              <>
                <h2 className="text-lg font-semibold text-foreground mb-4">{t('description')}</h2>
                <RichText className="text-secondary" value={issue.description || t('noDescriptionProvided')} />
              </>
            )}
          </div>

          {/* Quick Actions - only show when not editing */}
          {!isEditing && (
            
            <div className="bg-surface rounded-xl shadow-sm p-6">
              <h2 className="text-lg font-semibold text-foreground mb-4">{t('actions')}</h2>
              <div className="flex flex-wrap gap-2">
                {canEscalate && currentStatus !== 'closed' && currentStatus !== 'resolved' && (
                  
                  <Button size="sm" variant="outline" onClick={handleEscalation} disabled={escalation.isPending}>
                    <AlertTriangle className="h-4 w-4 me-2" />{' '}{t('escalateIssue')}
                  </Button>
                )}
                {currentStatus === 'new' && (
                  
                  <>
                    <Button size="sm" onClick={() => setShowAssignModal(true)} disabled={assignIssue.isPending}>
                      <User className="h-4 w-4 me-2" />
                      {t('assign')}
                    </Button>
                    <Button size="sm" onClick={() => handleStatusChange('in_progress')} disabled={changeStatus.isPending}>
                      <Play className="h-4 w-4 me-2" />
                      {t('startWorking')}
                    </Button>
                  </>
                )}
                {currentStatus === 'assigned' && (
                  
                  <Button size="sm" onClick={() => handleStatusChange('in_progress')} disabled={changeStatus.isPending}>
                    <Play className="h-4 w-4 me-2" />
                    {t('startWorking')}
                  </Button>
                )}
                {currentStatus === 'in_progress' && (
                  
                  <>
                    <Button size="sm" variant="outline" onClick={() => handleStatusChange('pending')} disabled={changeStatus.isPending}>
                      <Pause className="h-4 w-4 me-2" />
                      {t('putOnHold')}
                    </Button>
                    {canResolve &&  <Button size="sm" onClick={() => handleStatusChange('resolved')} disabled={changeStatus.isPending}>
                      <CheckCircle className="h-4 w-4 me-2" />
                      {t('resolve')}
                    </Button>}
                  </>
                )}
                {currentStatus === 'pending' && (
                  
                  <Button size="sm" onClick={() => handleStatusChange('in_progress')} disabled={changeStatus.isPending}>
                    <Play className="h-4 w-4 me-2" />
                    {t('resume')}
                  </Button>
                )}
                {currentStatus === 'resolved' && (
                  
                  <>
                    <Button size="sm" onClick={() => handleStatusChange('closed')} disabled={changeStatus.isPending}>
                      <CheckCircle className="h-4 w-4 me-2" />
                      {t('close')}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => handleStatusChange('in_progress')} disabled={changeStatus.isPending}>
                      <XCircle className="h-4 w-4 me-2" />
                      {t('reopen')}
                    </Button>
                  </>
                )}
                {currentStatus !== 'closed' && currentStatus !== 'resolved' && (
                  
                  <Button size="sm" variant="outline" onClick={() => handleStatusChange('closed')} disabled={changeStatus.isPending}>
                    <XCircle className="h-4 w-4 me-2" />
                    {t('close')}
                  </Button>
                )}
              </div>
            </div>
          )}

          {escalation.isSuccess &&  <p role="status" className="text-sm text-success">{t('escalationRecordedTheIssueTimelineShows')}</p>}
          <ImportedHistory recordType="issues" id={issue.id} />
          <div id="issue-attachments" tabIndex={-1}><RecordAttachments entityType="issue" id={issue.id} /></div>
          <section className="bg-surface rounded-xl shadow-sm p-6" aria-label={t('issueTimeline')}>
            <h2 className="text-lg font-semibold text-foreground">{t('issueTimeline')}</h2>
            {Boolean(issue.escalation_level) &&  <p className="mt-2 text-sm text-warning">{t('escalationLevelEscalationlevel', { escalationLevel: issue.escalation_level ?? '' })}</p>}
            {history.isError &&  <p role="alert">{t('couldNotLoadTheIssueTimeline')}</p>}
            <ol className="mt-3 space-y-3">
              {history.data?.map(entry =>  <li key={entry.id} className="border-s-2 border-border ps-3">
                <RichText className="text-sm text-foreground" value={entry.reason || (entry.from_status ? t('statusChangedTo', { status: statusLabels[entry.to_status] ?? entry.to_status }) : t('issueCreated'))} />
                <p className="text-xs text-muted">{entry.changed_by_name ?? t('system')} · {formatDate(entry.created_at)}</p>
              </li>)}
            </ol>
          </section>

          {/* Activity / Comments */}
          <div className="bg-surface rounded-xl shadow-sm p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">{t('activity')}</h2>

            {/* Add Comment */}
            {canWriteInternal && (<form onSubmit={handleSubmitComment} className="mb-6">
              <div className="flex space-x-3">
                <div className="flex-1">
                  <textarea
                    value={newComment}
                    onChange={(e) => setNewComment(e.target.value)}
                    placeholder={t('addAComment')}
                    rows={3}
                    className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary resize-none"
                  />
                  <div className="mt-2 flex justify-between items-center">
                    {canWriteInternal &&  <a href="#issue-attachments" aria-label={t('goToIssueAttachments')} className="text-muted hover:text-secondary"><Paperclip className="h-5 w-5" /></a>}
                    {canWriteInternal &&  <label className="me-auto inline-flex items-center gap-2 text-sm text-secondary">
                      <input type="checkbox" checked={internalNote} onChange={e=>setInternalNote(e.target.checked)} />{' '}{t('internalNote')}
                    </label>}
                    <Button type="submit" size="sm" disabled={!newComment.trim() || addComment.isPending}>
                      <Send className="h-4 w-4 me-2" />
                      {addComment.isPending ? t('sending') : t('send')}
                    </Button>
                  </div>
                </div>
              </div>
            </form>)}

            {/* Comments List */}
            <div className="space-y-4">
              {commentsLoading ? (
                
                <div className="flex items-center justify-center py-4">
                  <Loader2 className="h-5 w-5 animate-spin text-muted" />
                  <span className="ms-2 text-sm text-muted">{t('loadingComments')}</span>
                </div>
              ) : comments.length > 0 ? (
                comments.map((comment: IssueComment) => (
                  
                  <div key={comment.id} className="flex space-x-3">
                    <div className="flex-shrink-0 mt-1">
                      <MessageSquare className="h-4 w-4 text-primary" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between">
                        <p className="text-sm font-medium text-foreground">
                          {comment.user_name || t('unknownUser')}
                        </p>
                        <p className="text-xs text-muted">
                          {formatRelativeTime(comment.created_at)}
                        </p>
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
        </div>

        {/* Sidebar */}
        <div className="space-y-6">
          {/* Details Card */}
          <div className="bg-surface rounded-xl shadow-sm p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">{t('details')}</h2>
            {isEditing ? (
              
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-secondary mb-1">{t('priority')}</label>
                  <select
                    disabled={savingEdit}
                    value={editForm.priority}
                    onChange={(e) => setEditForm({ ...editForm, priority: e.target.value as 'critical' | 'high' | 'medium' | 'low' })}
                    className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  >
                    <option value="critical">{t('critical')}</option>
                    <option value="high">{t('high')}</option>
                    <option value="medium">{t('medium')}</option>
                    <option value="low">{t('low')}</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-secondary mb-1">{t('severity')}</label>
                  <select
                    disabled={savingEdit}
                    value={editForm.severity}
                    onChange={(e) => setEditForm({ ...editForm, severity: e.target.value as '' | 'S1' | 'S2' | 'S3' | 'S4' })}
                    className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  >
                    <option value="">{t('selectSeverity')}</option>
                    <option value="S1">{t('s1Critical')}</option>
                    <option value="S2">{t('s2Major')}</option>
                    <option value="S3">{t('s3Minor')}</option>
                    <option value="S4">{t('s4Cosmetic')}</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-secondary mb-1">{t('assignedTo')}</label>
                  <select
                    disabled={savingEdit}
                    value={editForm.assignedTo}
                    onChange={(e) => setEditForm({ ...editForm, assignedTo: e.target.value })}
                    className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  >
                    <option value="">{t('unassigned')}</option>
                    {users.map((user: { id: string; name: string }) => (
                      
                      <option key={user.id} value={user.id}>{user.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-secondary mb-1">{t('assignmentGroup')}</label>
                  <select
                    disabled={savingEdit}
                    value={editForm.assignedGroup}
                    onChange={(e) => setEditForm({ ...editForm, assignedGroup: e.target.value })}
                    className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  >
                    <option value="">{t('noGroup')}</option>
                    {groups.map((group: { id: string; name: string }) => (
                      
                      <option key={group.id} value={group.id}>{group.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-secondary mb-1">{t('application')}</label>
                  <select
                    disabled={savingEdit}
                    value={editForm.applicationId}
                    onChange={(e) => setEditForm({ ...editForm, applicationId: e.target.value })}
                    className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  >
                    <option value="">{t('noApplication')}</option>
                    {applications.map((app: { id: string; name: string }) => (
                      
                      <option key={app.id} value={app.id}>{app.name}</option>
                    ))}
                  </select>
                </div>
              </div>
            ) : (
              
              <dl className="space-y-4">
                <div>
                  <dt className="text-sm font-medium text-muted">{t('assignedTo')}</dt>
                  <dd className="mt-1">
                    {issue.assignee_name ? (
                      
                      <div className="flex items-center">
                        <div className="h-8 w-8 rounded-full bg-surface-hover flex items-center justify-center text-sm font-medium text-secondary">
                          {issue.assignee_name.charAt(0)}
                        </div>
                        <div className="ms-2">
                          <p className="text-sm font-medium text-foreground">
                            {issue.assignee_name}
                          </p>
                          {issue.assignee_email && (
                            
                            <p className="text-xs text-muted">{issue.assignee_email}</p>
                          )}
                        </div>
                      </div>
                    ) : (
                      
                      <span className="text-sm text-muted italic">{t('unassigned')}</span>
                    )}
                  </dd>
                </div>

                <div>
                  <dt className="text-sm font-medium text-muted">{t('assignmentGroup')}</dt>
                  <dd className="mt-1 text-sm text-foreground">
                    {issue.assigned_group_name || '-'}
                  </dd>
                </div>

                {issue.reporter_name && (
                  
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('reporter')}</dt>
                    <dd className="mt-1">
                      <div className="flex items-center">
                        <div className="h-8 w-8 rounded-full bg-surface-hover flex items-center justify-center text-sm font-medium text-secondary">
                          {issue.reporter_name.charAt(0)}
                        </div>
                        <div className="ms-2">
                          <p className="text-sm font-medium text-foreground">
                            {issue.reporter_name}
                          </p>
                          {issue.reporter_email && (
                            
                            <p className="text-xs text-muted">{issue.reporter_email}</p>
                          )}
                        </div>
                      </div>
                    </dd>
                  </div>
                )}

                <div>
                  <dt className="text-sm font-medium text-muted">{t('application')}</dt>
                  <dd className="mt-1 text-sm text-foreground">
                    {issue.application_id && issue.application_name ? (
                      
                      <Link
                        href={`/applications/${issue.application_id}`}
                        className="text-primary hover:text-primary"
                      >
                        {issue.application_name}
                      </Link>
                    ) : (
                      '-'
                    )}
                  </dd>
                </div>

                <div className="border-t border-border pt-4">
                  <dt className="text-sm font-medium text-muted">{t('priority')}</dt>
                  <dd className="mt-1">
                    <span
                      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${priorityColor.bg} ${priorityColor.text}`}
                    >
                      {priorityColor.label}
                    </span>
                  </dd>
                </div>

                {issue.severity && (
                  
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('severity')}</dt>
                    <dd className="mt-1 text-sm text-foreground">{issue.severity}</dd>
                  </div>
                )}

                {issue.urgency && (
                  
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('urgency')}</dt>
                    <dd className="mt-1 text-sm text-foreground capitalize">{issue.urgency}</dd>
                  </div>
                )}

                {issue.impact && (
                  
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('impact')}</dt>
                    <dd className="mt-1 text-sm text-foreground capitalize">{issue.impact}</dd>
                  </div>
                )}

                {issue.sla_breached && (
                  
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('slaStatus')}</dt>
                    <dd className="mt-1 text-sm text-error font-medium">{t('breached')}</dd>
                  </div>
                )}
              </dl>
            )}
          </div>

          {/* Dates Card - only show when not editing */}
          {!isEditing && (
            
            <div className="bg-surface rounded-xl shadow-sm p-6">
              <h2 className="text-lg font-semibold text-foreground mb-4">{t('timeline')}</h2>
              <dl className="space-y-4">
                <div>
                  <dt className="text-sm font-medium text-muted">{t('created')}</dt>
                  <dd className="mt-1 text-sm text-foreground">{formatDate(issue.created_at)}</dd>
                </div>
                <div>
                  <dt className="text-sm font-medium text-muted">{t('lastUpdated')}</dt>
                  <dd className="mt-1 text-sm text-foreground">{formatDate(issue.updated_at)}</dd>
                </div>
                {issue.first_response_at && (
                  
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('firstResponse')}</dt>
                    <dd className="mt-1 text-sm text-foreground">{formatDate(issue.first_response_at)}</dd>
                  </div>
                )}
                <SlaDueDates issue={issue} />
                {issue.sla_breached_at && (
                  
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('slaBreachedAt')}</dt>
                    <dd className="mt-1 text-sm text-error font-medium">
                      {formatDate(issue.sla_breached_at)}
                    </dd>
                  </div>
                )}
                {issue.resolved_at && (
                  
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('resolved')}</dt>
                    <dd className="mt-1 text-sm text-foreground">{formatDate(issue.resolved_at)}</dd>
                  </div>
                )}
                {issue.closed_at && (
                  
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('closed')}</dt>
                    <dd className="mt-1 text-sm text-foreground">{formatDate(issue.closed_at)}</dd>
                  </div>
                )}
              </dl>
            </div>
          )}

          {/* Linked Problem - only show when not editing */}
          {!isEditing && (
            
            <div className="bg-surface rounded-xl shadow-sm p-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-lg font-semibold text-foreground">{t('linkedProblem')}</h2>
                {!linkedProblem && (
                  
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setShowLinkProblemModal(true)}
                  >
                    <Link2 className="h-4 w-4 me-1" />
                    {t('link')}
                  </Button>
                )}
              </div>
              {linkedProblem ? (
                
                <div className="space-y-3">
                  <Link
                    href={`/problems/${linkedProblem.id}`}
                    className="block p-3 border border-border rounded-lg hover:bg-surface-hover"
                  >
                    <div className="flex items-start space-x-3">
                      <AlertTriangle className="h-5 w-5 text-warning mt-0.5" />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-primary hover:text-primary">
                          {linkedProblem.problem_number}
                        </p>
                        <p className="text-sm text-foreground truncate">{plainField(linkedProblem.title)}</p>
                        <div className="flex items-center space-x-2 mt-1">
                          <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                            linkedProblem.status === 'known_error' ? 'bg-primary-subtle text-primary' :
                            linkedProblem.status === 'resolved' ? 'bg-success-subtle text-success' :
                            'bg-warning-subtle text-warning'
                          }`}>
                            {linkedProblem.status.replace(/_/g, ' ')}
                          </span>
                          {linkedProblem.is_known_error && (
                            
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-primary-subtle text-primary">
                              {t('knownError')}
                            </span>
                          )}
                        </div>
                        {linkedProblem.workaround && (
                          
                          <p className="text-xs text-muted mt-2">
                            <span className="font-medium">{t('workaround')}</span> {linkedProblem.workaround.substring(0, 100)}...
                          </p>
                        )}
                      </div>
                    </div>
                  </Link>
                  <div className="flex items-center justify-between text-xs text-muted">
                    <span>
                      {t('relationshipValue', { value: linkedProblem.relationship_type?.replace(/_/g, ' ') || t('causedBy') })}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={handleUnlinkFromProblem}
                      disabled={unlinkFromProblem.isPending}
                      className="text-error hover:text-error hover:bg-error-subtle"
                    >
                      <Unlink className="h-4 w-4 me-1" />
                      {t('unlink')}
                    </Button>
                  </div>
                </div>
              ) : (
                
                <div className="text-sm text-muted">
                  {t('noLinkedProblemLinkThisIssue')}
                </div>
              )}
            </div>
          )}

          {/* Knowledge Base Articles - only show when not editing */}
          {!isEditing && (
            
            <div className="bg-surface rounded-xl shadow-sm p-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-lg font-semibold text-foreground">{t('knowledgeBase')}</h2>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setShowLinkKBModal(true)}
                >
                  <Plus className="h-4 w-4 me-1" />
                  {t('link')}
                </Button>
              </div>
              {linkedKBArticles.length > 0 ? (
                
                <div className="space-y-3">
                  {linkedKBArticles.map((article: KBArticle) => (
                    
                    <Link
                      key={article.id}
                      href={`/knowledge-base/${article.id}`}
                      className="block p-3 border border-border rounded-lg hover:bg-surface-hover"
                    >
                      <div className="flex items-start space-x-3">
                        <BookOpen className="h-5 w-5 text-primary mt-0.5" />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-primary hover:text-primary">
                            {article.title}
                          </p>
                          {article.summary && (
                            
                            <p className="text-xs text-muted mt-1 line-clamp-2">{richTextPreview(article.summary)}</p>
                          )}
                          <div className="flex items-center space-x-2 mt-1">
                            <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                              article.type === 'troubleshooting' ? 'bg-warning-subtle text-warning' :
                              article.type === 'how_to' ? 'bg-success-subtle text-success' :
                              article.type === 'known_error' ? 'bg-primary-subtle text-primary' :
                              'bg-surface-hover text-foreground'
                            }`}>
                              {article.type.replace(/_/g, ' ')}
                            </span>
                          </div>
                        </div>
                      </div>
                    </Link>
                  ))}
                </div>
              ) : (
                
                <div className="text-sm text-muted">
                  {t('noLinkedArticlesLinkKbArticles')}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Assignment Modal */}
      {showAssignModal && (
        
        <div className="fixed inset-0 z-50 overflow-y-auto">
          <div className="flex min-h-screen items-center justify-center p-4">
            <div className="fixed inset-0 bg-black bg-opacity-30" onClick={() => setShowAssignModal(false)} />
            <div className="relative bg-surface rounded-xl shadow-sm-xl max-w-md w-full p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-semibold text-foreground">{t('assignIssue')}</h3>
                <button
                  onClick={() => setShowAssignModal(false)}
                  className="text-muted hover:text-muted"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <p className="text-sm text-muted mb-4">{t('selectAUserToAssignThis')}</p>
              <div className="max-h-64 overflow-y-auto space-y-2">
                {users.map((user: { id: string; name: string; email: string }) => (
                  
                  <button
                    key={user.id}
                    onClick={() => handleAssign(user.id)}
                    disabled={assignIssue.isPending}
                    className="w-full flex items-center p-3 rounded-lg hover:bg-surface-hover border border-border text-start"
                  >
                    <div className="h-8 w-8 rounded-full bg-primary-subtle flex items-center justify-center text-primary text-sm font-medium">
                      {user.name.charAt(0)}
                    </div>
                    <div className="ms-3">
                      <p className="text-sm font-medium text-foreground">{user.name}</p>
                      <p className="text-xs text-muted">{user.email}</p>
                    </div>
                  </button>
                ))}
                {users.length === 0 && (
                  
                  <p className="text-sm text-muted text-center py-4">{t('noUsersAvailable')}</p>
                )}
              </div>
              <div className="mt-4 flex justify-end">
                <Button variant="outline" onClick={() => setShowAssignModal(false)}>
                  {t('cancel')}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Link Problem Modal */}
      {showLinkProblemModal && (
        
        <div className="fixed inset-0 z-50 overflow-y-auto">
          <div className="flex min-h-screen items-center justify-center p-4">
            <div className="fixed inset-0 bg-black bg-opacity-30" onClick={() => setShowLinkProblemModal(false)} />
            <div className="relative bg-surface rounded-xl shadow-sm-xl max-w-lg w-full p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-semibold text-foreground">{t('linkToProblem')}</h3>
                <button
                  onClick={() => setShowLinkProblemModal(false)}
                  className="text-muted hover:text-muted"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <p className="text-sm text-muted mb-4">
                {t('linkThisIssueToAnExisting')}
              </p>

              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-secondary mb-1">
                    {t('selectProblem')}
                  </label>
                  <select
                    value={selectedProblemId}
                    onChange={(e) => setSelectedProblemId(e.target.value)}
                    className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  >
                    <option value="">{t('chooseAProblem')}</option>
                    {problems.map((problem: { id: string; problem_number: string; title: string; status: string }) => (
                      
                      <option key={problem.id} value={problem.id}>
                        {problem.problem_number} - {plainField(problem.title)} ({problem.status})
                      </option>
                    ))}
                  </select>
                  {problems.length === 0 && (
                    
                    <p className="mt-1 text-xs text-muted">
                      {t('noProblemsFound')}{' '}<Link href="/problems/new" className="text-primary hover:text-primary">{t('createANewProblem')}</Link>
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-sm font-medium text-secondary mb-1">
                    {t('relationshipType')}
                  </label>
                  <select
                    value={linkRelationshipType}
                    onChange={(e) => setLinkRelationshipType(e.target.value)}
                    className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  >
                    <option value="caused_by">{t('causedByThisIssueIsA')}</option>
                    <option value="related_to">{t('relatedToThisIssueIsRelated')}</option>
                    <option value="duplicate_of">{t('duplicateOfThisIssueIsA')}</option>
                  </select>
                </div>
              </div>

              <div className="mt-6 flex justify-end space-x-3">
                <Button variant="outline" onClick={() => setShowLinkProblemModal(false)}>
                  {t('cancel')}
                </Button>
                <Button
                  onClick={handleLinkToProblem}
                  disabled={!selectedProblemId || linkToProblem.isPending}
                >
                  {linkToProblem.isPending ? (
                    
                    <>
                      <Loader2 className="h-4 w-4 me-2 animate-spin" />
                      {t('linking')}
                    </>
                  ) : (
                    
                    <>
                      <Link2 className="h-4 w-4 me-2" />
                      {t('linkToProblem')}
                    </>
                  )}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Link KB Article Modal */}
      {showLinkKBModal && (
        
        <div className="fixed inset-0 z-50 overflow-y-auto">
          <div className="flex min-h-screen items-center justify-center p-4">
            <div className="fixed inset-0 bg-black bg-opacity-30" onClick={() => setShowLinkKBModal(false)} />
            <div className="relative bg-surface rounded-xl shadow-sm-xl max-w-lg w-full p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-semibold text-foreground">{t('linkKnowledgeBaseArticle')}</h3>
                <button
                  onClick={() => setShowLinkKBModal(false)}
                  className="text-muted hover:text-muted"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <p className="text-sm text-muted mb-4">
                {t('linkAPublishedKbArticleTo')}
              </p>

              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-secondary mb-1">
                    {t('selectArticle')}
                  </label>
                  <select
                    value={selectedKBArticleId}
                    onChange={(e) => setSelectedKBArticleId(e.target.value)}
                    className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  >
                    <option value="">{t('chooseAnArticle')}</option>
                    {allKBArticles
                      .filter((article: KBArticle) => !linkedKBArticles.some((linked: KBArticle) => linked.id === article.id))
                      .map((article: KBArticle) => (
                        
                        <option key={article.id} value={article.id}>
                          {article.title} ({article.type.replace(/_/g, ' ')})
                        </option>
                      ))}
                  </select>
                  {allKBArticles.length === 0 && (
                    
                    <p className="mt-1 text-xs text-muted">
                      {t('noPublishedArticlesFound')}{' '}<Link href="/knowledge-base/new" className="text-primary hover:text-primary">{t('createANewArticle')}</Link>
                    </p>
                  )}
                </div>
              </div>

              <div className="mt-6 flex justify-end space-x-3">
                <Button variant="outline" onClick={() => setShowLinkKBModal(false)}>
                  {t('cancel')}
                </Button>
                <Button
                  onClick={handleLinkKBArticle}
                  disabled={!selectedKBArticleId || linkKBArticle.isPending}
                >
                  {linkKBArticle.isPending ? (
                    
                    <>
                      <Loader2 className="h-4 w-4 me-2 animate-spin" />
                      {t('linking')}
                    </>
                  ) : (
                    
                    <>
                      <BookOpen className="h-4 w-4 me-2" />
                      {t('linkArticle')}
                    </>
                  )}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
