'use client';

import { useLocale, useTranslations } from 'next-intl';

import { Fragment, Suspense, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  DashboardViewControls,
  defaultPanels,
  defaultSources,
  useDashboardViews,
} from '@/components/dashboard/dashboard-views';
import {
  Activity,
  ArrowUpRight,
  CalendarDays,
  CircleAlert,
  GitBranch,
  Inbox,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
  type LucideIcon,
} from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import {
  useDashboard,
  useIssuesByPriority,
  useIssueTrends,
  useRecentActivity,
  useUpcomingChanges,
} from '@/hooks/useApi';
import { ChangeVolume, IssueVolume } from '@/components/dashboard/issue-volume';
import { PriorityMix } from '@/components/dashboard/priority-mix';
import { ActivityFeed, ChangeSchedule } from '@/components/dashboard/work-feed';
import { useAuthStore } from '@/stores/auth';
import MyWorkPage from '../my-work/page';
import './overview.css';

interface Metric {
  label: string;
  value: number;
  detail: string;
  href: string;
  icon: LucideIcon;
  tone: string;
}

export default function DashboardPage() {
  const t = useTranslations('dashboard.list');
  const user = useAuthStore((state) => state.user);
  if (
    user &&
    !user.roles.includes('admin') &&
    !user.permissions?.some((p) => ['dashboard:read', 'dashboards:read'].includes(p))
  ) {
    return <MyWorkPage />;
  }
  return (
    
    <Suspense fallback={<div aria-busy="true">{t('loadingDashboard')}</div>}>
      <DashboardContent />
    </Suspense>
  );
}
function DashboardContent() {
  const locale = useLocale();
  const t = useTranslations('dashboard.list');
  const params = useSearchParams();
  const id = params?.get('view') ?? '';
  const views = useDashboardViews();
  const view = views.data?.find((item) => item.id === id);
  const panels = view?.widgets ?? defaultPanels;
  const sources = view?.sources ?? defaultSources;
  const showChanges = sources.volume === 'changes';
  function selectView(next: string) {
    const url = new URL(window.location.href);
    if (next) url.searchParams.set('view', next);
    else url.searchParams.delete('view');
    window.history.pushState(null, '', url);
    setPeriod(null);
  }
  const [live, setLive] = useState(true);
  const [period, setPeriod] = useState<{ id: string; days: number } | null>(null);
  const days = period?.id === id ? period.days : (view?.days ?? 14);
  const client = useQueryClient();
  const options = { refetchInterval: live ? 30_000 : (false as const) };
  const overview = useDashboard(options);
  const trends = useIssueTrends(
    days,
    panels.includes('volume') && !showChanges ? options : { enabled: false },
  );
  const priorities = useIssuesByPriority(panels.includes('priorities') ? options : { enabled: false });
  const activity = useRecentActivity(40, panels.includes('activity') ? options : { enabled: false });
  const schedule = useUpcomingChanges(7, panels.includes('changes') ? options : { enabled: false });
  const [updating, setUpdating] = useState(false);
  async function refresh() {
    setUpdating(true);
    try {
      await client.invalidateQueries({ queryKey: ['dashboard'] });
    } finally {
      setUpdating(false);
    }
  }
  const data = overview.data;
  const critical = Number(data?.issues?.critical_open ?? 0);
  const scheduled = Number(data?.changes?.scheduled ?? 0);
  const health = data?.health?.avg_score;
  const metric: Metric[] = [
    {
      label: t('openIssues'),
      value: Number(data?.issues?.open ?? 0),
      detail: `${critical} critical`,
      href: '/issues',
      icon: CircleAlert,
      tone: 'coral',
    },
    {
      label: t('activeChanges'),
      value: scheduled + Number(data?.changes?.in_progress ?? 0),
      detail: `${scheduled} scheduled`,
      href: '/changes',
      icon: GitBranch,
      tone: 'lavender',
    },
    {
      label: t('activeRequests'),
      value: Number(data?.requests?.pending ?? 0),
      detail: t('valueOpenedIn30Days', { value: Number(data?.requests?.total ?? 0) }),
      href: '/requests',
      icon: Inbox,
      tone: 'blue',
    },
  ];
  const content = {
    volume: (
      
      <section className="overview-panel">
        <div className="overview-panel-head">
          <div>
            <h2>{showChanges ? t('changeVolume') : t('issueVolume')}</h2>
            <p>
              {showChanges
                ? t('createdAndSuccessfulChangesByCreation')
                : t('createdAndResolvedIssuesOverTime')}
            </p>
          </div>
          <label className="overview-select">
            <CalendarDays size={13} />
            <select
              aria-label={showChanges ? t('changeVolumePeriod') : t('issueVolumePeriod')}
              value={days}
              onChange={(e) => setPeriod({ id, days: Number(e.target.value) })}
            >
              <option value={7}>{t('n7Days')}</option>
              <option value={14}>{t('n14Days')}</option>
              <option value={30}>{t('n30Days')}</option>
            </select>
          </label>
        </div>
        {showChanges ? (
          <ChangeVolume days={days} live={live} />
        ) : trends.isLoading || trends.isError ? (
          
          <p className="overview-empty">
            {trends.isLoading ? t('loadingTrends') : t('couldNotLoadIssueVolume')}
          </p>
        ) : (
          <IssueVolume data={trends.data?.trends ?? []} />
        )}
      </section>
    ),
    priorities: (
      
      <section className="overview-panel">
        <div className="overview-panel-head">
          <div>
            <h2>{t('priorityDistribution')}</h2>
            <p>{t('currentOpenWorkloadBySeverity')}</p>
          </div>
          <Link className="overview-text-link" href="/issues" aria-label={t('viewAllIssues')}>
            <ArrowUpRight size={16} />
          </Link>
        </div>
        {priorities.isLoading || priorities.isError ? (
          
          <p className="overview-empty">
            {priorities.isLoading ? t('loadingPriorities') : t('couldNotLoadPriorityDistribution')}
          </p>
        ) : (
          <PriorityMix data={priorities.data?.data ?? []} />
        )}
      </section>
    ),
    activity: (
      <ActivityFeed
        key={id + sources.activity}
        initialType={sources.activity}
        records={activity.data?.activity ?? []}
        loading={activity.isLoading}
        failed={activity.isError}
      />
    ),
    changes: (
      <ChangeSchedule
        records={schedule.data?.changes ?? []}
        loading={schedule.isLoading}
        failed={schedule.isError}
      />
    ),
  };
  return (
    
    <div className="operations-overview">
      <div className="overview-heading">
        <div>
          <p className="overview-date">
            <CalendarDays size={13} />
            {new Date().toLocaleDateString(locale, {
              weekday: 'long',
              month: 'long',
              day: 'numeric',
              year: 'numeric',
            })}
          </p>
          <h1>{view?.name ?? t('operationsOverview')}</h1>
          <p className="overview-intro">{t('serviceHealthWorkQueuesAndUpcoming')}</p>
        </div>
        <div className="overview-actions">
          <DashboardViewControls views={views.data ?? []} view={view} select={selectView} />
          <div className="overview-live-controls">
            <button
              aria-pressed={live}
              title={live ? t('pauseAutomaticRefresh') : t('resumeAutomaticRefresh')}
              onClick={() => setLive(!live)}
            >
              {live ? <i /> : <Play size={11} />} {live ? t('live') : t('paused')}
              {live && <Pause size={10} />}
            </button>
            <button
              aria-label={t('refreshDashboard')}
              title={t('refreshDashboard')}
              onClick={refresh}
              disabled={updating}
            >
              <RefreshCw size={14} className={updating ? 'animate-spin' : ''} />
            </button>
          </div>
          <button
            className="overview-ask"
            onClick={() => window.dispatchEvent(new Event('firelater:open-assistant'))}
          >
            <Sparkles size={14} />
            {t('askAssistant')}
          </button>
        </div>
      </div>

      {views.isError && (
        
        <p role="alert" className="overview-error">
          {t('savedViewsCouldNotBeLoaded')}{' '}<button onClick={() => views.refetch()}>{t('retry')}</button>
        </p>
      )}
      {id && views.isSuccess && !view && (
        
        <p role="status" className="overview-error">
          {t('thisViewIsUnavailable')}{' '}<button onClick={() => selectView('')}>{t('openOperationsOverview')}</button>
        </p>
      )}
      {overview.isError && (
        
        <div role="alert" className="overview-error">
          {t('couldNotLoadTheOverviewMetrics')}{' '}<button onClick={refresh}>{t('retry')}</button>
        </div>
      )}
      <div className="overview-metrics" aria-busy={overview.isLoading}>
        <Link className="health-tile" href="/applications">
          <div className="health-radar" aria-hidden="true">
            <div>
              <Activity size={38} strokeWidth={1.4} />
            </div>
          </div>
          <span className="health-label">
            <span className="health-led" />
            {t('applicationHealth')}
          </span>
          <strong>
            {health == null ? '—' : Number(health).toLocaleString(locale)}
            <small>{health != null && '%'}</small>
          </strong>
          <span className="health-caption">
            {overview.isLoading
              ? t('loadingScores')
              : health == null
                ? t('noHealthScoresAvailable')
                : t('fleetAverageValueActiveApps', { value: Number(data?.applications?.total ?? 0) })}
          </span>
        </Link>
        {metric.map(({ label, value, detail, href, icon: Icon, tone }) => (
          
          <Link href={href} key={href} className="metric-tile">
            <div className="metric-top">
              <span className={`metric-icon metric-${tone}`}>
                <Icon size={17} />
              </span>
              <ArrowUpRight size={14} />
            </div>
            <span className="metric-label">{label}</span>
            <strong>{data ? value.toLocaleString(locale) : '—'}</strong>
            <small>{data ? detail : overview.isLoading ? t('loading') : t('unavailable')}</small>
          </Link>
        ))}
      </div>

      <div className="overview-grid">
        {panels.map((panel) => (
          
          <Fragment key={panel}>{content[panel]}</Fragment>
        ))}
      </div>
    </div>
  );
}
