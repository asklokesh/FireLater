'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { RichText } from '@/components/ui/rich-text';

import { RecordBreadcrumb } from '@/components/layout/workspace-breadcrumbs';

import { useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  Edit,
  Server,
  AlertTriangle,
  CheckCircle,
  Users,
  ExternalLink,
  MoreHorizontal,
  TrendingUp,
  TrendingDown,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useApplication, useApplicationHealth, useIssues, useChanges } from '@/hooks/useApi';

const makeStatusColors = (t: Translator): Record<string, { bg: string; text: string; label: string }> => ({
  active: { bg: 'bg-success-subtle', text: 'text-success', label: t('active') },
  inactive: { bg: 'bg-background', text: 'text-secondary', label: t('inactive') },
  deprecated: { bg: 'bg-error-subtle', text: 'text-error', label: t('deprecated') },
  operational: { bg: 'bg-success-subtle', text: 'text-success', label: t('operational') },
  degraded: { bg: 'bg-warning-subtle', text: 'text-warning', label: t('degraded') },
  partial_outage: { bg: 'bg-warning-subtle', text: 'text-warning', label: t('partialOutage') },
  major_outage: { bg: 'bg-error-subtle', text: 'text-error', label: t('majorOutage') },
  maintenance: { bg: 'bg-primary-subtle', text: 'text-primary', label: t('maintenance') },
});

const criticalityColors: Record<string, { bg: string; text: string }> = {
  critical: { bg: 'bg-error-subtle', text: 'text-error' },
  high: { bg: 'bg-warning-subtle', text: 'text-warning' },
  medium: { bg: 'bg-warning-subtle', text: 'text-warning' },
  low: { bg: 'bg-primary-subtle', text: 'text-primary' },
};

const stateColors: Record<string, { bg: string; text: string }> = {
  new: { bg: 'bg-primary-subtle', text: 'text-primary' },
  in_progress: { bg: 'bg-warning-subtle', text: 'text-warning' },
  pending: { bg: 'bg-primary-subtle', text: 'text-primary' },
  resolved: { bg: 'bg-success-subtle', text: 'text-success' },
  scheduled: { bg: 'bg-primary-subtle', text: 'text-primary' },
};

const getHealthScoreColor = (score: number) => {
  if (score >= 90) return 'text-success';
  if (score >= 70) return 'text-warning';
  if (score >= 50) return 'text-warning';
  return 'text-error';
};

export default function ApplicationDetailPage() {
  const locale = useLocale();
  const t = useTranslations('applications.detail');
  const statusColors = useMemo(() => makeStatusColors(t), [t]);
  const params = useParams();
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<'overview' | 'issues' | 'changes' | 'health'>('overview');

  const appId = params.id as string;
  const { data: app, isLoading, error } = useApplication(appId);
  const { data: healthData } = useApplicationHealth(appId);
  const [issuePage, setIssuePage] = useState(1);
  const [changePage, setChangePage] = useState(1);
  const applicationId = app?.id;
  const { data: issuesData, isError: issuesFailed } = useIssues({ applicationId, limit: 10, page: issuePage }, !!applicationId && activeTab === 'issues');
  const { data: changesData, isError: changesFailed } = useChanges({ applicationId, limit: 10, page: changePage }, !!applicationId && activeTab === 'changes');
  const { data: openIssues } = useIssues({ applicationId, activeOnly: true, limit: 1 }, !!applicationId);
  const { data: pendingChanges } = useChanges({ applicationId, activeOnly: true, limit: 1 }, !!applicationId);
  const relatedIssues = issuesData?.data || [];
  const relatedChanges = changesData?.data || [];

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

  if (error || !app) {
    return (
      
      <div className="flex flex-col items-center justify-center h-64">
        <AlertCircle className="h-12 w-12 text-error mb-4" />
        <h2 className="text-xl font-semibold text-foreground mb-2">{t('applicationNotFound')}</h2>
        <p className="text-muted mb-4">{t('theApplicationYoureLookingForDoesnt')}</p>
        <Button onClick={() => router.push('/applications')}>{t('backToApplications')}</Button>
      </div>
    );
  }

  // Use app data with fallbacks for optional fields
  const healthScore = app.health_score ?? healthData?.score ?? 0;
  const healthTrend = healthData?.trend ?? 0;
  const status: string = app.status || 'active';

  return (
    
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center space-x-4">
          <button
            aria-label={t('backToPreviousPage')}
            onClick={() => router.back()}
            className="p-2 hover:bg-surface-hover rounded-md"
          >
            <ArrowLeft className="h-5 w-5 text-secondary" />
          </button>
          <div className="h-12 w-12 rounded-lg bg-primary-subtle flex items-center justify-center">
            <Server className="h-6 w-6 text-primary" />
          </div>
          <div>
            <div className="flex items-center space-x-3">
              <h1 className="text-2xl font-bold text-foreground"><RecordBreadcrumb name={app.name} />{app.name}</h1>
              {app.criticality && (
                
                <span
                  className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                    criticalityColors[app.criticality]?.bg || 'bg-background'
                  } ${criticalityColors[app.criticality]?.text || 'text-secondary'}`}
                >
                  {app.criticality.charAt(0).toUpperCase() + app.criticality.slice(1)}
                </span>
              )}
              <span
                className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                  statusColors[status]?.bg || 'bg-background'
                } ${statusColors[status]?.text || 'text-secondary'}`}
              >
                {status === 'active' && <CheckCircle className="h-3 w-3 me-1" />}
                {status === 'deprecated' && <AlertTriangle className="h-3 w-3 me-1" />}
                {statusColors[status]?.label || status}
              </span>
            </div>
          </div>
        </div>
        <div className="flex items-center space-x-2">
          <Link href={`/applications/${params.id}/edit`}>
            <Button variant="outline">
              <Edit className="h-4 w-4 me-2" />
              {t('edit')}
            </Button>
          </Link>
          <Button variant="outline">
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {/* Health Score Banner */}
      <div className="bg-surface rounded-lg shadow-sm p-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-6">
            <div>
              <p className="text-sm text-muted">{t('healthScore')}</p>
              <div className="flex items-center">
                <span className={`text-4xl font-bold ${getHealthScoreColor(healthScore)}`}>
                  {healthScore}%
                </span>
                {healthTrend !== 0 && (
                  
                  <span
                    className={`ms-2 flex items-center text-sm ${
                      healthTrend > 0 ? 'text-success' : 'text-error'
                    }`}
                  >
                    {healthTrend > 0 ? (
                      <TrendingUp className="h-4 w-4 me-1" />
                    ) : (
                      <TrendingDown className="h-4 w-4 me-1" />
                    )}
                    {Math.abs(healthTrend)}%
                  </span>
                )}
              </div>
            </div>
            <div className="h-12 border-s border-border" />
            <div>
              <p className="text-sm text-muted">{t('openIssues')}</p>
              <p className="text-2xl font-semibold text-foreground">
                {openIssues?.pagination?.total ?? '…'}
              </p>
            </div>
            <div>
              <p className="text-sm text-muted">{t('pendingChanges')}</p>
              <p className="text-2xl font-semibold text-foreground">{pendingChanges?.pagination?.total ?? '…'}</p>
            </div>
          </div>
          <div className="flex space-x-2">
            <Link href={`/issues/new?application=${params.id}`}>
              <Button size="sm">{t('reportIssue')}</Button>
            </Link>
            <Link href={`/changes/new?application=${params.id}`}>
              <Button size="sm" variant="outline">{t('requestChange')}</Button>
            </Link>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="border-b border-border">
        <nav className="-mb-px flex space-x-8">
          {['overview', 'issues', 'changes', 'health'].map((tab) => (
            
            <button
              key={tab}
              onClick={() => setActiveTab(tab as typeof activeTab)}
              className={`py-4 px-1 border-b-2 font-medium text-sm capitalize ${
                activeTab === tab
                  ? 'border-primary text-primary'
                  : 'border-transparent text-muted hover:text-secondary hover:border-border'
              }`}
            >
              {tab}
            </button>
          ))}
        </nav>
      </div>

      {/* Tab Content */}
      {activeTab === 'overview' && (
        
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-6">
            <div className="bg-surface rounded-lg shadow-sm p-6">
              <h2 className="text-lg font-semibold text-foreground mb-4">{t('description')}</h2>
              <RichText className="text-secondary" value={app.description} />
            </div>

            {app.metadata && (app.metadata as Record<string, string>).url && (
              
              <div className="bg-surface rounded-lg shadow-sm p-6">
                <h2 className="text-lg font-semibold text-foreground mb-4">{t('quickLinks')}</h2>
                <div className="space-y-3">
                  <a
                    href={(app.metadata as Record<string, string>).url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center text-primary hover:text-primary-hover"
                  >
                    <ExternalLink className="h-4 w-4 me-2" />
                    {t('applicationUrl')}
                  </a>
                </div>
              </div>
            )}
          </div>

          <div className="space-y-6">
            <div className="bg-surface rounded-lg shadow-sm p-6">
              <h2 className="text-lg font-semibold text-foreground mb-4">{t('details')}</h2>
              <dl className="space-y-4">
                {app.owner_user_name && (
                  
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('owner')}</dt>
                    <dd className="mt-1 flex items-center">
                      <div className="h-8 w-8 rounded-full bg-surface-hover flex items-center justify-center text-sm font-medium text-secondary">
                        {app.owner_user_name.charAt(0)}
                      </div>
                      <div className="ms-2">
                        <p className="text-sm font-medium text-foreground">{app.owner_user_name}</p>
                        {app.owner_user_email &&  <p className="text-xs text-muted">{app.owner_user_email}</p>}
                      </div>
                    </dd>
                  </div>
                )}
                {app.support_group_name && (
                  
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('supportGroup')}</dt>
                    <dd className="mt-1 flex items-center text-sm text-foreground">
                      <Users className="h-4 w-4 me-2 text-muted" />
                      {app.support_group_name}
                    </dd>
                  </div>
                )}
                {app.lifecycle_stage && (
                  
                  <div>
                    <dt className="text-sm font-medium text-muted">{t('lifecycleStage')}</dt>
                    <dd className="mt-1 text-sm text-foreground capitalize">{app.lifecycle_stage.replace('_', ' ')}</dd>
                  </div>
                )}
                <div>
                  <dt className="text-sm font-medium text-muted">{t('lastUpdated')}</dt>
                  <dd className="mt-1 text-sm text-foreground">{formatDate(app.updated_at)}</dd>
                </div>
              </dl>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'issues' && (
        
        <div className="bg-surface rounded-lg shadow-sm overflow-hidden">
          <div className="px-6 py-4 border-b border-border flex items-center justify-between">
            <h2 className="text-lg font-semibold text-foreground">{t('relatedIssues')}</h2>
            <Link href={`/issues/new?application=${params.id}`}>
              <Button size="sm">{t('newIssue')}</Button>
            </Link>
          </div>
          {issuesFailed ?  <p className="p-6 text-error" role="alert">{t('couldNotLoadRelatedIssues')}</p> : relatedIssues.length > 0 ? (
            
            <ul className="divide-y divide-border">
              {relatedIssues.map((issue: { id: string; issue_number: string; title: string; status: string }) => (
                
                <li key={issue.id}>
                  <Link
                    href={`/issues/${issue.id}`}
                    className="block hover:bg-surface-hover px-6 py-4"
                  >
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm font-medium text-primary">{issue.issue_number}</p>
                        <p className="text-sm text-foreground mt-1">{issue.title}</p>
                      </div>
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                          stateColors[issue.status]?.bg || 'bg-background'
                        } ${stateColors[issue.status]?.text || 'text-secondary'}`}
                      >
                        {issue.status.replace('_', ' ')}
                      </span>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            
            <div className="text-center py-12">
              <p className="text-muted">{t('noRelatedIssues')}</p>
            </div>
          )}
          {issuesData?.pagination?.totalPages > 1 &&  <div className="flex items-center justify-end gap-3 border-t border-border p-3">
            <Button variant="outline" size="sm" disabled={issuePage <= 1} onClick={() => setIssuePage(issuePage - 1)}>{t('previous')}</Button>
            <span>{t('pageIssuepageOfTotalpages', { issuePage, totalPages: issuesData.pagination.totalPages })}</span>
            <Button variant="outline" size="sm" disabled={issuePage >= issuesData.pagination.totalPages} onClick={() => setIssuePage(issuePage + 1)}>{t('next')}</Button>
          </div>}
        </div>
      )}

      {activeTab === 'changes' && (
        
        <div className="bg-surface rounded-lg shadow-sm overflow-hidden">
          <div className="px-6 py-4 border-b border-border flex items-center justify-between">
            <h2 className="text-lg font-semibold text-foreground">{t('relatedChanges')}</h2>
            <Link href={`/changes/new?application=${params.id}`}>
              <Button size="sm">{t('newChange')}</Button>
            </Link>
          </div>
          {changesFailed ?  <p className="p-6 text-error" role="alert">{t('couldNotLoadRelatedChanges')}</p> : relatedChanges.length > 0 ? (
            
            <ul className="divide-y divide-border">
              {relatedChanges.map((change: { id: string; change_number: string; title: string; status: string; planned_start: string }) => (
                
                <li key={change.id}>
                  <Link
                    href={`/changes/${change.id}`}
                    className="block hover:bg-surface-hover px-6 py-4"
                  >
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm font-medium text-primary">{change.change_number}</p>
                        <p className="text-sm text-foreground mt-1">{change.title}</p>
                        {change.planned_start && (
                          
                          <p className="text-xs text-muted mt-1">
                            {t('scheduledDate', { date: formatDate(change.planned_start) })}
                          </p>
                        )}
                      </div>
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                          stateColors[change.status]?.bg || 'bg-background'
                        } ${stateColors[change.status]?.text || 'text-secondary'}`}
                      >
                        {change.status.replace('_', ' ')}
                      </span>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            
            <div className="text-center py-12">
              <p className="text-muted">{t('noRelatedChanges')}</p>
            </div>
          )}
          {changesData?.pagination?.totalPages > 1 &&  <div className="flex items-center justify-end gap-3 border-t border-border p-3">
            <Button variant="outline" size="sm" disabled={changePage <= 1} onClick={() => setChangePage(changePage - 1)}>{t('previous')}</Button>
            <span>{t('pageChangepageOfTotalpages', { changePage, totalPages: changesData.pagination.totalPages })}</span>
            <Button variant="outline" size="sm" disabled={changePage >= changesData.pagination.totalPages} onClick={() => setChangePage(changePage + 1)}>{t('next')}</Button>
          </div>}
        </div>
      )}

      {activeTab === 'health' && (
        
        <div className="bg-surface rounded-lg shadow-sm p-6">
          <h2 className="text-lg font-semibold text-foreground mb-4">{t('healthHistory')}</h2>
          <div className="space-y-4">
            {healthData?.history && healthData.history.length > 0 ? (
              healthData.history.map((entry: { date: string; score: number }) => (
                
                <div key={entry.date} className="flex items-center">
                  <span className="w-24 text-sm text-muted">{entry.date}</span>
                  <div className="flex-1 mx-4">
                    <div className="w-full bg-surface-hover rounded-full h-2">
                      <div
                        className={`h-2 rounded-full ${
                          entry.score >= 90
                            ? 'bg-success'
                            : entry.score >= 70
                            ? 'bg-warning'
                            : 'bg-error'
                        }`}
                        style={{ width: `${entry.score}%` }}
                      />
                    </div>
                  </div>
                  <span className={`w-12 text-sm font-medium ${getHealthScoreColor(entry.score)}`}>
                    {entry.score}%
                  </span>
                </div>
              ))
            ) : (
              
              <p className="text-sm text-muted">{t('noHealthHistoryAvailable')}</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
