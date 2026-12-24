import { useValueLabel } from '@/i18n/values';
import { activeLocale } from '@/i18n/active';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, CalendarDays, CheckCircle2, CircleAlert, GitBranch, Inbox, ListFilter } from 'lucide-react';

export interface ActivityRecord { id: string; type: string; reference_id: string; title: string; status: string; created_at: string; }
export interface ChangeRecord { id: string; reference_id?: string; change_id?: string; title: string; risk_level: string; scheduled_start: string; application_name?: string; }

const recordPaths: Record<string, string> = { issue: '/issues', change: '/changes', request: '/requests' };
const date = (value: string, options: Intl.DateTimeFormatOptions) => new Date(value).toLocaleDateString(activeLocale(), options);

export function ActivityFeed({ records, loading, failed, initialType = 'all' }: { records: ActivityRecord[]; loading: boolean; failed: boolean; initialType?: string }) {
  const t = useTranslations('dashboard.workFeed');
  const label = useValueLabel();
  const [filter, setFilter] = useState(initialType);
  const visible = records.filter(record => filter === 'all' || record.type === filter).slice(0, 6);
  return (
    <section className="overview-panel">
      <div className="overview-panel-head"><div><h2>{t('recentActivity')}</h2><p>{t('workCreatedInTheLast7')}</p></div>
        <label className="overview-select"><ListFilter size={14} /><select aria-label={t('filterActivityType')} value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="all">{t('allTypes')}</option><option value="issue">{t('issues')}</option><option value="change">{t('changes')}</option><option value="request">{t('requests')}</option>
        </select></label>
      </div>
      {loading || failed || !visible.length ? <p className="overview-empty">{loading ? t('loadingActivity') : failed ? t('couldNotLoadRecentActivity') : t('noRecentActivityForThisSelection')}</p> :
        <ul className="work-feed">{visible.map(record => {
          const Icon = record.type === 'issue' ? CircleAlert : record.type === 'change' ? GitBranch : Inbox;
          return <li key={record.type + record.id}><Link href={`${recordPaths[record.type]}/${encodeURIComponent(record.id)}`}>
            <span className={`work-feed-icon work-${record.type}`}><Icon size={16} /></span>
            <span className="work-feed-text"><strong>{record.title}</strong><small>{record.reference_id} <span>·</span> {date(record.created_at, { month: 'short', day: 'numeric' })}</small></span>
            <span className="work-status">{label(record.status)}</span>
          </Link></li>;
        })}</ul>}
    </section>
  );
}

export function ChangeSchedule({ records, loading, failed }: { records: ChangeRecord[]; loading: boolean; failed: boolean }) {
  const t = useTranslations('dashboard.workFeed');
  const label = useValueLabel();
  return (
    <section className="overview-panel">
      <div className="overview-panel-head"><div><h2>{t('changeSchedule')}</h2><p>{t('plannedForTheNext7Days')}</p></div>
        <Link className="overview-text-link" href="/changes/calendar" aria-label={t('openChangeCalendar')}><CalendarDays size={17} /></Link>
      </div>
      {loading || failed || !records.length ? <div className="overview-empty"><CheckCircle2 size={22} aria-hidden="true" /><p>{loading ? t('loadingChanges') : failed ? t('couldNotLoadTheSchedule') : t('noChangesScheduledThisWeek')}</p></div> :
        <ul className="work-feed">{records.slice(0, 4).map(record => <li key={record.id}><Link href={'/changes/' + encodeURIComponent(record.id)}>
          <span className="change-day"><small>{date(record.scheduled_start, { month: 'short' })}</small><b>{date(record.scheduled_start, { day: 'numeric' })}</b></span>
          <span className="work-feed-text"><strong>{record.title}</strong><small>{record.reference_id || record.change_id} <span>·</span>{' '}{t('risklevelRisk', { riskLevel: label(record.risk_level) })}</small></span><ArrowUpRight size={14} className="text-muted shrink-0" />
        </Link></li>)}</ul>}
    </section>
  );
}
