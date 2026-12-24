'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { richTextPreview } from '@/lib/rich-text';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Plus,
  Search,
  Filter,
  ChevronDown,
  BookOpen,
  Clock,
  MoreHorizontal,
  Loader2,
  Eye,
  ThumbsUp,
  FileText,
  Lightbulb,
  HelpCircle,
  BookMarked,
  AlertTriangle,
  FolderOpen,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useKBArticles, useKBCategories, KBArticle, KBCategory } from '@/hooks/useApi';

const makeStatusColors = (t: Translator): Record<string, { bg: string; text: string; label: string }> => ({
  draft: { bg: 'bg-surface-hover', text: 'text-foreground', label: t('draft') },
  review: { bg: 'bg-warning-subtle', text: 'text-warning', label: t('inReview') },
  published: { bg: 'bg-success-subtle', text: 'text-success', label: t('published') },
  archived: { bg: 'bg-error-subtle', text: 'text-error', label: t('archived') },
});

const typeIcons: Record<string, typeof BookOpen> = {
  how_to: BookOpen,
  troubleshooting: AlertTriangle,
  faq: HelpCircle,
  reference: FileText,
  policy: BookMarked,
  known_error: Lightbulb,
};

const makeTypeLabels = (t: Translator): Record<string, string> => ({
  how_to: t('howTo'),
  troubleshooting: t('troubleshooting'),
  faq: 'FAQ',
  reference: t('reference'),
  policy: t('policy'),
  known_error: t('knownError'),
});

const visibilityColors: Record<string, { bg: string; text: string }> = {
  public: { bg: 'bg-success-subtle', text: 'text-success' },
  internal: { bg: 'bg-primary-subtle', text: 'text-primary' },
  restricted: { bg: 'bg-warning-subtle', text: 'text-warning' },
};

export default function KnowledgeBasePage() {
  const locale = useLocale();
  const t = useTranslations('knowledgeBase.list');
  const statusColors = useMemo(() => makeStatusColors(t), [t]);
  const typeLabels = useMemo(() => makeTypeLabels(t), [t]);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [showFilters, setShowFilters] = useState(false);
  const [page, setPage] = useState(1);

  const { data: categoriesData } = useKBCategories();
  const categories = categoriesData ?? [];

  const { data, isLoading, error } = useKBArticles({
    page,
    limit: 20,
    status: statusFilter !== 'all' ? statusFilter as 'draft' | 'review' | 'published' | 'archived' : undefined,
    type: typeFilter !== 'all' ? typeFilter as 'how_to' | 'troubleshooting' | 'faq' | 'reference' | 'policy' | 'known_error' : undefined,
    categoryId: categoryFilter !== 'all' ? categoryFilter : undefined,
    search: searchQuery || undefined,
  });

  const articles = data?.data ?? [];
  const pagination = data?.pagination ?? { page: 1, limit: 20, total: 0, totalPages: 1 };

  const formatDate = (dateString: string) => {
    const date = new Date(dateString);
    return date.toLocaleDateString(locale, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  };

  if (error) {
    return (
      
      <div className="bg-error-subtle border border-error rounded-lg p-6 text-center">
        <AlertTriangle className="h-12 w-12 text-error mx-auto mb-4" />
        <h3 className="text-lg font-medium text-error mb-2">{t('errorLoadingKnowledgeBase')}</h3>
        <p className="text-error">{t('pleaseTryRefreshingThePage')}</p>
      </div>
    );
  }

  return (
    
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">{t('knowledgeBase')}</h1>
          <p className="mt-1 text-sm text-muted">
            {t('documentationGuidesAndTroubleshootingArticles')}
          </p>
        </div>
        <Link href="/knowledge-base/new">
          <Button>
            <Plus className="h-4 w-4 me-2" />
            {t('newArticle')}
          </Button>
        </Link>
      </div>

      {/* Quick Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        <div className="bg-surface rounded-xl shadow-sm p-4">
          <div className="flex items-center">
            <BookOpen className="h-8 w-8 text-primary me-3" />
            <div>
              <p className="text-sm text-muted">{t('totalArticles')}</p>
              <p className="text-2xl font-bold text-foreground">{pagination.total}</p>
            </div>
          </div>
        </div>
        <div className="bg-surface rounded-xl shadow-sm p-4">
          <div className="flex items-center">
            <Eye className="h-8 w-8 text-success me-3" />
            <div>
              <p className="text-sm text-muted">{t('published')}</p>
              <p className="text-2xl font-bold text-foreground">{articles.filter((a: KBArticle) => a.status === 'published').length}</p>
            </div>
          </div>
        </div>
        <div className="bg-surface rounded-xl shadow-sm p-4">
          <div className="flex items-center">
            <FileText className="h-8 w-8 text-warning me-3" />
            <div>
              <p className="text-sm text-muted">{t('drafts')}</p>
              <p className="text-2xl font-bold text-foreground">{articles.filter((a: KBArticle) => a.status === 'draft').length}</p>
            </div>
          </div>
        </div>
        <div className="bg-surface rounded-xl shadow-sm p-4">
          <div className="flex items-center">
            <FolderOpen className="h-8 w-8 text-primary me-3" />
            <div>
              <p className="text-sm text-muted">{t('categories')}</p>
              <p className="text-2xl font-bold text-foreground">{categories.length}</p>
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
              placeholder={t('searchArticles')}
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
          
          <div className="mt-4 pt-4 border-t border-border grid grid-cols-1 sm:grid-cols-3 gap-4">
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
                <option value="draft">{t('draft')}</option>
                <option value="review">{t('inReview')}</option>
                <option value="published">{t('published')}</option>
                <option value="archived">{t('archived')}</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-secondary mb-1">{t('type')}</label>
              <select
                value={typeFilter}
                onChange={(e) => {
                  setTypeFilter(e.target.value);
                  setPage(1);
                }}
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="all">{t('allTypes')}</option>
                <option value="how_to">{t('howTo')}</option>
                <option value="troubleshooting">{t('troubleshooting')}</option>
                <option value="faq">{t('faq')}</option>
                <option value="reference">{t('reference')}</option>
                <option value="policy">{t('policy')}</option>
                <option value="known_error">{t('knownError')}</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-secondary mb-1">{t('category')}</label>
              <select
                value={categoryFilter}
                onChange={(e) => {
                  setCategoryFilter(e.target.value);
                  setPage(1);
                }}
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="all">{t('allCategories')}</option>
                {categories.map((cat: KBCategory) => (
                  
                  <option key={cat.id} value={cat.id}>{cat.name}</option>
                ))}
              </select>
            </div>
          </div>
        )}
      </div>

      {/* Articles List */}
      <div className="bg-surface rounded-xl shadow-sm overflow-hidden">
        {isLoading ? (
          
          <div className="flex items-center justify-center h-64">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
            <span className="ms-2 text-muted">{t('loadingArticles')}</span>
          </div>
        ) : (
          
          <>
            <table className="min-w-full divide-y divide-border">
              <thead className="bg-surface-hover">
                <tr>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('article')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('typeCategory')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('status')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('author')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('viewsHelpful')}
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
                {articles.map((article: KBArticle) => {
                  const status = article.status || 'draft';
                  const articleType = article.type || 'how_to';
                  const visibility = article.visibility || 'internal';
                  const statusStyle = statusColors[status] || statusColors.draft;
                  const visibilityStyle = visibilityColors[visibility] || visibilityColors.internal;
                  const TypeIcon = typeIcons[articleType] || BookOpen;

                  return (
                    
                    <tr key={article.id} className="hover:bg-surface-hover">
                      <td className="px-6 py-4">
                        <div className="flex items-start">
                          <TypeIcon className="h-5 w-5 me-3 mt-0.5 text-muted" />
                          <div>
                            <Link
                              href={`/knowledge-base/${article.id}`}
                              className="text-sm font-medium text-primary hover:text-primary"
                            >
                              {article.article_number}
                            </Link>
                            <p className="text-sm text-foreground mt-1">{article.title}</p>
                            {article.summary && (
                              
                              <p className="text-xs text-muted mt-1 line-clamp-1">
                                {richTextPreview(article.summary)}
                              </p>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="space-y-1">
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-surface-hover text-foreground">
                            {typeLabels[articleType] || articleType}
                          </span>
                          {article.category_name && (
                            
                            <>
                              <br />
                              <span className="text-xs text-muted">
                                {article.category_name}
                              </span>
                            </>
                          )}
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="space-y-1">
                          <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${statusStyle.bg} ${statusStyle.text}`}>
                            {statusStyle.label}
                          </span>
                          <br />
                          <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${visibilityStyle.bg} ${visibilityStyle.text}`}>
                            {visibility.charAt(0).toUpperCase() + visibility.slice(1)}
                          </span>
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        {article.author_name ? (
                          
                          <div className="flex items-center">
                            <div className="h-8 w-8 rounded-full bg-surface-hover flex items-center justify-center text-sm font-medium text-secondary">
                              {article.author_name.charAt(0)}
                            </div>
                            <span className="ms-2 text-sm text-foreground">
                              {article.author_name}
                            </span>
                          </div>
                        ) : (
                          
                          <span className="text-sm text-muted italic">{t('unknown')}</span>
                        )}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="flex items-center space-x-4">
                          <span className="flex items-center text-sm text-muted">
                            <Eye className="h-4 w-4 me-1" />
                            {article.view_count || 0}
                          </span>
                          <span className="flex items-center text-sm text-muted">
                            <ThumbsUp className="h-4 w-4 me-1" />
                            {article.helpful_count || 0}
                          </span>
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="flex items-center text-sm text-muted">
                          <Clock className="h-4 w-4 me-1" />
                          {formatDate(article.updated_at)}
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

            {articles.length === 0 && (
              
              <div className="text-center py-12">
                <BookOpen className="h-12 w-12 text-muted mx-auto mb-4" />
                <h3 className="text-lg font-medium text-foreground mb-2">{t('noArticlesFound')}</h3>
                <p className="text-muted">{t('tryAdjustingYourSearchOrFilters')}</p>
              </div>
            )}

            {/* Pagination */}
            <div className="px-6 py-4 border-t border-border flex items-center justify-between">
              <div className="text-sm text-muted">
                {t('showingCountOfTotalArticles', { count: articles.length, total: pagination.total })}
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
