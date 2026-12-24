'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { RichText } from '@/components/ui/rich-text';
import { richTextForEdit, richTextPreview } from '@/lib/rich-text';

import { RecordBreadcrumb } from '@/components/layout/workspace-breadcrumbs';

import { useMemo, useState } from 'react';
import { isAxiosError } from 'axios';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  Edit2,
  Save,
  X,
  Loader2,
  Clock,
  Eye,
  ThumbsUp,
  ThumbsDown,
  AlertTriangle,
  Send,
  CheckCircle,
  Archive,
  RotateCcw,
  User,
  FileText,
  History,
} from 'lucide-react';
import { getErrorMessage } from '@/lib/errorMessages';
import { Button } from '@/components/ui/button';
import {
  useKBArticle,
  useUpdateKBArticle,
  useKBCategories,
  useSubmitKBArticleForReview,
  usePublishKBArticle,
  useArchiveKBArticle,
  useRevertKBArticleToDraft,
  useSubmitKBFeedback,
  useKBArticleHistory,
  KBCategory,
  KBArticleHistory,
} from '@/hooks/useApi';

const makeStatusColors = (t: Translator): Record<string, { bg: string; text: string; label: string }> => ({
  draft: { bg: 'bg-surface-hover', text: 'text-foreground', label: t('draft') },
  review: { bg: 'bg-warning-subtle', text: 'text-warning', label: t('inReview') },
  published: { bg: 'bg-success-subtle', text: 'text-success', label: t('published') },
  archived: { bg: 'bg-error-subtle', text: 'text-error', label: t('archived') },
});

function EditableField({
    editingField, editValue, isSaving, fieldConflict, startEditing, cancelEditing, setEditValue, saveField,
    field,
    value,
    label,
    type = 'text',
    options,
    multiline = false,
  }: {
    editingField: string | null;
    editValue: string;
    isSaving: boolean;
    fieldConflict: boolean;
    startEditing: (field: string, value: string) => void;
    cancelEditing: () => void;
    setEditValue: (value: string) => void;
    saveField: (field: string) => void;
    field: string;
    value: string;
    label: string;
    type?: 'text' | 'select';
    options?: { value: string; label: string }[];
    multiline?: boolean;
  }) {
  const t = useTranslations('knowledgeBase.detail');
    const isEditing = editingField === field;

    if (isEditing) {
      return (
        
        <div className="space-y-2">
          <label className="text-xs font-medium text-muted uppercase">{label}</label>
          <div className="flex items-start gap-2">
            {type === 'select' && options ? (
              
              <select
                aria-label={label}
                value={editValue}
                disabled={isSaving}
                onChange={(e) => setEditValue(e.target.value)}
                className="flex-1 px-3 py-2 border border-primary rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                autoFocus
              >
                {options.map(opt => (
                  
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            ) : multiline ? (
              <textarea
                aria-label={label}
                value={editValue}
                disabled={isSaving}
                onChange={(e) => setEditValue(e.target.value)}
                rows={10}
                className="flex-1 px-3 py-2 border border-primary rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary font-mono"
                autoFocus
              />
            ) : (
              <input
                type="text"
                aria-label={label}
                value={editValue}
                disabled={isSaving}
                onChange={(e) => setEditValue(e.target.value)}
                className="flex-1 px-3 py-2 border border-primary rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                autoFocus
              />
            )}
            <Button size="sm" aria-label={t('saveField', { field: label })} onClick={() => saveField(field)} disabled={isSaving || fieldConflict}>
              {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            </Button>
            <Button size="sm" variant="outline" aria-label={t('cancelEdit')} onClick={cancelEditing} disabled={isSaving}>
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>
      );
    }

    if (field==='content') return  <section className="space-y-3">
      <div className="flex items-center justify-between"><h3 className="text-xs font-medium uppercase text-muted">{label}</h3>
        <button type="button" aria-label={t('edit')+label} className="inline-flex items-center gap-1 text-sm text-primary" onClick={()=>startEditing(field,richTextForEdit(value))}><Edit2 size={14}/>{t('edit2')}</button>
      </div>
      <RichText className="text-sm text-foreground" value={value}/>
    </section>;

    return (
      
      <button type="button" aria-label={t('editField', { field: label })}
        className="group block w-full text-start cursor-pointer hover:bg-surface-hover rounded-md p-2 -m-2"
        onClick={() => startEditing(field, field === 'summary' ? richTextForEdit(value) : value)}
      >
        <label className="text-xs font-medium text-muted uppercase">{label}</label>
        <div className="flex items-center justify-between">
          <span className={`text-sm ${value ? 'text-foreground' : 'text-muted italic'}`}>
            {options?.find(option => option.value === value)?.label || (field==='summary'?richTextPreview(value):value) || t('addValue', { value: label.toLowerCase() })}
          </span>
          <Edit2 className="h-4 w-4 text-muted opacity-0 group-hover:opacity-100 transition-opacity" />
        </div>
      </button>
    );
}

export default function ArticleDetailPage() {
  const locale = useLocale();
  const t = useTranslations('knowledgeBase.detail');
  const statusColors = useMemo(() => makeStatusColors(t), [t]);
  const params = useParams();
  const id = params.id as string;

  const { data: article, isLoading, error, refetch } = useKBArticle(id);
  const { data: categoriesData } = useKBCategories();
  const { data: historyData } = useKBArticleHistory(id);
  const categories = categoriesData ?? [];
  const history = historyData ?? [];

  const updateArticle = useUpdateKBArticle();
  const submitForReview = useSubmitKBArticleForReview();
  const publishArticle = usePublishKBArticle();
  const archiveArticle = useArchiveKBArticle();
  const revertToDraft = useRevertKBArticleToDraft();
  const submitFeedback = useSubmitKBFeedback();

  // Inline editing state
  const [editingField, setEditingField] = useState<string | null>(null);
  const [editValue, setEditValue] = useState<string>('');
  const [editBase, setEditBase] = useState<{ value: string; version: number } | null>(null);
  const [fieldConflict, setFieldConflict] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [activeTab, setActiveTab] = useState<'content' | 'history'>('content');
  const [feedbackComment, setFeedbackComment] = useState('');
  const [actionError, setActionError] = useState('');

  const startEditing = (field: string, value: string) => {
    if (isSaving || !article) return;
    setEditingField(field);
    setEditBase({ value, version: article.version });
    setFieldConflict(false);
    setActionError('');
    setEditValue(value);
  };

  const cancelEditing = () => {
    setEditingField(null);
    setEditBase(null);
    setFieldConflict(false);
    setEditValue('');
  };

  const saveField = async (field: string) => {
    if (!article || !editBase || isSaving || fieldConflict) return;
    if (editValue === editBase.value) { cancelEditing(); return; }
    setActionError('');
    setIsSaving(true);
    try {
      const value = field === 'tags' ? editValue.split(',').map(tag => tag.trim()).filter(Boolean)
        : field === 'categoryId' ? editValue || null : editValue;
      await updateArticle.mutateAsync({ id: article.id, data: { [field]: value, expectedVersion: editBase.version } });
      cancelEditing();
      void refetch();
    } catch (err) {
      if (!isAxiosError(err) || err.response?.status !== 409) {
        setActionError(getErrorMessage(err));
        return;
      }
      try {
        const result = await refetch({ throwOnError: true });
        const latest = result.data;
        if (!latest || latest.id !== article.id || !Number.isInteger(latest.version)) throw new Error();
        const fields: Record<string, string> = { title: latest.title, summary: richTextForEdit(latest.summary), content: richTextForEdit(latest.content),
          type: latest.type, visibility: latest.visibility, categoryId: latest.category_id ?? '', tags: (latest.tags ?? []).join(', ') };
        const remoteValue = fields[field];
        if (remoteValue === editValue) { cancelEditing(); return; }
        setEditBase({ value: remoteValue, version: latest.version });
        setFieldConflict(remoteValue !== editBase.value);
        if (remoteValue === editBase.value) setActionError(t('otherArticleFieldsChangedSaveYour'));
      } catch {
        setActionError(t('theLatestArticleCouldNotBe'));
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleStatusAction = async (action: 'submitForReview' | 'publish' | 'archive' | 'revertToDraft') => {
    if (!article) return;
    setActionError('');
    try {
      switch (action) {
        case 'submitForReview':
          await submitForReview.mutateAsync(article.id);
          break;
        case 'publish':
          await publishArticle.mutateAsync(article.id);
          break;
        case 'archive':
          await archiveArticle.mutateAsync(article.id);
          break;
        case 'revertToDraft':
          await revertToDraft.mutateAsync(article.id);
          break;
      }
      refetch();
    } catch (err) {
      setActionError(getErrorMessage(err));
      if (isAxiosError(err) && err.response?.status === 409) void refetch();
    }
  };

  const handleFeedback = async (isHelpful: boolean) => {
    if (!article) return;
    setActionError('');
    try {
      await submitFeedback.mutateAsync({
        id: article.id,
        isHelpful,
        comment: feedbackComment || undefined,
      });
      setFeedbackComment('');
      refetch();
    } catch (err) {
      setActionError(getErrorMessage(err));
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
        <span className="ms-2 text-muted">{t('loadingArticle')}</span>
      </div>
    );
  }

  if ((!editingField && error) || !article) {
    return (
      
      <div className="bg-error-subtle border border-error rounded-lg p-6 text-center">
        <AlertTriangle className="h-12 w-12 text-error mx-auto mb-4" />
        <h3 className="text-lg font-medium text-error mb-2">{t('errorLoadingArticle')}</h3>
        <p className="text-error">{t('pleaseTryRefreshingThePage')}</p>
      </div>
    );
  }

  const editor = { editingField, editValue, isSaving, fieldConflict, startEditing, cancelEditing, setEditValue, saveField };
  const relatedProblems = article.related_problems ?? (article.related_problem_id ? [{id: article.related_problem_id, number: article.related_problem_number, title: article.related_problem_title}] : []);
  const relatedIssues = article.related_issues ?? (article.related_issue_id ? [{id: article.related_issue_id, number: article.related_issue_number, title: article.related_issue_title}] : []);
  const statusStyle = statusColors[article.status] || statusColors.draft;

  return (
    
    <div className="space-y-6">
      {fieldConflict && editBase &&  <section role="alert" className="space-y-2 rounded-lg border border-warning p-4">
        <h2 className="font-semibold">{t('thisFieldChangedWhileYouWere')}</h2>
        <dl><dt className="text-sm text-secondary">{t('latestSavedValue')}</dt><dd className="max-h-32 overflow-auto whitespace-pre-wrap">{editBase.value || t('none')}</dd></dl>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setFieldConflict(false)}>{t('keepMyEdit')}</Button>
          <Button variant="outline" onClick={cancelEditing}>{t('useLatestValue')}</Button>
        </div>
      </section>}
      {actionError &&  <p role="alert" className="rounded-lg bg-error-subtle p-3 text-sm text-error">{actionError}</p>}
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center space-x-4">
          <Link href="/knowledge-base" className="text-muted hover:text-secondary">
            <ArrowLeft className="h-5 w-5" />
          </Link>
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-2xl font-bold text-foreground"><RecordBreadcrumb name={article.article_number} />{article.article_number}</h1>
              <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${statusStyle.bg} ${statusStyle.text}`}>
                {statusStyle.label}
              </span>
            </div>
            <p className="mt-1 text-sm text-muted">{article.title}</p>
          </div>
        </div>

        {/* Status Actions */}
        <div className="flex items-center gap-2">
          {article.status === 'draft' && (
            
            <Button onClick={() => handleStatusAction('submitForReview')} disabled={submitForReview.isPending}>
              {submitForReview.isPending ? <Loader2 className="h-4 w-4 me-2 animate-spin" /> : <Send className="h-4 w-4 me-2" />}
              {t('submitForReview')}
            </Button>
          )}
          {article.status === 'review' && (
            
            <>
              <Button onClick={() => handleStatusAction('publish')} disabled={publishArticle.isPending}>
                {publishArticle.isPending ? <Loader2 className="h-4 w-4 me-2 animate-spin" /> : <CheckCircle className="h-4 w-4 me-2" />}
                {t('publish')}
              </Button>
              <Button variant="outline" onClick={() => handleStatusAction('revertToDraft')} disabled={revertToDraft.isPending}>
                <RotateCcw className="h-4 w-4 me-2" />
                {t('backToDraft')}
              </Button>
            </>
          )}
          {article.status === 'published' && (
            
            <Button variant="outline" onClick={() => handleStatusAction('archive')} disabled={archiveArticle.isPending}>
              <Archive className="h-4 w-4 me-2" />
              {t('archive')}
            </Button>
          )}
          {article.status === 'archived' && (
            
            <Button onClick={() => handleStatusAction('revertToDraft')} disabled={revertToDraft.isPending}>
              <RotateCcw className="h-4 w-4 me-2" />
              {t('restore')}
            </Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Main Content */}
        <div className="lg:col-span-2 space-y-6">
          {/* Tabs */}
          <div className="border-b border-border">
            <nav className="-mb-px flex space-x-8">
              <button
                onClick={() => setActiveTab('content')}
                className={`py-2 px-1 border-b-2 font-medium text-sm ${
                  activeTab === 'content'
                    ? 'border-primary text-primary'
                    : 'border-transparent text-muted hover:text-secondary hover:border-border-strong'
                }`}
              >
                <FileText className="h-4 w-4 inline-block me-2" />
                {t('content')}
              </button>
              <button
                onClick={() => setActiveTab('history')}
                className={`py-2 px-1 border-b-2 font-medium text-sm ${
                  activeTab === 'history'
                    ? 'border-primary text-primary'
                    : 'border-transparent text-muted hover:text-secondary hover:border-border-strong'
                }`}
              >
                <History className="h-4 w-4 inline-block me-2" />
                {t('history')}
              </button>
            </nav>
          </div>

          {activeTab === 'content' ? (
            
            <>
              {/* Title */}
              <div className="bg-surface rounded-xl shadow-sm p-6">
                <EditableField {...editor} field="title" value={article.title} label={t('title')} />
              </div>

              {/* Summary */}
              <div className="bg-surface rounded-xl shadow-sm p-6">
                <EditableField {...editor} field="summary" value={article.summary || ''} label={t('summary')} />
              </div>

              {/* Content */}
              <div className="bg-surface rounded-xl shadow-sm p-6">
                <EditableField {...editor} field="content" value={article.content} label={t('content')} multiline />
              </div>

              {/* Feedback Section - Only for published articles */}
              {article.status === 'published' && (
                
                <div className="bg-surface rounded-xl shadow-sm p-6">
                  <h3 className="text-lg font-medium text-foreground mb-4">{t('wasThisArticleHelpful')}</h3>
                  <div className="space-y-4">
                    <div className="flex items-center gap-4">
                      <Button
                        variant="outline"
                        onClick={() => handleFeedback(true)}
                        disabled={submitFeedback.isPending}
                        className="flex items-center"
                      >
                        <ThumbsUp className="h-4 w-4 me-2" />
                        {t('yesHelpfulcount', { helpfulCount: article.helpful_count || 0 })}
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() => handleFeedback(false)}
                        disabled={submitFeedback.isPending}
                        className="flex items-center"
                      >
                        <ThumbsDown className="h-4 w-4 me-2" />
                        {t('noNothelpfulcount', { notHelpfulCount: article.not_helpful_count || 0 })}
                      </Button>
                    </div>
                    <textarea
                      value={feedbackComment}
                      onChange={(e) => setFeedbackComment(e.target.value)}
                      placeholder={t('additionalFeedbackOptional')}
                      rows={2}
                      className="w-full px-4 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                    />
                  </div>
                </div>
              )}
            </>
          ) : (
            
            <div className="bg-surface rounded-xl shadow-sm">
              <div className="p-6">
                <h3 className="text-lg font-medium text-foreground mb-4">{t('versionHistory')}</h3>
                {history.length === 0 ? (
                  
                  <p className="text-muted text-center py-4">{t('noHistoryAvailable')}</p>
                ) : (
                  
                  <div className="space-y-4">
                    {history.map((entry: KBArticleHistory) => (
                      
                      <div key={entry.id} className="border-s-2 border-border ps-4">
                        <p className="text-sm font-medium text-foreground">{entry.action}</p>
                        <div className="flex items-center gap-2 text-xs text-muted mt-1">
                          <User className="h-3 w-3" />
                          <span>{entry.changed_by_name || t('unknown')}</span>
                          <Clock className="h-3 w-3 ms-2" />
                          <span>{formatDate(entry.created_at)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Sidebar */}
        <div className="space-y-6">
          {/* Details Card */}
          <div className="bg-surface rounded-xl shadow-sm p-6 space-y-4">
            <h3 className="text-lg font-medium text-foreground">{t('details')}</h3>

            <EditableField {...editor}
              field="type"
              value={article.type}
              label={t('type')}
              type="select"
              options={[
                { value: 'how_to', label: t('howTo') },
                { value: 'troubleshooting', label: t('troubleshooting') },
                { value: 'faq', label: 'FAQ' },
                { value: 'reference', label: t('reference') },
                { value: 'policy', label: t('policy') },
                { value: 'known_error', label: t('knownError') },
              ]}
            />

            <EditableField {...editor}
              field="visibility"
              value={article.visibility}
              label={t('visibility')}
              type="select"
              options={[
                { value: 'public', label: t('public') },
                { value: 'internal', label: t('internal') },
                { value: 'restricted', label: t('restricted') },
              ]}
            />

            <EditableField {...editor}
              field="categoryId"
              value={article.category_id || ''}
              label={t('category')}
              type="select"
              options={[
                { value: '', label: t('noCategory') },
                ...categories.map((cat: KBCategory) => ({ value: cat.id, label: cat.name })),
              ]}
            />

            <EditableField {...editor}
              field="tags"
              value={(article.tags || []).join(', ')}
              label={t('tags')}
            />
          </div>

          {/* Author Card */}
          <div className="bg-surface rounded-xl shadow-sm p-6 space-y-4">
            <h3 className="text-lg font-medium text-foreground">{t('author')}</h3>
            <div className="flex items-center">
              <div className="h-10 w-10 rounded-full bg-surface-hover flex items-center justify-center text-lg font-medium text-secondary">
                {article.author_name?.charAt(0) || '?'}
              </div>
              <div className="ms-3">
                <p className="text-sm font-medium text-foreground">{article.author_name || t('unknown')}</p>
                <p className="text-xs text-muted">{article.author_email}</p>
              </div>
            </div>
          </div>

          {/* Statistics Card */}
          <div className="bg-surface rounded-xl shadow-sm p-6 space-y-4">
            <h3 className="text-lg font-medium text-foreground">{t('statistics')}</h3>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <p className="text-xs text-muted uppercase">{t('views')}</p>
                <div className="flex items-center mt-1">
                  <Eye className="h-4 w-4 text-muted me-2" />
                  <span className="text-lg font-semibold text-foreground">{article.view_count || 0}</span>
                </div>
              </div>
              <div>
                <p className="text-xs text-muted uppercase">{t('helpful')}</p>
                <div className="flex items-center mt-1">
                  <ThumbsUp className="h-4 w-4 text-success me-2" />
                  <span className="text-lg font-semibold text-foreground">{article.helpful_count || 0}</span>
                </div>
              </div>
              <div>
                <p className="text-xs text-muted uppercase">{t('notHelpful')}</p>
                <div className="flex items-center mt-1">
                  <ThumbsDown className="h-4 w-4 text-error me-2" />
                  <span className="text-lg font-semibold text-foreground">{article.not_helpful_count || 0}</span>
                </div>
              </div>
              <div>
                <p className="text-xs text-muted uppercase">{t('version')}</p>
                <span className="text-lg font-semibold text-foreground">v{article.version}</span>
              </div>
            </div>
          </div>

          {/* Timestamps Card */}
          <div className="bg-surface rounded-xl shadow-sm p-6 space-y-3">
            <h3 className="text-lg font-medium text-foreground">{t('timestamps')}</h3>
            <div className="text-sm">
              <p className="text-muted">{t('created')}</p>
              <p className="text-foreground">{formatDate(article.created_at)}</p>
            </div>
            <div className="text-sm">
              <p className="text-muted">{t('lastUpdated')}</p>
              <p className="text-foreground">{formatDate(article.updated_at)}</p>
            </div>
            {article.published_at && (
              
              <div className="text-sm">
                <p className="text-muted">{t('published')}</p>
                <p className="text-foreground">{formatDate(article.published_at)}</p>
              </div>
            )}
          </div>

          {/* Related Items */}
          {(relatedProblems.length > 0 || relatedIssues.length > 0) && (
            
            <div className="bg-surface rounded-xl shadow-sm p-6 space-y-3">
              <h3 className="text-lg font-medium text-foreground">{t('relatedItems')}</h3>
              {[{ label: t('relatedProblem'), path: 'problems', records: relatedProblems }, { label: t('relatedIssue'), path: 'issues', records: relatedIssues }].map(group =>
                group.records.map(record => (
                  
                  <div key={group.path + record.id} className="text-sm">
                    <p className="text-muted">{group.label}</p>
                    <Link href={`/${group.path}/${record.id}`} className="text-primary hover:underline">
                      {record.number} - {record.title}
                    </Link>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
