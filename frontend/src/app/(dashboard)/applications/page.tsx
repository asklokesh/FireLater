'use client';

import { useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { richTextPreview } from '@/lib/rich-text';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Plus,
  Search,
  Filter,
  ChevronDown,
  Server,
  Activity,
  AlertTriangle,
  CheckCircle,
  MoreHorizontal,
  Loader2,
  Building2,
  Users,
} from 'lucide-react';
import { HealthDistributionChart } from '@/components/charts/health-distribution-chart';
import { usePermission } from '@/stores/auth';
import { Button } from '@/components/ui/button';
import { useApplications, useHealthDistribution, Application } from '@/hooks/useApi';

function FleetHealth() {
  const t = useTranslations('applications.list');
  const health = useHealthDistribution();
  if (health.isLoading) return  <p role="status" className="p-4">{t('loadingHealthScores')}</p>;
  if (health.isError) return  <p role="alert" className="p-4">{t('couldNotLoadHealthScores')}{' '}<button onClick={() => health.refetch()}>{t('retry')}</button></p>;
  return <HealthDistributionChart data={health.data?.distribution ?? []} title={t('healthScoreDistribution')} />;
}

const makeStatusColors = (t: Translator): Record<string, { bg: string; text: string; label: string }> => ({
  active: { bg: 'bg-success-subtle', text: 'text-success', label: t('active') },
  inactive: { bg: 'bg-background', text: 'text-secondary', label: t('inactive') },
  deprecated: { bg: 'bg-error-subtle', text: 'text-error', label: t('deprecated') },
});

const tierColors: Record<string, { bg: string; text: string; label: string }> = {
  P1: { bg: 'bg-error-subtle', text: 'text-error', label: 'P1 - Critical' },
  P2: { bg: 'bg-warning-subtle', text: 'text-warning', label: 'P2 - High' },
  P3: { bg: 'bg-warning-subtle', text: 'text-warning', label: 'P3 - Medium' },
  P4: { bg: 'bg-primary-subtle', text: 'text-primary', label: 'P4 - Low' },
};

const makeCriticalityLabels = (t: Translator): Record<string, string> => ({
  mission_critical: t('missionCritical'),
  business_critical: t('businessCritical'),
  business_operational: t('businessOperational'),
  administrative: t('administrative'),
});

const makeLifecycleLabels = (t: Translator): Record<string, string> => ({
  development: t('development'),
  staging: t('staging'),
  production: t('production'),
  sunset: t('sunset'),
});

const getHealthScoreColor = (score: number | undefined) => {
  if (score == null) return 'text-muted';
  if (score >= 90) return 'text-success';
  if (score >= 70) return 'text-warning';
  if (score >= 50) return 'text-warning';
  return 'text-error';
};

const getHealthScoreIcon = (score: number | undefined) => {
  if (score == null) return <Activity className="h-5 w-5 text-muted" />;
  if (score >= 90) return <CheckCircle className="h-5 w-5 w-2.5 h-2.5 rounded-full bg-success" />;
  if (score >= 70) return <Activity className="h-5 w-5 w-2.5 h-2.5 rounded-full bg-warning" />;
  return <AlertTriangle className="h-5 w-5 w-2.5 h-2.5 rounded-full bg-error" />;
};

export default function ApplicationsPage() {
  const t = useTranslations('applications.list');
  const statusColors = useMemo(() => makeStatusColors(t), [t]);
  const criticalityLabels = useMemo(() => makeCriticalityLabels(t), [t]);
  const lifecycleLabels = useMemo(() => makeLifecycleLabels(t), [t]);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [tierFilter, setTierFilter] = useState<string>('all');
  const [lifecycleFilter, setLifecycleFilter] = useState<string>('all');
  const [showFilters, setShowFilters] = useState(false);
  const [page, setPage] = useState(1);

  const [showHealth, setShowHealth] = useState(false);
  const canReadHealth = usePermission('dashboards:read');
  const { data, isLoading, error } = useApplications({
    page, per_page: 20, search: searchQuery || undefined, status: statusFilter === 'all' ? undefined : statusFilter,
    tier: tierFilter === 'all' ? undefined : tierFilter, lifecycle_stage: lifecycleFilter === 'all' ? undefined : lifecycleFilter,
  });

  const applications = data?.data ?? [];
  const pagination = data?.pagination ?? { page: 1, limit: 20, total: 0, totalPages: 1 };

  // Keep the displayed rows consistent while a new filtered page is loading.
  const filteredApplications = applications.filter((app: Application) => {
    const matchesSearch = searchQuery === '' ||
      app.name?.toLowerCase().includes(searchQuery.toLowerCase()) ||
      app.app_id?.toLowerCase().includes(searchQuery.toLowerCase()) ||
      richTextPreview(app.description).toLowerCase().includes(searchQuery.toLowerCase());
    const matchesStatus = statusFilter === 'all' || app.status === statusFilter;
    const matchesTier = tierFilter === 'all' || app.tier === tierFilter;
    const matchesLifecycle = lifecycleFilter === 'all' || app.lifecycle_stage === lifecycleFilter;
    return matchesSearch && matchesStatus && matchesTier && matchesLifecycle;
  });

  if (error) {
    return (
      
      <div className="bg-error-subtle border border-border rounded-lg p-6 text-center">
        <Server className="h-12 w-12 text-error mx-auto mb-4" />
        <h3 className="text-lg font-medium text-error mb-2">{t('errorLoadingApplications')}</h3>
        <p className="text-error">{t('pleaseTryRefreshingThePage')}</p>
      </div>
    );
  }

  return (
    
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">{t('applications')}</h1>
          <p className="mt-1 text-sm text-muted">
            {t('manageAndMonitorYourItApplications')}
          </p>
        </div>
        <Link href="/applications/new">
          <Button>
            <Plus className="h-4 w-4 me-2" />
            {t('newApplication')}
          </Button>
        </Link>
      </div>

      {canReadHealth &&  <details className="rounded-lg border border-border bg-surface p-4" onToggle={event=>setShowHealth(event.currentTarget.open)}>
        <summary className="cursor-pointer font-medium">{t('fleetHealthDistribution')}</summary>
        {showHealth && <FleetHealth/>}
      </details>}
      {/* Search and Filters */}
      <div className="bg-surface rounded-lg shadow-sm p-4">
        <div className="flex flex-col sm:flex-row gap-4">
          <div className="flex-1 relative">
            <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted" />
            <input
              type="text"
              placeholder={t('searchByNameIdOrDescription')}
              value={searchQuery}
              onChange={(e) => {setPage(1); setSearchQuery(e.target.value);}}
              className="w-full ps-10 pe-4 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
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
                onChange={(e) => {setPage(1); setStatusFilter(e.target.value);}}
                className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="all">{t('allStatuses')}</option>
                <option value="active">{t('active')}</option>
                <option value="inactive">{t('inactive')}</option>
                <option value="deprecated">{t('deprecated')}</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-secondary mb-1">{t('tier')}</label>
              <select
                value={tierFilter}
                onChange={(e) => {setPage(1); setTierFilter(e.target.value);}}
                className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="all">{t('allTiers')}</option>
                <option value="P1">{t('p1Critical')}</option>
                <option value="P2">{t('p2High')}</option>
                <option value="P3">{t('p3Medium')}</option>
                <option value="P4">{t('p4Low')}</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-secondary mb-1">{t('lifecycleStage')}</label>
              <select
                value={lifecycleFilter}
                onChange={(e) => {setPage(1); setLifecycleFilter(e.target.value);}}
                className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="all">{t('allStages')}</option>
                <option value="development">{t('development')}</option>
                <option value="staging">{t('staging')}</option>
                <option value="production">{t('production')}</option>
                <option value="sunset">{t('sunset')}</option>
              </select>
            </div>
          </div>
        )}
      </div>

      {/* Applications Grid */}
      {isLoading ? (
        
        <div className="flex items-center justify-center h-64">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
          <span className="ms-2 text-muted">{t('loadingApplications')}</span>
        </div>
      ) : (
        
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {filteredApplications.map((app: Application) => {
              const tierStyle = tierColors[app.tier] || tierColors.P3;
              const statusStyle = statusColors[app.status] || statusColors.active;

              return (
                
                <Link
                  key={app.id}
                  href={`/applications/${app.id}`}
                  className="bg-surface rounded-xl shadow-sm hover:shadow-md transition-shadow"
                >
                  <div className="p-6">
                    <div className="flex items-start justify-between">
                      <div className="flex items-center space-x-3">
                        <div className="h-10 w-10 rounded-lg bg-primary-subtle flex items-center justify-center">
                          <Server className="h-5 w-5 text-primary" />
                        </div>
                        <div>
                          <h3 className="text-lg font-semibold text-foreground">{app.name}</h3>
                          <p className="text-sm text-muted">{app.app_id}</p>
                        </div>
                      </div>
                      <button
                        onClick={(e) => {
                          e.preventDefault();
                        }}
                        className="text-muted hover:text-secondary"
                      >
                        <MoreHorizontal className="h-5 w-5" />
                      </button>
                    </div>

                    <p className="mt-3 text-sm text-secondary line-clamp-2">{richTextPreview(app.description) || t('noDescription')}</p>

                    <div className="mt-4 flex items-center justify-between">
                      <div className="flex items-center space-x-2">
                        {getHealthScoreIcon(app.health_score)}
                        <span className={`text-lg font-semibold ${getHealthScoreColor(app.health_score)}`}>
                          {app.health_score != null ? `${app.health_score}%` : 'N/A'}
                        </span>
                      </div>
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${statusStyle.bg} ${statusStyle.text}`}
                      >
                        {statusStyle.label}
                      </span>
                    </div>

                    <div className="mt-4 flex items-center space-x-2">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${tierStyle.bg} ${tierStyle.text}`}>
                        {tierStyle.label}
                      </span>
                      {app.lifecycle_stage && (
                        
                        <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-background text-secondary">
                          {lifecycleLabels[app.lifecycle_stage] || app.lifecycle_stage}
                        </span>
                      )}
                      {app.criticality && (
                        
                        <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-primary-subtle text-primary">
                          {criticalityLabels[app.criticality] || app.criticality}
                        </span>
                      )}
                    </div>

                    <div className="mt-4 pt-4 border-t border-border space-y-2 text-sm">
                      {app.owner_user_name && (
                        
                        <div className="flex items-center text-secondary">
                          <Users className="h-4 w-4 me-2 text-muted" />
                          {t('ownerOwnerusername', { ownerUserName: app.owner_user_name })}
                        </div>
                      )}
                      {app.owner_group_name && (
                        
                        <div className="flex items-center text-secondary">
                          <Building2 className="h-4 w-4 me-2 text-muted" />
                          {t('teamOwnergroupname', { ownerGroupName: app.owner_group_name })}
                        </div>
                      )}
                      {app.support_group_name && (
                        
                        <div className="flex items-center text-secondary">
                          <Users className="h-4 w-4 me-2 text-muted" />
                          {t('supportSupportgroupname', { supportGroupName: app.support_group_name })}
                        </div>
                      )}
                      {app.environment_count != null && app.environment_count > 0 && (
                        
                        <div className="flex items-center text-secondary">
                          <Server className="h-4 w-4 me-2 text-muted" />
                          {t('environmentcountEnvironments', { environmentCount: app.environment_count })}
                        </div>
                      )}
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>

          {filteredApplications.length === 0 && (
            
            <div className="bg-surface rounded-lg shadow-sm p-12 text-center">
              <Server className="h-12 w-12 text-muted mx-auto mb-4" />
              <h3 className="text-lg font-medium text-foreground mb-2">{t('noApplicationsFound')}</h3>
              <p className="text-muted">{t('tryAdjustingYourSearchOrFilters')}</p>
            </div>
          )}

          {/* Pagination */}
          {pagination.totalPages > 1 && (
            
            <div className="flex items-center justify-between">
              <div className="text-sm text-muted">
                {t('showingCountOfTotalApplications', { count: filteredApplications.length, total: pagination.total })}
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
  );
}
