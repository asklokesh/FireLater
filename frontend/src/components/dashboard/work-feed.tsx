import { useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, CalendarDays, CheckCircle2, CircleAlert, GitBranch, Inbox, ListFilter } from 'lucide-react';

export interface ActivityRecord { id: string; type: string; reference_id: string; title: string; status: string; created_at: string; }
export interface ChangeRecord { id: string; reference_id?: string; change_id?: string; title: string; risk_level: string; scheduled_start: string; application_name?: string; }

const recordPaths: Record<string, string> = { issue: '/issues', change: '/changes', request: '/requests' };
const date = (value: string, options: Intl.DateTimeFormatOptions) => new Date(value).toLocaleDateString('en-US', options);
const label = (value: string) => value.replaceAll('_', ' ');

export function ActivityFeed({ records, loading, failed, initialType = 'all' }: { records: ActivityRecord[]; loading: boolean; failed: boolean; initialType?: string }) {
  const [filter, setFilter] = useState(initialType);
  const visible = records.filter(record => filter === 'all' || record.type === filter).slice(0, 6);
  return (
    <section className="overview-panel">
      <div className="overview-panel-head"><div><h2>Recent activity</h2><p>Work created in the last 7 days</p></div>
        <label className="overview-select"><ListFilter size={14} /><select aria-label="Filter activity type" value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="all">All types</option><option value="issue">Issues</option><option value="change">Changes</option><option value="request">Requests</option>
        </select></label>
      </div>
      {loading || failed || !visible.length ? <p className="overview-empty">{loading ? 'Loading activity…' : failed ? 'Could not load recent activity.' : 'No recent activity for this selection.'}</p> :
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
  return (
    <section className="overview-panel">
      <div className="overview-panel-head"><div><h2>Change schedule</h2><p>Planned for the next 7 days</p></div>
        <Link className="overview-text-link" href="/changes/calendar" aria-label="Open change calendar"><CalendarDays size={17} /></Link>
      </div>
      {loading || failed || !records.length ? <div className="overview-empty"><CheckCircle2 size={22} aria-hidden="true" /><p>{loading ? 'Loading changes…' : failed ? 'Could not load the schedule.' : 'No changes scheduled this week.'}</p></div> :
        <ul className="work-feed">{records.slice(0, 4).map(record => <li key={record.id}><Link href={'/changes/' + encodeURIComponent(record.id)}>
          <span className="change-day"><small>{date(record.scheduled_start, { month: 'short' })}</small><b>{date(record.scheduled_start, { day: 'numeric' })}</b></span>
          <span className="work-feed-text"><strong>{record.title}</strong><small>{record.reference_id || record.change_id} <span>·</span> {record.risk_level} risk</small></span><ArrowUpRight size={14} className="text-muted shrink-0" />
        </Link></li>)}</ul>}
    </section>
  );
}
