import { useValueLabel } from '@/i18n/values';
import { useTranslations } from 'next-intl';
export interface PriorityCount { priority: string; count: number; }
const order = ['critical', 'high', 'medium', 'low'];
const colors: Record<string, string> = { critical: '#cd6267', high: '#dc9261', medium: '#d8b556', low: '#61a695' };

export function PriorityMix({ data }: { data: PriorityCount[] }) {
  const t = useTranslations('dashboard.priorityMix');
  const valueLabel = useValueLabel();
  const priorities = [...order, ...data.map(d => d.priority).filter(priority => !order.includes(priority))];
  const counts = priorities.map(priority => ({
    priority, count: Number(data.find(item => item.priority === priority)?.count || 0),
    color: colors[priority] ?? '#8193a5',
  }));
  const total = counts.reduce((sum, item) => sum + item.count, 0);
  return (
    <>
      <div className="priority-total"><strong>{total}</strong><span>{t('openIssues')}</span></div>
      <div className="priority-strip" aria-hidden="true">{counts.filter(item => item.count > 0).map(item =>
        <div key={item.priority} style={{ flex: item.count, background: item.color }} />)}</div>
      <dl className="priority-rows">{counts.map(({ priority, count, color }) =>
        <div key={priority}><dt><i style={{ background: color }} />{valueLabel(priority)}</dt><dd>{count}<small>{total ? Math.round(count / total * 100) : 0}%</small></dd></div>
      )}</dl>
    </>
  );
}
