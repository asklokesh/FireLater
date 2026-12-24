'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { plainField } from '@/lib/rich-text';

import { usePermission } from '@/stores/auth';
import { ProblemWorklog } from '@/components/problem-worklog';
import { RichText } from '@/components/ui/rich-text';
import { richTextForEdit, richTextPreview } from '@/lib/rich-text';

import { RecordBreadcrumb } from '@/components/layout/workspace-breadcrumbs';

import { useMemo, useState } from 'react';
import { isAxiosError } from 'axios';
import { mergeDraftFields } from '@/lib/edit-draft';
import { problemFields, problemChanges, makeProblemLabels, type ProblemField } from './problem-edit';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  Edit,
  Clock,
  User,
  AlertTriangle,
  MessageSquare,
  Send,
  MoreHorizontal,
  CheckCircle,
  XCircle,
  Loader2,
  X,
  Lightbulb,
  FileSearch,
  Link2,
  Plus,
  Timer,
  Save,
  BookOpen,
  Search,
  Trash2,
  GitBranch,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  useProblem,
  useChangeProblemStatus,
  useAddProblemComment,
  useProblemComments,
  useAssignProblem,
  useUsers,
  useProblemLinkedIssues,
  useLinkIssueToProblem,
  useUnlinkIssueFromProblem,
  useProblemHistory,
  useConvertToKnownError,
  useUpdateProblem,
  useIssues,
  useApplications,
  useGroups,
  useKBArticlesForProblem,
  useKBArticles,
  useLinkKBArticle,
  type Problem,
  ProblemComment,
  LinkedIssue,
  KBArticle,
} from '@/hooks/useApi';

// RCA Data Types
interface FiveWhyEntry {
  why: string;
  answer: string;
}

interface FishboneDiagram {
  people?: string[];
  process?: string[];
  equipment?: string[];
  materials?: string[];
  environment?: string[];
  management?: string[];
}

interface RcaData {
  fiveWhys?: FiveWhyEntry[];
  fishbone?: FishboneDiagram;
  summary?: string;
  analysisDate?: string;
  analyzedBy?: string;
}

const makeFishboneCategories = (t: Translator) => [
  { key: 'people', label: t('people'), color: 'bg-primary-subtle text-primary border-blue-300' },
  { key: 'process', label: t('process'), color: 'bg-success-subtle text-success border-green-300' },
  { key: 'equipment', label: t('equipment'), color: 'bg-warning-subtle text-warning border-yellow-300' },
  { key: 'materials', label: t('materials'), color: 'bg-warning-subtle text-warning border-orange-300' },
  { key: 'environment', label: t('environment'), color: 'bg-primary-subtle text-primary border-purple-300' },
  { key: 'management', label: t('management'), color: 'bg-error-subtle text-error border-red-300' },
] as const;

const statusColors: Record<string, { bg: string; text: string }> = {
  new: { bg: 'bg-primary-subtle', text: 'text-primary' },
  assigned: { bg: 'bg-primary-subtle', text: 'text-primary' },
  investigating: { bg: 'bg-warning-subtle', text: 'text-warning' },
  root_cause_identified: { bg: 'bg-warning-subtle', text: 'text-warning' },
  known_error: { bg: 'bg-primary-subtle', text: 'text-primary' },
  resolved: { bg: 'bg-success-subtle', text: 'text-success' },
  closed: { bg: 'bg-background', text: 'text-foreground' },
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
  investigating: t('investigating'),
  root_cause_identified: t('rootCauseIdentified'),
  known_error: t('knownError'),
  resolved: t('resolved'),
  closed: t('closed'),
});

export default function ProblemDetailPage() {
  const locale = useLocale();
  const t = useTranslations('problems.detail');
  const fieldNames = useTranslations('problems.fields');
  const FISHBONE_CATEGORIES = useMemo(() => makeFishboneCategories(t), [t]);
  const priorityColors = useMemo(() => makePriorityColors(t), [t]);
  const statusLabels = useMemo(() => makeStatusLabels(t), [t]);
  const params = useParams();
  const router = useRouter();
  const [newComment, setNewComment] = useState('');
  const [internalNote, setInternalNote] = useState(false);
  const canWriteInternal = usePermission('problems:update');
  const [error, setError] = useState<string | null>(null);
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [showLinkIssueModal, setShowLinkIssueModal] = useState(false);
  const [showRootCauseModal, setShowRootCauseModal] = useState(false);
  const [showWorkaroundModal, setShowWorkaroundModal] = useState(false);
  const [rootCause, setRootCause] = useState('');
  const [workaround, setWorkaround] = useState('');
  const [activeTab, setActiveTab] = useState<'comments' | 'issues' | 'history' | 'kb' | 'rca' | 'worklog'>('comments');
  const [isEditing, setIsEditing] = useState(false);
  const [showLinkKBModal, setShowLinkKBModal] = useState(false);
  const [selectedKBArticleId, setSelectedKBArticleId] = useState('');

  // RCA Tools State
  const [draftWhys, setFiveWhys] = useState<FiveWhyEntry[] | null>(null);
  const [draftFishbone, setFishbone] = useState<FishboneDiagram | null>(null);
  const [draftSummary, setRcaSummary] = useState<string | null>(null);
  const [rcaSaving, setRcaSaving] = useState(false);
  const [rcaSaveSuccess, setRcaSaveSuccess] = useState<string | null>(null);
  const [newCauseInputs, setNewCauseInputs] = useState<Record<string, string>>({
    people: '',
    process: '',
    equipment: '',
    materials: '',
    environment: '',
    management: '',
  });

  const problemId = params.id as string;
  const { data: problem, isLoading, error: fetchError, refetch } = useProblem(problemId);
  const { data: commentsData, isLoading: commentsLoading } = useProblemComments(problemId);
  const { data: linkedIssuesData, isLoading: issuesLoading } = useProblemLinkedIssues(problemId);
  const { data: historyData } = useProblemHistory(problemId);
  const { data: usersData } = useUsers({ limit: 100 });
  const { data: issuesData } = useIssues({ limit: 100 });
  const { data: applicationsData } = useApplications();
  const { data: groupsData } = useGroups();
  const { data: linkedKBArticlesData } = useKBArticlesForProblem(problemId);
  const { data: allKBArticlesData } = useKBArticles({ status: 'published', limit: 100 });

  const changeStatus = useChangeProblemStatus();
  const addComment = useAddProblemComment();
  const assignProblem = useAssignProblem();
  const linkIssue = useLinkIssueToProblem();
  const unlinkIssue = useUnlinkIssueFromProblem();
  const convertToKnownError = useConvertToKnownError();
  const updateProblem = useUpdateProblem();
  const linkKBArticle = useLinkKBArticle();

  const comments = commentsData?.data ?? commentsData ?? [];
  const linkedIssues = linkedIssuesData?.data ?? linkedIssuesData ?? [];
  const history = historyData?.data ?? historyData ?? [];
  const users = usersData?.data ?? [];
  const allIssues = issuesData?.data ?? [];
  const applications = applicationsData?.data ?? [];
  const groups = groupsData?.data ?? [];
  const linkedKBArticles: KBArticle[] = linkedKBArticlesData?.data ?? [];
  const allKBArticles: KBArticle[] = allKBArticlesData?.data ?? [];

  const savedRca = problem?.rca_data as RcaData | undefined;
  const fiveWhys = draftWhys ?? Array.from({ length: 5 }, (_, index) => savedRca?.fiveWhys?.[index] ?? { why: '', answer: '' });
  const fishbone: FishboneDiagram = draftFishbone ?? {
    people: [], process: [], equipment: [], materials: [], environment: [], management: [], ...savedRca?.fishbone,
  };
  const rcaSummary = draftSummary ?? savedRca?.summary ?? '';

  const [editForm, setEditForm] = useState(() => problemFields());
  const [editBase, setEditBase] = useState<Problem | null>(null);
  const [conflicts, setConflicts] = useState<ProblemField[]>([]);
  const [savingEdit, setSavingEdit] = useState(false);
  const handleStartEditing = () => {
    if (!problem) return;
    setEditBase(problem);
    setEditForm(problemFields(problem));
    setConflicts([]);
    setError(null);
    setIsEditing(true);
  };

  const handleCancelEdit = () => {
    setIsEditing(false);
    setEditBase(null);
    setConflicts([]);
    setError(null);
  };

  const handleSaveEdit = async () => {
    if (!editBase || conflicts.length || savingEdit) return;
    const patch = problemChanges(editBase, editForm);
    if (!patch) { handleCancelEdit(); return; }
    setSavingEdit(true);
    setError(null);
    try {
      await updateProblem.mutateAsync({ id: problemId, data: patch });
      handleCancelEdit();
    } catch (err) {
      if (!isAxiosError(err) || err.response?.status !== 409) {
        setError(err instanceof Error ? err.message : t('failedToUpdateProblem'));
        return;
      }
      try {
        const {data: latest} = await refetch({throwOnError: true});
        if (!latest || latest.id !== editBase.id) throw new Error();
        const merged = mergeDraftFields(problemFields(editBase), editForm, problemFields(latest));
        setEditBase(latest);
        setEditForm(merged.values);
        setConflicts(merged.conflicts);
        if (!merged.conflicts.length) setError(t('theProblemChangedReviewTheCurrent'));
      } catch {
        setError(t('couldNotLoadTheLatestProblem'));
      }
    } finally {
      setSavingEdit(false);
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
    if (!canWriteInternal || !newComment.trim()) return;
    setError(null);

    try {
      await addComment.mutateAsync({ id: problemId, content: newComment, ...(canWriteInternal && internalNote ? { isInternal: true } : {}) });
      setNewComment('');
      setInternalNote(false);
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToAddComment');
      setError(message);
    }
  };

  const handleStatusChange = async (newStatus: string) => {
    setError(null);
    try {
      await changeStatus.mutateAsync({ id: problemId, status: newStatus });
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToUpdateStatus');
      setError(message);
    }
  };

  const handleAssign = async (userId: string) => {
    setError(null);
    try {
      await assignProblem.mutateAsync({ id: problemId, assigneeId: userId });
      setShowAssignModal(false);
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToAssignProblem');
      setError(message);
    }
  };

  const handleLinkIssue = async (issueId: string) => {
    setError(null);
    try {
      await linkIssue.mutateAsync({ issueId, problemId, relationshipType: 'caused_by' });
      setShowLinkIssueModal(false);
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToLinkIssue');
      setError(message);
    }
  };

  const handleUnlinkIssue = async (issueId: string) => {
    setError(null);
    try {
      await unlinkIssue.mutateAsync(issueId);
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToUnlinkIssue');
      setError(message);
    }
  };

  const handleConvertToKnownError = async () => {
    setError(null);
    try {
      await convertToKnownError.mutateAsync(problemId);
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToConvertToKnownError');
      setError(message);
    }
  };

  const [textBase, setTextBase] = useState<string | null>(null);
  const [textConflict, setTextConflict] = useState(false);
  const [textMessage, setTextMessage] = useState('');
  const [savingText, setSavingText] = useState(false);
  function openText(field: 'rootCause' | 'workaround') {
    const stored = (field === 'rootCause' ? problem?.root_cause : problem?.workaround) ?? null;
    setTextBase(stored);
    setTextConflict(false);
    setTextMessage('');
    if (field === 'rootCause') { setRootCause(richTextForEdit(stored)); setShowRootCauseModal(true); }
    else { setWorkaround(richTextForEdit(stored)); setShowWorkaroundModal(true); }
  }
  async function saveText(field: 'rootCause' | 'workaround') {
    if (!problem || savingText || textConflict) return;
    setTextMessage('');
    setSavingText(true);
    const isRootCause = field === 'rootCause';
    const value = isRootCause ? rootCause : workaround;
    const close = isRootCause ? setShowRootCauseModal : setShowWorkaroundModal;
    try {
      if (value !== richTextForEdit(textBase)) {
        await updateProblem.mutateAsync({ id: problemId, data: { [field]:value, expectedFields: { [field]:textBase } } });
      }
      close(false);
      if (isRootCause && problem.status === 'investigating') await handleStatusChange('root_cause_identified');
    } catch (err) {
      if (!isAxiosError(err) || err.response?.status !== 409) {
        setTextMessage(err instanceof Error ? err.message : t('theProblemCouldNotBeSaved'));
        return;
      }
      try {
        const { data: latest } = await refetch({ throwOnError: true });
        if (!latest || latest.id !== problem.id) throw new Error();
        setTextBase((isRootCause ? latest.root_cause : latest.workaround) ?? null);
        setTextConflict(true);
      } catch { setTextMessage(t('couldNotLoadTheLatestProblem2')); }
    } finally { setSavingText(false); }
  }
  const textReview = textConflict ?  <div role="alert" className="space-y-2 rounded-lg bg-warning-subtle p-3">
    <p>{t('thisFieldChangedReviewTheLatest')}</p>
    <p className="max-h-28 overflow-auto whitespace-pre-wrap">{richTextForEdit(textBase) || t('none')}</p>
    <Button variant="outline" onClick={() => setTextConflict(false)}>{t('keepMyEdit')}</Button>
    <Button variant="outline" onClick={() => { setTextConflict(false); setShowRootCauseModal(false); setShowWorkaroundModal(false); }}>{t('useLatestValue')}</Button>
  </div> : textMessage ?  <p role="alert" className="text-error">{textMessage}</p> : null;
  const handleLinkKBArticle = async () => {
    if (!selectedKBArticleId) return;
    setError(null);
    try {
      await linkKBArticle.mutateAsync({
        id: selectedKBArticleId,
        problemId,
      });
      setShowLinkKBModal(false);
      setSelectedKBArticleId('');
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToLinkKbArticle');
      setError(message);
    }
  };

  // RCA Tools Handlers
  type AnalysisField = 'fiveWhys' | 'fishbone' | 'summary';
  const [rcaBase, setRcaBase] = useState<Partial<Record<AnalysisField, unknown>>>({});
  const [analysisConflict, setAnalysisConflict] = useState<Partial<Record<AnalysisField, unknown>> | null>(null);
  function beginAnalysis(field: AnalysisField) {
    setRcaBase(base => Object.hasOwn(base,field) ? base : { ...base, [field]: savedRca?.[field] ?? null });
  }
  function clearAnalysis(keys: AnalysisField[]) {
    if (keys.includes('fiveWhys')) setFiveWhys(null);
    if (keys.includes('fishbone')) setFishbone(null);
    if (keys.includes('summary')) setRcaSummary(null);
    setRcaBase(base => Object.fromEntries(Object.entries(base).filter(([key]) => !keys.includes(key as AnalysisField))));
  }

  const handleFiveWhyChange = (index: number, field: 'why' | 'answer', value: string) => {
    if (rcaSaving) return;
    beginAnalysis('fiveWhys');
    const updated = [...fiveWhys];
    updated[index] = { ...updated[index], [field]: value };
    setFiveWhys(updated);
  };

  const handleAddCause = (category: keyof FishboneDiagram) => {
    const cause = newCauseInputs[category]?.trim();
    if (!cause) return;
    if (rcaSaving) return;
    beginAnalysis('fishbone');
    setFishbone({
      ...fishbone,
      [category]: [...(fishbone[category] || []), cause],
    });
    setNewCauseInputs(prev => ({ ...prev, [category]: '' }));
  };

  const handleRemoveCause = (category: keyof FishboneDiagram, index: number) => {
    if (rcaSaving) return;
    beginAnalysis('fishbone');
    setFishbone({
      ...fishbone,
      [category]: (fishbone[category] || []).filter((_, i) => i !== index),
    });
  };

  const handleSaveRcaData = async (section: 'fiveWhys' | 'fishbone' | 'all') => {
    if (rcaSaving || analysisConflict) return;
    const keys = (Object.keys(rcaBase) as AnalysisField[]).filter(key => section === 'all' || section === key);
    if (!keys.length) return;
    const pending = { fiveWhys: fiveWhys.filter(w => w.why || w.answer), fishbone, summary: rcaSummary };
    setRcaSaving(true);
    setRcaSaveSuccess(null);
    setError(null);
    try {
      const rcaPatch = { ...Object.fromEntries(keys.map(key => [key, pending[key]])), analysisDate: new Date().toISOString() };
      const expectedRca = Object.fromEntries(keys.map(key => [key, rcaBase[key]]));
      await updateProblem.mutateAsync({ id: problemId, data: { rcaPatch, expectedRca } });
      clearAnalysis(keys);
      setRcaSaveSuccess(section === 'all' ? t('allRcaDataSavedSuccessfully') :
        section === 'fiveWhys' ? t('n5WhysAnalysisSaved') : t('fishboneDiagramSaved'));

      // Clear success message after 3 seconds
      setTimeout(() => setRcaSaveSuccess(null), 3000);
    } catch (err) {
      if (isAxiosError(err) && err.response?.status === 409) {
        try {
          const { data: latest } = await refetch({ throwOnError: true });
          if (!latest || latest.id !== problem?.id) throw new Error();
          const remote = latest.rca_data;
          const changedKeys = keys.filter(key => JSON.stringify(remote?.[key] ?? null) !== JSON.stringify(rcaBase[key]));
          if (changedKeys.length) setAnalysisConflict(Object.fromEntries(changedKeys.map(key => [key, remote?.[key] ?? null])));
          else setError(t('theProblemChangedSaveTheAnalysis'));
        } catch { setError(t('couldNotLoadTheLatestAnalysis')); }
        return;
      }
      const message = err instanceof Error ? err.message : t('failedToSaveRcaData');
      setError(message);
    } finally {
      setRcaSaving(false);
    }
  };

  if (isLoading) {
    return (
      
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!problem || (fetchError && !isEditing && !showRootCauseModal && !showWorkaroundModal && !Object.keys(rcaBase).length)) {
    return (
      
      <div className="flex flex-col items-center justify-center h-64">
        <AlertTriangle className="h-12 w-12 text-error mb-4" />
        <h2 className="text-xl font-semibold text-foreground mb-2">{t('problemNotFound')}</h2>
        <p className="text-muted mb-4">{t('theProblemYoureLookingForDoesnt')}</p>
        <Button onClick={() => router.push('/problems')}>{t('backToProblems')}</Button>
      </div>
    );
  }

  const currentStatus = problem.status || 'new';
  const currentPriority = problem.priority || 'medium';
  const statusColor = statusColors[currentStatus] || statusColors.new;
  const priorityColor = priorityColors[currentPriority] || priorityColors.medium;

  return (
    
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center space-x-4">
          <button
            onClick={() => router.back()}
            className="p-2 hover:bg-background rounded-md"
          >
            <ArrowLeft className="h-5 w-5 text-muted" />
          </button>
          <div>
            <div className="flex items-center space-x-3">
              <h1 className="text-2xl font-bold text-foreground"><RecordBreadcrumb name={problem.problem_number} />{problem.problem_number}</h1>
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
              {problem.is_known_error && (
                
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-primary-subtle text-primary">
                  <Lightbulb className="h-3 w-3 me-1" />
                  {t('kedb')}
                </span>
              )}
            </div>
            {isEditing ? (
              <Input
                disabled={savingEdit}
                value={editForm.title}
                onChange={(e) => setEditForm({ ...editForm, title: e.target.value })}
                className="mt-1 text-lg"
                placeholder={t('problemTitle')}
              />
            ) : (
              
              <p className="mt-1 text-lg text-secondary">{plainField(problem.title)}</p>
            )}
          </div>
        </div>
        <div className="flex items-center space-x-2">
          {isEditing ? (
            
            <>
              <Button variant="outline" onClick={handleCancelEdit} disabled={savingEdit || updateProblem.isPending}>
                <X className="h-4 w-4 me-2" />
                {t('cancel')}
              </Button>
              <Button onClick={handleSaveEdit} disabled={savingEdit || !!conflicts.length || updateProblem.isPending}>
                {updateProblem.isPending ? (
                  <Loader2 className="h-4 w-4 me-2 animate-spin" />
                ) : (
                  <Save className="h-4 w-4 me-2" />
                )}
                {t('save')}
              </Button>
            </>
          ) : (
            
            <>
              <Button variant="outline" onClick={handleStartEditing}>
                <Edit className="h-4 w-4 me-2" />
                {t('edit')}
              </Button>
              <Button variant="outline">
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </>
          )}
        </div>
      </div>

      {analysisConflict &&  <section role="alert" className="space-y-2 rounded-lg border border-warning p-4">
        <h2 className="font-semibold">{t('theSavedAnalysisChanged')}</h2>
        <p>{t('reviewTheLatestValuesBeforeSaving')}</p>
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap">{JSON.stringify(analysisConflict,null,2)}</pre>
        <Button variant="outline" onClick={() => { setRcaBase(base => ({...base,...analysisConflict})); setAnalysisConflict(null); }}>{t('keepMyAnalysis')}</Button>
        <Button variant="outline" onClick={() => { clearAnalysis(Object.keys(analysisConflict) as AnalysisField[]); setAnalysisConflict(null); }}>{t('useLatestAnalysis')}</Button>
      </section>}
      {editBase && conflicts.length > 0 &&  <section className="space-y-3 rounded-lg border border-warning p-4" role="alert">
        <h2 className="font-semibold">{t('chooseWhichChangesToSave')}</h2>
        {conflicts.map(key =>  <div key={key}>
          <p className="font-medium">{makeProblemLabels(fieldNames)[key]}</p>
          <p className="text-sm text-secondary">{t('latestSavedValue')}</p>
          <p className="max-h-32 overflow-auto whitespace-pre-wrap">{problemFields(editBase)[key] || t('none')}</p>
          <div className="mt-2 flex gap-2">
            <Button variant="outline" aria-label={t('keepMyField', { field: makeProblemLabels(fieldNames)[key].toLowerCase() })} onClick={() => setConflicts(keys => keys.filter(k => k !== key))}>{t('keepMyEdit')}</Button>
            <Button variant="outline" aria-label={t('useLatestField', { field: makeProblemLabels(fieldNames)[key].toLowerCase() })} onClick={() => { setEditForm(current => ({...current, [key]: problemFields(editBase)[key]})); setConflicts(keys => keys.filter(k => k !== key)); }}>{t('useLatestValue')}</Button>
          </div>
        </div>)}
      </section>}
      {error && (
        
        <div className="flex items-center gap-2 p-4 text-sm text-error bg-error-subtle rounded-md">
          <AlertTriangle className="h-4 w-4" />
          {error}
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
                disabled={savingEdit}
                value={editForm.description}
                onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
                rows={4}
                placeholder={t('describeTheProblem')}
              />
            ) : (
              <RichText className="text-secondary" value={problem.description || t('noDescriptionProvided')} />
            )}
          </div>

          {/* Root Cause & Workaround */}
          {!isEditing && (
            
            <div className="bg-surface rounded-xl shadow-sm p-6">
              <h2 className="text-lg font-semibold text-foreground mb-4">{t('rootCauseAnalysis')}</h2>
              <div className="space-y-4">
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label className="text-sm font-medium text-secondary">{t('rootCause')}</label>
                    <Button size="sm" variant="outline" onClick={() => openText('rootCause')}>
                      <Edit className="h-3 w-3 me-1" />
                      {problem.root_cause ? t('edit') : t('add')}
                    </Button>
                  </div>
                  {problem.root_cause ? (
                    <RichText className="text-sm text-secondary bg-surface-hover p-3 rounded" value={problem.root_cause} />
                  ) : (
                    
                    <p className="text-sm text-muted italic">{t('rootCauseNotYetIdentified')}</p>
                  )}
                </div>
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label className="text-sm font-medium text-secondary">{t('workaround')}</label>
                    <Button size="sm" variant="outline" onClick={() => openText('workaround')}>
                      <Edit className="h-3 w-3 me-1" />
                      {problem.workaround ? t('edit') : t('add')}
                    </Button>
                  </div>
                  {problem.workaround ? (
                    <RichText className="text-sm text-secondary bg-warning-subtle p-3 rounded border border-yellow-200" value={problem.workaround} />
                  ) : (
                    
                    <p className="text-sm text-muted italic">{t('noWorkaroundAvailable')}</p>
                  )}
                </div>
                {problem.resolution && (
                  
                  <div>
                    <label className="text-sm font-medium text-secondary mb-2 block">{t('resolution')}</label>
                    <RichText className="text-sm text-secondary bg-success-subtle p-3 rounded border border-green-200" value={problem.resolution} />
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Quick Actions */}
          {!isEditing && (
            
            <div className="bg-surface rounded-xl shadow-sm p-6">
              <h2 className="text-lg font-semibold text-foreground mb-4">{t('actions')}</h2>
              <div className="flex flex-wrap gap-2">
                {currentStatus === 'new' && (
                  
                  <>
                    <Button size="sm" onClick={() => setShowAssignModal(true)} disabled={assignProblem.isPending}>
                      <User className="h-4 w-4 me-2" />
                      {t('assign')}
                    </Button>
                    <Button size="sm" onClick={() => handleStatusChange('investigating')} disabled={changeStatus.isPending}>
                      <FileSearch className="h-4 w-4 me-2" />
                      {t('startInvestigation')}
                    </Button>
                  </>
                )}
                {currentStatus === 'assigned' && (
                  
                  <Button size="sm" onClick={() => handleStatusChange('investigating')} disabled={changeStatus.isPending}>
                    <FileSearch className="h-4 w-4 me-2" />
                    {t('startInvestigation')}
                  </Button>
                )}
                {currentStatus === 'investigating' && (
                  
                  <>
                    <Button size="sm" onClick={() => openText('rootCause')}>
                      <CheckCircle className="h-4 w-4 me-2" />
                      {t('documentRootCause')}
                    </Button>
                  </>
                )}
                {currentStatus === 'root_cause_identified' && (
                  
                  <>
                    <Button size="sm" onClick={handleConvertToKnownError} disabled={convertToKnownError.isPending}>
                      <Lightbulb className="h-4 w-4 me-2" />
                      {t('convertToKnownError')}
                    </Button>
                    <Button size="sm" onClick={() => handleStatusChange('resolved')} disabled={changeStatus.isPending}>
                      <CheckCircle className="h-4 w-4 me-2" />
                      {t('markResolved')}
                    </Button>
                  </>
                )}
                {currentStatus === 'known_error' && (
                  
                  <Button size="sm" onClick={() => handleStatusChange('resolved')} disabled={changeStatus.isPending}>
                    <CheckCircle className="h-4 w-4 me-2" />
                    {t('markResolved')}
                  </Button>
                )}
                {currentStatus === 'resolved' && (
                  
                  <>
                    <Button size="sm" onClick={() => handleStatusChange('closed')} disabled={changeStatus.isPending}>
                      <CheckCircle className="h-4 w-4 me-2" />
                      {t('close')}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => handleStatusChange('investigating')} disabled={changeStatus.isPending}>
                      <XCircle className="h-4 w-4 me-2" />
                      {t('reopen')}
                    </Button>
                  </>
                )}
                <Button size="sm" variant="outline" onClick={() => setShowLinkIssueModal(true)}>
                  <Link2 className="h-4 w-4 me-2" />
                  {t('linkIssue')}
                </Button>
              </div>
            </div>
          )}

          {/* Tabs: Comments, Linked Issues, History */}
          {!isEditing && (
            
            <div className="bg-surface rounded-xl shadow-sm">
              <div className="border-b border-border">
                <nav aria-label={t('problemActivity')} className="flex flex-wrap -mb-px">
                  <button
                    onClick={() => setActiveTab('comments')}
                    className={`px-6 py-3 text-sm font-medium border-b-2 ${
                      activeTab === 'comments'
                        ? 'border-blue-500 text-primary'
                        : 'border-transparent text-muted hover:text-secondary hover:border-border-strong'
                    }`}
                  >
                    <MessageSquare className="h-4 w-4 inline me-2" />
                    {t('comments')}
                  </button>
                  <button onClick={() => setActiveTab('worklog')}
                    aria-pressed={activeTab === 'worklog'}
                    className={`px-6 py-3 text-sm font-medium border-b-2 ${activeTab === 'worklog' ? 'border-primary text-primary' : 'border-transparent text-muted hover:text-secondary'}`}>
                    <Timer className="h-4 w-4 inline me-2" />{t('workLog')}
                  </button>
                  <button
                    onClick={() => setActiveTab('issues')}
                    className={`px-6 py-3 text-sm font-medium border-b-2 ${
                      activeTab === 'issues'
                        ? 'border-blue-500 text-primary'
                        : 'border-transparent text-muted hover:text-secondary hover:border-border-strong'
                    }`}
                  >
                    <Link2 className="h-4 w-4 inline me-2" />
                    {t('linkedIssuesCount', { count: linkedIssues.length })}
                  </button>
                  <button
                    onClick={() => setActiveTab('history')}
                    className={`px-6 py-3 text-sm font-medium border-b-2 ${
                      activeTab === 'history'
                        ? 'border-blue-500 text-primary'
                        : 'border-transparent text-muted hover:text-secondary hover:border-border-strong'
                    }`}
                  >
                    <Timer className="h-4 w-4 inline me-2" />
                    {t('history')}
                  </button>
                  <button
                    onClick={() => setActiveTab('kb')}
                    className={`px-6 py-3 text-sm font-medium border-b-2 ${
                      activeTab === 'kb'
                        ? 'border-blue-500 text-primary'
                        : 'border-transparent text-muted hover:text-secondary hover:border-border-strong'
                    }`}
                  >
                    <BookOpen className="h-4 w-4 inline me-2" />
                    {t('kbArticlesCount', { count: linkedKBArticles.length })}
                  </button>
                  <button
                    onClick={() => setActiveTab('rca')}
                    className={`px-6 py-3 text-sm font-medium border-b-2 ${
                      activeTab === 'rca'
                        ? 'border-blue-500 text-primary'
                        : 'border-transparent text-muted hover:text-secondary hover:border-border-strong'
                    }`}
                  >
                    <Search className="h-4 w-4 inline me-2" />
                    {t('rcaTools')}
                  </button>
                </nav>
              </div>

              <div className="p-6">
                {activeTab === 'comments' && (
                  
                  <>
                    {/* Add Comment */}
                    {canWriteInternal && (<form onSubmit={handleSubmitComment} className="mb-6">
                      <div className="flex space-x-3">
                        <div className="flex-1">
                          <textarea
                            value={newComment}
                            onChange={(e) => setNewComment(e.target.value)}
                            placeholder={t('addAComment')}
                            rows={3}
                            className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 resize-none"
                          />
                          <div className="mt-2 flex justify-end">
                            {canWriteInternal && (
                              
                              <label className="me-auto inline-flex items-center gap-2 text-sm text-secondary">
                                <input type="checkbox" checked={internalNote} onChange={e => setInternalNote(e.target.checked)} />{' '}{t('internalNote')}
                              </label>
                            )}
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
                        comments.map((comment: ProblemComment) => (
                          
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
                  </>
                )}

                {activeTab === 'worklog' && <ProblemWorklog problemId={problemId} canWrite={canWriteInternal} />}

                {activeTab === 'issues' && (
                  
                  <div className="space-y-4">
                    <div className="flex justify-between items-center">
                      <h3 className="text-sm font-medium text-secondary">{t('linkedIssues')}</h3>
                      <Button size="sm" variant="outline" onClick={() => setShowLinkIssueModal(true)}>
                        <Plus className="h-4 w-4 me-1" />
                        {t('linkIssue')}
                      </Button>
                    </div>
                    {issuesLoading ? (
                      
                      <div className="flex items-center justify-center py-4">
                        <Loader2 className="h-5 w-5 animate-spin text-muted" />
                      </div>
                    ) : linkedIssues.length > 0 ? (
                      
                      <div className="space-y-2">
                        {linkedIssues.map((linked: LinkedIssue) => (
                          
                          <div key={linked.id} className="flex items-center justify-between p-3 bg-surface-hover rounded-xl">
                            <div className="flex items-center space-x-3">
                              <AlertTriangle className="h-4 w-4 text-warning" />
                              <div>
                                <Link href={`/issues/${linked.issue_id}`} className="text-sm font-medium text-primary hover:text-primary">
                                  {linked.issue_number}
                                </Link>
                                <p className="text-xs text-secondary">{linked.issue_title}</p>
                              </div>
                            </div>
                            <div className="flex items-center space-x-2">
                              <span className="text-xs text-muted">{linked.relationship_type}</span>
                              <button
                                onClick={() => handleUnlinkIssue(linked.issue_id)}
                                className="text-muted hover:text-error"
                                disabled={unlinkIssue.isPending}
                              >
                                <X className="h-4 w-4" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      
                      <p className="text-sm text-muted">{t('noLinkedIssues')}</p>
                    )}
                  </div>
                )}

                {activeTab === 'history' && (
                  
                  <div className="space-y-4">
                    {history.length > 0 ? (
                      history.map((entry: { id: string; from_status: string; to_status: string; reason?: string; changed_by_name?: string; changed_at: string }) => (
                        
                        <div key={entry.id} className="flex space-x-3">
                          <div className="flex-shrink-0">
                            <Clock className="h-4 w-4 text-muted mt-1" />
                          </div>
                          <div className="flex-1">
                            <p className="text-sm text-foreground">
                              {t('statusChangedFrom')}{' '}
                              <span className="font-medium">{statusLabels[entry.from_status] || entry.from_status}</span>
                              {' '}{t('to')}{' '}
                              <span className="font-medium">{statusLabels[entry.to_status] || entry.to_status}</span>
                            </p>
                            {entry.reason && (
                              
                              <p className="text-xs text-secondary mt-1">{t('reasonValue', { value: richTextPreview(entry.reason) })}</p>
                            )}
                            <p className="text-xs text-muted mt-1">
                              {t('byChangedbynameValue', { changedByName: entry.changed_by_name || t('system'), value: formatRelativeTime(entry.changed_at) })}
                            </p>
                          </div>
                        </div>
                      ))
                    ) : (
                      
                      <p className="text-sm text-muted">{t('noHistoryAvailable')}</p>
                    )}
                  </div>
                )}

                {activeTab === 'kb' && (
                  
                  <div className="space-y-4">
                    <div className="flex justify-between items-center">
                      <h3 className="text-sm font-medium text-secondary">{t('knowledgeBaseArticles')}</h3>
                      <Button size="sm" variant="outline" onClick={() => setShowLinkKBModal(true)}>
                        <Plus className="h-4 w-4 me-1" />
                        {t('linkArticle')}
                      </Button>
                    </div>
                    {linkedKBArticles.length > 0 ? (
                      
                      <div className="space-y-3">
                        {linkedKBArticles.map((article: KBArticle) => (
                          
                          <Link
                            key={article.id}
                            href={`/knowledge-base/${article.id}`}
                            className="block p-3 border border-border rounded-xl hover:bg-surface-hover"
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
                                    'bg-background text-foreground'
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
                      
                      <p className="text-sm text-muted">{t('noLinkedKbArticlesLinkArticles')}</p>
                    )}
                  </div>
                )}

                {activeTab === 'rca' && (
                  
                  <div className="space-y-8">
                    {/* RCA Success/Error Feedback */}
                    {rcaSaveSuccess && (
                      
                      <div className="flex items-center gap-2 p-3 text-sm text-success bg-success-subtle rounded-md">
                        <CheckCircle className="h-4 w-4" />
                        {rcaSaveSuccess}
                      </div>
                    )}

                    {/* 5 Whys Section */}
                    <div className="space-y-4">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center space-x-2">
                          <Search className="h-5 w-5 text-primary" />
                          <h3 className="text-lg font-semibold text-foreground">{t('n5WhysAnalysis')}</h3>
                        </div>
                        <Button
                          size="sm"
                          onClick={() => handleSaveRcaData('fiveWhys')}
                          disabled={rcaSaving || !!analysisConflict || !Object.hasOwn(rcaBase, 'fiveWhys')}
                        >
                          {rcaSaving ? (
                            <Loader2 className="h-4 w-4 me-2 animate-spin" />
                          ) : (
                            <Save className="h-4 w-4 me-2" />
                          )}
                          {t('save5Whys')}
                        </Button>
                      </div>
                      <p className="text-sm text-muted">
                        {t('askWhyRepeatedlyToDrillDown')}
                      </p>
                      <div className="space-y-4">
                        {fiveWhys.map((entry, index) => (
                          
                          <div key={index} className="bg-surface-hover rounded-xl p-4 border border-border">
                            <div className="flex items-start space-x-3">
                              <div className="flex-shrink-0 w-8 h-8 rounded-full bg-primary text-white flex items-center justify-center text-sm font-bold">
                                {index + 1}
                              </div>
                              <div className="flex-1 space-y-3">
                                <div>
                                  <label className="block text-sm font-medium text-secondary mb-1">
                                    {t('whyQuestionValue', { value: index + 1 })}
                                  </label>
                                  <Input
                                    value={entry.why}
                                    onChange={(e) => handleFiveWhyChange(index, 'why', e.target.value)}
                                    placeholder={index === 0 ? t('whyDidThisProblemOccur') : t('whyIsThat')}
                                    className="w-full"
                                  />
                                </div>
                                <div>
                                  <label className="block text-sm font-medium text-secondary mb-1">
                                    {t('answer')}
                                  </label>
                                  <textarea
                                    value={entry.answer}
                                    onChange={(e) => handleFiveWhyChange(index, 'answer', e.target.value)}
                                    placeholder={t('enterTheAnswerToThisWhy')}
                                    rows={2}
                                    className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 resize-none"
                                  />
                                </div>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Fishbone Diagram Section */}
                    <div className="space-y-4 pt-6 border-t border-border">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center space-x-2">
                          <GitBranch className="h-5 w-5 text-info" />
                          <h3 className="text-lg font-semibold text-foreground">{t('fishboneDiagramIshikawa')}</h3>
                        </div>
                        <Button
                          size="sm"
                          onClick={() => handleSaveRcaData('fishbone')}
                          disabled={rcaSaving || !!analysisConflict || !Object.hasOwn(rcaBase, 'fishbone')}
                        >
                          {rcaSaving ? (
                            <Loader2 className="h-4 w-4 me-2 animate-spin" />
                          ) : (
                            <Save className="h-4 w-4 me-2" />
                          )}
                          {t('saveFishbone')}
                        </Button>
                      </div>
                      <p className="text-sm text-muted">
                        {t('categorizePotentialCausesOfTheProblem')}
                      </p>

                      {/* Fishbone Visual Representation */}
                      <div className="bg-surface-hover rounded-xl p-6 border border-border">
                        {/* Main spine with effect */}
                        <div className="flex items-center justify-center mb-6">
                          <div className="flex-1 h-1 bg-border-strong"></div>
                          <div className="px-4 py-2 bg-error-subtle border-2 border-red-400 rounded-xl">
                            <span className="font-semibold text-error">{t('problemTitle2', { title: problem?.title || t('effect') })}</span>
                          </div>
                        </div>

                        {/* Categories Grid */}
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                          {FISHBONE_CATEGORIES.map((category) => (
                            
                            <div
                              key={category.key}
                              className={`p-4 rounded-xl border ${category.color}`}
                            >
                              <h4 className="font-semibold mb-3">{category.label}</h4>

                              {/* Existing causes */}
                              <div className="space-y-2 mb-3">
                                {fishbone[category.key as keyof FishboneDiagram]?.map((cause, index) => (
                                  
                                  <div
                                    key={index}
                                    className="flex items-center justify-between bg-surface rounded px-3 py-1.5 text-sm"
                                  >
                                    <span className="text-foreground">{cause}</span>
                                    <button
                                      onClick={() => handleRemoveCause(category.key as keyof FishboneDiagram, index)}
                                      className="text-muted hover:text-error ms-2"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  </div>
                                ))}
                              </div>

                              {/* Add new cause */}
                              <div className="flex items-center space-x-2">
                                <Input
                                  value={newCauseInputs[category.key] || ''}
                                  onChange={(e) => setNewCauseInputs(prev => ({
                                    ...prev,
                                    [category.key]: e.target.value,
                                  }))}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      handleAddCause(category.key as keyof FishboneDiagram);
                                    }
                                  }}
                                  placeholder={t('addCause')}
                                  className="flex-1 h-8 text-sm bg-surface"
                                />
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => handleAddCause(category.key as keyof FishboneDiagram)}
                                  className="h-8 px-2"
                                >
                                  <Plus className="h-4 w-4" />
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* RCA Summary */}
                    <div className="space-y-4 pt-6 border-t border-border">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center space-x-2">
                          <FileSearch className="h-5 w-5 text-success" />
                          <h3 className="text-lg font-semibold text-foreground">{t('analysisSummary')}</h3>
                        </div>
                        <Button
                          size="sm"
                          onClick={() => handleSaveRcaData('all')}
                          disabled={rcaSaving || !!analysisConflict || !Object.keys(rcaBase).length}
                        >
                          {rcaSaving ? (
                            <Loader2 className="h-4 w-4 me-2 animate-spin" />
                          ) : (
                            <Save className="h-4 w-4 me-2" />
                          )}
                          {t('saveAllRcaData')}
                        </Button>
                      </div>
                      <textarea
                        value={rcaSummary}
                        disabled={rcaSaving}
                        onChange={(e) => { beginAnalysis('summary'); setRcaSummary(e.target.value); }}
                        placeholder={t('summarizeTheRootCauseAnalysisFindings')}
                        rows={4}
                        className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 resize-none"
                      />
                      {problem?.rca_data?.analysisDate && (
                        
                        <p className="text-xs text-muted">
                          {t('lastUpdatedDate', { date: formatDate(problem.rca_data.analysisDate) })}
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Sidebar */}
        <div className="space-y-6">
          {/* Details Card */}
          <div className="bg-surface rounded-xl shadow-sm p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">{t('details')}</h2>
            <dl className="space-y-4">
              {isEditing ? (
                
                <>
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('priority')}</dt>
                    <select
                      disabled={savingEdit}
                value={editForm.priority}
                      onChange={(e) => setEditForm({ ...editForm, priority: e.target.value as 'critical' | 'high' | 'medium' | 'low' })}
                      className="mt-1 w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
                    >
                      <option value="critical">{t('critical')}</option>
                      <option value="high">{t('high')}</option>
                      <option value="medium">{t('medium')}</option>
                      <option value="low">{t('low')}</option>
                    </select>
                  </div>
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('impact')}</dt>
                    <select
                      disabled={savingEdit}
                value={editForm.impact}
                      onChange={(e) => setEditForm({ ...editForm, impact: e.target.value as '' | 'widespread' | 'significant' | 'moderate' | 'minor' })}
                      className="mt-1 w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
                    >
                      <option value="">{t('selectImpact')}</option>
                      <option value="widespread">{t('widespread')}</option>
                      <option value="significant">{t('significant')}</option>
                      <option value="moderate">{t('moderate')}</option>
                      <option value="minor">{t('minor')}</option>
                    </select>
                  </div>
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('urgency')}</dt>
                    <select
                      disabled={savingEdit}
                value={editForm.urgency}
                      onChange={(e) => setEditForm({ ...editForm, urgency: e.target.value as '' | 'immediate' | 'high' | 'medium' | 'low' })}
                      className="mt-1 w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
                    >
                      <option value="">{t('selectUrgency')}</option>
                      <option value="immediate">{t('immediate')}</option>
                      <option value="high">{t('high')}</option>
                      <option value="medium">{t('medium')}</option>
                      <option value="low">{t('low')}</option>
                    </select>
                  </div>
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('assignedTo')}</dt>
                    <select
                      disabled={savingEdit}
                value={editForm.assignedTo}
                      onChange={(e) => setEditForm({ ...editForm, assignedTo: e.target.value })}
                      className="mt-1 w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
                    >
                      <option value="">{t('unassigned')}</option>
                      {users.map((user: { id: string; name: string }) => (
                        
                        <option key={user.id} value={user.id}>{user.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('assignmentGroup')}</dt>
                    <select
                      disabled={savingEdit}
                value={editForm.assignedGroup}
                      onChange={(e) => setEditForm({ ...editForm, assignedGroup: e.target.value })}
                      className="mt-1 w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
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
                      disabled={savingEdit}
                value={editForm.applicationId}
                      onChange={(e) => setEditForm({ ...editForm, applicationId: e.target.value })}
                      className="mt-1 w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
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
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('assignedTo')}</dt>
                    <dd className="mt-1">
                      {problem.assignee_name ? (
                        
                        <div className="flex items-center">
                          <div className="h-8 w-8 rounded-full bg-surface-hover flex items-center justify-center text-sm font-medium text-secondary">
                            {problem.assignee_name.charAt(0)}
                          </div>
                          <div className="ms-2">
                            <p className="text-sm font-medium text-foreground">
                              {problem.assignee_name}
                            </p>
                            {problem.assignee_email && (
                              
                              <p className="text-xs text-muted">{problem.assignee_email}</p>
                            )}
                          </div>
                        </div>
                      ) : (
                        
                        <span className="text-sm text-muted italic">{t('unassigned')}</span>
                      )}
                    </dd>
                  </div>

                  <div>
                    <dt className="text-sm font-medium text-muted">{t('problemType')}</dt>
                    <dd className="mt-1">
                      <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                        problem.problem_type === 'proactive' ? 'bg-success-subtle text-success' : 'bg-error-subtle text-error'
                      }`}>
                        {problem.problem_type === 'proactive' ? t('proactive') : t('reactive')}
                      </span>
                    </dd>
                  </div>

                  <div>
                    <dt className="text-sm font-medium text-muted">{t('application')}</dt>
                    <dd className="mt-1 text-sm text-foreground">
                      {problem.application_id && problem.application_name ? (
                        
                        <Link
                          href={`/applications/${problem.application_id}`}
                          className="text-primary hover:text-primary"
                        >
                          {problem.application_name}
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

                  {problem.impact && (
                    
                    <div>
                      <dt className="text-sm font-medium text-muted">{t('impact')}</dt>
                      <dd className="mt-1 text-sm text-foreground capitalize">{problem.impact}</dd>
                    </div>
                  )}

                  {problem.urgency && (
                    
                    <div>
                      <dt className="text-sm font-medium text-muted">{t('urgency')}</dt>
                      <dd className="mt-1 text-sm text-foreground capitalize">{problem.urgency}</dd>
                    </div>
                  )}

                  <div>
                    <dt className="text-sm font-medium text-muted">{t('linkedIssues')}</dt>
                    <dd className="mt-1 text-sm text-foreground">{t('countIssues', { count: linkedIssues.length })}</dd>
                  </div>
                </>
              )}
            </dl>
          </div>

          {/* Timeline Card */}
          {!isEditing && (
            
            <div className="bg-surface rounded-xl shadow-sm p-6">
              <h2 className="text-lg font-semibold text-foreground mb-4">{t('timeline')}</h2>
              <dl className="space-y-4">
                <div>
                  <dt className="text-sm font-medium text-muted">{t('created')}</dt>
                  <dd className="mt-1 text-sm text-foreground">{formatDate(problem.created_at)}</dd>
                </div>
                <div>
                  <dt className="text-sm font-medium text-muted">{t('lastUpdated')}</dt>
                  <dd className="mt-1 text-sm text-foreground">{formatDate(problem.updated_at)}</dd>
                </div>
                {problem.resolved_at && (
                  
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('resolved')}</dt>
                    <dd className="mt-1 text-sm text-foreground">{formatDate(problem.resolved_at)}</dd>
                  </div>
                )}
                {problem.closed_at && (
                  
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('closed')}</dt>
                    <dd className="mt-1 text-sm text-foreground">{formatDate(problem.closed_at)}</dd>
                  </div>
                )}
              </dl>
            </div>
          )}
        </div>
      </div>

      {/* Assignment Modal */}
      {showAssignModal && (
        
        <div className="fixed inset-0 z-50 overflow-y-auto">
          <div className="flex min-h-screen items-center justify-center p-4">
            <div className="fixed inset-0 bg-black bg-opacity-30" onClick={() => setShowAssignModal(false)} />
            <div className="relative bg-surface rounded-xl shadow-sm-sm max-w-md w-full p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-semibold text-foreground">{t('assignProblem')}</h3>
                <button onClick={() => setShowAssignModal(false)} className="text-muted hover:text-muted">
                  <X className="h-5 w-5" />
                </button>
              </div>
              <div className="max-h-64 overflow-y-auto space-y-2">
                {users.map((user: { id: string; name: string; email: string }) => (
                  
                  <button
                    key={user.id}
                    onClick={() => handleAssign(user.id)}
                    disabled={assignProblem.isPending}
                    className="w-full flex items-center p-3 rounded-xl hover:bg-surface-hover border border-border text-start"
                  >
                    <div className="h-8 w-8 rounded-full bg-primary flex items-center justify-center text-white text-sm font-medium">
                      {user.name.charAt(0)}
                    </div>
                    <div className="ms-3">
                      <p className="text-sm font-medium text-foreground">{user.name}</p>
                      <p className="text-xs text-muted">{user.email}</p>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Link Issue Modal */}
      {showLinkIssueModal && (
        
        <div className="fixed inset-0 z-50 overflow-y-auto">
          <div className="flex min-h-screen items-center justify-center p-4">
            <div className="fixed inset-0 bg-black bg-opacity-30" onClick={() => setShowLinkIssueModal(false)} />
            <div className="relative bg-surface rounded-xl shadow-sm-sm max-w-md w-full p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-semibold text-foreground">{t('linkIssue')}</h3>
                <button onClick={() => setShowLinkIssueModal(false)} className="text-muted hover:text-muted">
                  <X className="h-5 w-5" />
                </button>
              </div>
              <p className="text-sm text-muted mb-4">{t('selectAnIssueToLinkTo')}</p>
              <div className="max-h-64 overflow-y-auto space-y-2">
                {allIssues.filter((issue: { id: string }) => !linkedIssues.some((li: LinkedIssue) => li.issue_id === issue.id)).map((issue: { id: string; issue_number: string; title: string; status: string }) => (
                  
                  <button
                    key={issue.id}
                    onClick={() => handleLinkIssue(issue.id)}
                    disabled={linkIssue.isPending}
                    className="w-full flex items-center p-3 rounded-xl hover:bg-surface-hover border border-border text-start"
                  >
                    <AlertTriangle className="h-4 w-4 text-warning me-3" />
                    <div>
                      <p className="text-sm font-medium text-foreground">{issue.issue_number}</p>
                      <p className="text-xs text-secondary">{issue.title}</p>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Root Cause Modal */}
      {showRootCauseModal && (
        
        <div className="fixed inset-0 z-50 overflow-y-auto">
          <div className="flex min-h-screen items-center justify-center p-4">
            <div className="fixed inset-0 bg-black bg-opacity-30" onClick={() => setShowRootCauseModal(false)} />
            <div className="relative bg-surface rounded-xl shadow-sm-sm max-w-lg w-full p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-semibold text-foreground">{t('documentRootCause')}</h3>
                <button onClick={() => setShowRootCauseModal(false)} className="text-muted hover:text-muted">
                  <X className="h-5 w-5" />
                </button>
              </div>
              <textarea
                disabled={savingText}
                value={rootCause}
                onChange={(e) => setRootCause(e.target.value)}
                placeholder={t('describeTheRootCauseOfThis')}
                rows={6}
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 resize-none"
              />
              {textReview}
              <div className="mt-4 flex justify-end space-x-2">
                <Button variant="outline" onClick={() => setShowRootCauseModal(false)}>{t('cancel')}</Button>
                <Button onClick={() => saveText('rootCause')} disabled={!rootCause.trim() || savingText || textConflict}>
                  {updateProblem.isPending ? t('saving') : t('saveRootCause')}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Workaround Modal */}
      {showWorkaroundModal && (
        
        <div className="fixed inset-0 z-50 overflow-y-auto">
          <div className="flex min-h-screen items-center justify-center p-4">
            <div className="fixed inset-0 bg-black bg-opacity-30" onClick={() => setShowWorkaroundModal(false)} />
            <div className="relative bg-surface rounded-xl shadow-sm-sm max-w-lg w-full p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-semibold text-foreground">{t('documentWorkaround')}</h3>
                <button onClick={() => setShowWorkaroundModal(false)} className="text-muted hover:text-muted">
                  <X className="h-5 w-5" />
                </button>
              </div>
              <textarea
                disabled={savingText}
                value={workaround}
                onChange={(e) => setWorkaround(e.target.value)}
                placeholder={t('describeTheTemporaryWorkaround')}
                rows={6}
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 resize-none"
              />
              {textReview}
              <div className="mt-4 flex justify-end space-x-2">
                <Button variant="outline" onClick={() => setShowWorkaroundModal(false)}>{t('cancel')}</Button>
                <Button onClick={() => saveText('workaround')} disabled={!workaround.trim() || savingText || textConflict}>
                  {updateProblem.isPending ? t('saving') : t('saveWorkaround')}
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
            <div className="relative bg-surface rounded-xl shadow-sm-sm max-w-lg w-full p-6">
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
                    className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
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
