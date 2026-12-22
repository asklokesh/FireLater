'use client';

import { RecordBreadcrumb } from '@/components/layout/workspace-breadcrumbs';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, ChevronRight } from 'lucide-react';
import { reportsApi } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

type Frequency = 'daily' | 'weekly' | 'monthly' | 'custom';
type Method = 'workspace' | 'email' | 'slack' | 'webhook';
const selectStyle = 'mt-1 w-full border border-border-strong rounded-lg px-3 py-2 bg-surface text-sm';
export default function ScheduleReportPage() {
  const { id, scheduleId } = useParams<{ id: string; scheduleId?: string[] }>();
  const current = scheduleId?.[0];
  const template = useQuery({ queryKey: ['report-template', id], queryFn: () => reportsApi.getTemplate(id) });
  const schedule = useQuery({
    queryKey: ['report-schedule', current],
    queryFn: () => reportsApi.getSchedule(current!),
    enabled: Boolean(current),
  });
  if (template.isLoading || (current && schedule.isLoading)) return <p>Loading report…</p>;
  if (template.isError || (current && (schedule.isError || schedule.data?.template_id !== id)))
    return (
      <p role="alert">
        Report or schedule unavailable.{' '}
        <Link className="text-primary" href="/reports">
          Back to reports
        </Link>
      </p>
    );
  return <ScheduleForm key={current || id} id={id} current={current} templateName={template.data.name} item={schedule.data} />;
}

type Schedule = { name: string; schedule_type: Frequency; cron_expression?: string; timezone: string; delivery_method: Method;
  output_format: string; slack_channel?: string; webhook_url?: string; recipients: string[] };
function ScheduleForm({ id, current, templateName, item }: { id: string; current?: string; templateName: string; item?: Schedule }) {
  const router = useRouter();
  const client = useQueryClient();
  const [name, setName] = useState(item?.name || '');
  const [frequency, setFrequency] = useState<Frequency>(item?.schedule_type || 'daily');
  const [cron, setCron] = useState(item?.cron_expression || '0 8 * * *');
  const [timezone, setTimezone] = useState(item?.timezone || 'UTC');
  const [method, setMethod] = useState<Method>(item?.delivery_method || 'workspace');
  const [destination, setDestination] = useState(item?.delivery_method === 'email' ? item.recipients.join(', ') : item?.slack_channel || item?.webhook_url || '');
  const [format, setFormat] = useState(item?.output_format || 'csv');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const data = {
        name: name.trim(),
        templateId: id,
        scheduleType: frequency,
        cronExpression: frequency === 'custom' ? cron : undefined,
        timezone,
        deliveryMethod: method,
        recipients:
          method === 'email'
            ? destination
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
            : [],
        slackChannel: method === 'slack' ? destination : undefined,
        webhookUrl: method === 'webhook' ? destination : undefined,
        outputFormat: format,
      };
      if (current) await reportsApi.updateSchedule(current, data);
      else await reportsApi.createSchedule(data);
      await client.invalidateQueries({ queryKey: ['reports'] });
      router.push('/reports?tab=scheduled');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save schedule');
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="max-w-2xl space-y-5">
      <div className="text-sm flex items-center gap-2 text-secondary">
        <Link href="/reports">Reports</Link>
        <ChevronRight size={14} />
        {templateName}
      </div>
      <h1 className="text-3xl"><RecordBreadcrumb name={templateName} />{current ? 'Edit report schedule' : 'Schedule a report'}</h1>
      <form onSubmit={submit} className="bg-surface border border-border rounded-xl p-5 space-y-4">
        <Input
          id="schedule-name"
          label="Schedule name"
          required
          maxLength={255}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="text-sm">
            Frequency
            <select
              className={selectStyle}
              value={frequency}
              onChange={(e) => setFrequency(e.target.value as Frequency)}
            >
              <option value="daily">Daily at 08:00</option>
              <option value="weekly">Mondays at 08:00</option>
              <option value="monthly">First of each month at 08:00</option>
              <option value="custom">Custom cron expression</option>
            </select>
          </label>
          <Input
            id="schedule-zone"
            label="Time zone"
            value={timezone}
            required
            onChange={(e) => setTimezone(e.target.value)}
          />
        </div>
        {frequency === 'custom' && (
          <Input
            id="cron"
            label="Cron expression"
            required
            value={cron}
            onChange={(e) => setCron(e.target.value)}
          />
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="text-sm">
            Delivery method
            <select
              className={selectStyle}
              value={method}
              onChange={(e) => {
                setMethod(e.target.value as Method);
                setDestination('');
              }}
            >
              <option value="workspace">Workspace history</option>
              <option value="email">Email</option>
              <option value="webhook">Webhook</option>
              <option value="slack">Slack</option>
            </select>
          </label>
          <label className="text-sm">
            Format
            <select className={selectStyle} value={format} onChange={(e) => setFormat(e.target.value)}>
              {['csv', 'json', 'pdf', 'excel'].map((f) => (
                <option value={f} key={f}>
                  {f.toUpperCase()}
                </option>
              ))}
            </select>
          </label>
        </div>
        {method !== 'workspace' && (
          <Input
            id="recipients"
            label={
              method === 'email' ? 'Email recipients' : method === 'slack' ? 'Slack channel' : 'Webhook URL'
            }
            type={method === 'email' ? 'email' : method === 'webhook' ? 'url' : 'text'}
            placeholder={method === 'email' ? 'ops@example.com, team@example.com' : undefined}
            multiple={method === 'email'}
            required
            value={destination}
            onChange={(e) => setDestination(e.target.value)}
          />
        )}
        {error && (
          <p role="alert" className="text-error text-sm">
            {error}
          </p>
        )}
        <div className="flex items-center gap-4">
          <Button type="submit" isLoading={saving}>
            <CalendarClock size={16} />
            Save schedule
          </Button>
          <Link href="/reports" className="text-sm text-secondary">
            Cancel
          </Link>
        </div>
      </form>
    </div>
  );
}
