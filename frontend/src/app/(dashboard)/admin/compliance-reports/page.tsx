'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { useAdminLoad } from '../use-admin-load';

import { useMemo, useState, useCallback } from 'react';
import {
  BarChart2,
  Plus,
  Download,
  Loader2,
  XCircle,
  Calendar,
  Clock,
  CheckCircle,
  AlertCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';

type ReportType =
  | 'change_success_rate'
  | 'unauthorized_changes'
  | 'emergency_change_usage'
  | 'sod_violation_attempts'
  | 'access_recertification_status'
  | 'sla_breach_evidence';

interface ReportResult {
  reportType: ReportType;
  generatedAt: string;
  params: { from: string; to: string };
  summary: Record<string, unknown>;
  data: Record<string, unknown>[];
}

interface ReportSchedule {
  id: string;
  report_type: ReportType;
  name: string;
  cadence: 'daily' | 'weekly' | 'monthly' | 'quarterly';
  recipients: string[];
  is_active: boolean;
  last_run_at: string | null;
  created_at: string;
}

interface ReportRun {
  id: string;
  report_type: ReportType;
  status: 'pending' | 'success' | 'failed';
  generated_at: string;
  duration_ms?: number;
}

const makeReportTypeLabels = (t: Translator): Record<ReportType, string> => ({
  change_success_rate: t('changeSuccessRateSoxItgc'),
  unauthorized_changes: t('unauthorizedChangesSox'),
  emergency_change_usage: t('emergencyChangeUsageFfiec'),
  sod_violation_attempts: t('sodViolationAttemptsSox'),
  access_recertification_status: t('accessRecertificationStatusGlba'),
  sla_breach_evidence: t('slaBreachEvidenceDoraFfiec'),
});

const makeCadenceLabels = (t: Translator): Record<string, string> => ({
  daily: t('daily'),
  weekly: t('weekly'),
  monthly: t('monthly'),
  quarterly: t('quarterly'),
});

const statusColors: Record<string, { bg: string; text: string; icon: typeof CheckCircle }> = {
  success: { bg: 'bg-success-subtle', text: 'text-success', icon: CheckCircle },
  pending: { bg: 'bg-warning-subtle', text: 'text-warning', icon: Clock },
  failed: { bg: 'bg-error-subtle', text: 'text-error', icon: AlertCircle },
};

export default function ComplianceReportsPage() {
  const locale = useLocale();
  const t = useTranslations('admin.complianceReports');
  const reportTypeLabels = useMemo(() => makeReportTypeLabels(t), [t]);
  const cadenceLabels = useMemo(() => makeCadenceLabels(t), [t]);
  const [activeTab, setActiveTab] = useState<'generate' | 'schedules' | 'history'>('generate');
  const [error, setError] = useState<string | null>(null);
  const [reportResult, setReportResult] = useState<ReportResult | null>(null);
  const [schedules, setSchedules] = useState<ReportSchedule[]>([]);
  const [runs, setRuns] = useState<ReportRun[]>([]);

  // Generate form state
  const [reportType, setReportType] = useState<ReportType>('change_success_rate');
  const [fromDate, setFromDate] = useState(() => new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10));
  const [toDate, setToDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [isGenerating, setIsGenerating] = useState(false);

  // Schedule modal state
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [scheduleForm, setScheduleForm] = useState({
    reportType: 'change_success_rate' as ReportType,
    name: '',
    cadence: 'weekly' as 'daily' | 'weekly' | 'monthly' | 'quarterly',
    recipients: '',
  });
  const [isSubmittingSchedule, setIsSubmittingSchedule] = useState(false);

  const fetchSchedules = useCallback(() => api.get('/v1/compliance-reports/schedules'), []);
  const fetchRuns = useCallback(() => api.get('/v1/compliance-reports/runs'), []);
  const { loading: schedulesLoading, reload: loadSchedules } = useAdminLoad(
    fetchSchedules,
    response => { setSchedules(response.data.data || []); setError(null); },
    err => setError(err instanceof Error ? err.message : t('failedToLoadSchedules')),
    activeTab === 'schedules',
  );
  const { loading: runsLoading } = useAdminLoad(
    fetchRuns,
    response => { setRuns(response.data.data || []); setError(null); },
    err => setError(err instanceof Error ? err.message : t('failedToLoadRunHistory')),
    activeTab === 'history',
  );

  const handleGenerateReport = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsGenerating(true);

    try {
      const response = await api.post('/v1/compliance-reports/generate', {
        reportType,
        from: fromDate,
        to: toDate,
      });
      setReportResult(response.data);
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToGenerateReport');
      setError(message);
    } finally {
      setIsGenerating(false);
    }
  };

  const handleCreateSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmittingSchedule(true);

    try {
      await api.post('/v1/compliance-reports/schedules', {
        reportType: scheduleForm.reportType,
        name: scheduleForm.name,
        cadence: scheduleForm.cadence,
        recipients: scheduleForm.recipients.split(',').map((e) => e.trim()),
      });
      setShowScheduleModal(false);
      setScheduleForm({
        reportType: 'change_success_rate',
        name: '',
        cadence: 'weekly',
        recipients: '',
      });
      loadSchedules();
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToCreateSchedule');
      setError(message);
    } finally {
      setIsSubmittingSchedule(false);
    }
  };

  const handleToggleSchedule = async (id: string, isActive: boolean) => {
    try {
      await api.patch(`/v1/compliance-reports/schedules/${id}`, { is_active: !isActive });
      loadSchedules();
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToUpdateSchedule');
      setError(message);
    }
  };

  const handleExportCSV = async () => {
    if (!reportResult) return;
    try {
      const response = await api.get('/v1/compliance-reports/export/' + reportResult.reportType, {
        params: { from: reportResult.params.from, to: reportResult.params.to, format: 'csv' },
        responseType: 'blob',
      });
      const url = window.URL.createObjectURL(response.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${reportResult.reportType}-${new Date().toISOString().split('T')[0]}.csv`;
      a.click();
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToExportCsv');
      setError(message);
    }
  };

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString(locale, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  if (schedulesLoading || runsLoading) {
    return (
      
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    
    <div className="space-y-6">
      {error && (
        
        <div className="flex items-center gap-2 p-4 text-sm text-error bg-error-subtle rounded-xl">
          <XCircle className="h-4 w-4" />
          {error}
          <button onClick={() => setError(null)} className="ms-auto text-error hover:text-error">
            {t('dismiss')}
          </button>
        </div>
      )}

      <div>
        <div className="flex items-center gap-2 mb-2">
          <BarChart2 className="h-6 w-6 text-secondary" />
          <h1 className="text-2xl font-bold text-foreground">{t('complianceReports')}</h1>
        </div>
        <p className="text-sm text-muted">{t('soxItgcPciDssFfiecAnd')}</p>
      </div>

      <div className="bg-surface rounded-xl shadow-sm">
        <div className="border-b border-border flex">
          <button
            onClick={() => setActiveTab('generate')}
            className={`flex-1 px-6 py-3 text-sm font-medium border-b-2 ${
              activeTab === 'generate'
                ? 'border-primary text-primary'
                : 'border-transparent text-secondary hover:text-foreground'
            }`}
          >
            {t('generateReport')}
          </button>
          <button
            onClick={() => setActiveTab('schedules')}
            className={`flex-1 px-6 py-3 text-sm font-medium border-b-2 ${
              activeTab === 'schedules'
                ? 'border-primary text-primary'
                : 'border-transparent text-secondary hover:text-foreground'
            }`}
          >
            {t('schedules')}
          </button>
          <button
            onClick={() => setActiveTab('history')}
            className={`flex-1 px-6 py-3 text-sm font-medium border-b-2 ${
              activeTab === 'history'
                ? 'border-primary text-primary'
                : 'border-transparent text-secondary hover:text-foreground'
            }`}
          >
            {t('runHistory')}
          </button>
        </div>

        <div className="p-6">
          {activeTab === 'generate' && (
            
            <div className="space-y-6">
              <form onSubmit={handleGenerateReport} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-secondary mb-1">{t('reportType')}</label>
                  <select
                    value={reportType}
                    onChange={(e) => setReportType(e.target.value as ReportType)}
                    className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                  >
                    {Object.entries(reportTypeLabels).map(([key, label]) => (
                      
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-secondary mb-1">{t('fromDate')}</label>
                    <input
                      type="date"
                      value={fromDate}
                      onChange={(e) => setFromDate(e.target.value)}
                      className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-secondary mb-1">{t('toDate')}</label>
                    <input
                      type="date"
                      value={toDate}
                      onChange={(e) => setToDate(e.target.value)}
                      className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                    />
                  </div>
                </div>

                <Button disabled={isGenerating} className="w-full">
                  {isGenerating && <Loader2 className="h-4 w-4 me-2 animate-spin" />}
                  {t('generateReport')}
                </Button>
              </form>

              {reportResult && (
                
                <div className="space-y-4 border-t border-border pt-6">
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="font-medium text-foreground">{t('reportGenerated')}</h3>
                      <p className="text-sm text-muted">{formatDate(reportResult.generatedAt)}</p>
                    </div>
                    <Button variant="outline" onClick={handleExportCSV}>
                      <Download className="h-4 w-4 me-2" />
                      {t('exportCsv')}
                    </Button>
                  </div>

                  <div className="bg-background rounded-xl p-4 space-y-3">
                    <h4 className="font-medium text-foreground">{t('summary')}</h4>
                    {Object.entries(reportResult.summary).map(([key, value]) => (
                      
                      <div key={key} className="flex justify-between text-sm">
                        <span className="text-secondary">{key}:</span>
                        <span className="font-medium text-foreground">{String(value)}</span>
                      </div>
                    ))}
                  </div>

                  {reportResult.data.length > 0 && (
                    
                    <div className="overflow-x-auto">
                      <table className="min-w-full divide-y divide-border border border-border rounded-xl">
                        <thead className="bg-background">
                          <tr>
                            {Object.keys(reportResult.data[0]).map((key) => (
                              
                              <th
                                key={key}
                                className="px-4 py-2 text-start text-xs font-medium text-secondary uppercase tracking-wider"
                              >
                                {key}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                          {reportResult.data.map((row, idx) => (
                            
                            <tr key={idx} className="hover:bg-surface-hover">
                              {Object.values(row).map((cell, cellIdx) => (
                                
                                <td key={cellIdx} className="px-4 py-2 text-sm text-foreground">
                                  {String(cell)}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {activeTab === 'schedules' && (
            
            <div className="space-y-4">
              <div className="flex justify-end">
                <Button onClick={() => setShowScheduleModal(true)}>
                  <Plus className="h-4 w-4 me-2" />
                  {t('addSchedule')}
                </Button>
              </div>

              {schedules.length === 0 ? (
                
                <div className="text-center py-12">
                  <Calendar className="h-12 w-12 text-muted mx-auto mb-4" />
                  <p className="text-muted">{t('noSchedulesCreatedYet')}</p>
                </div>
              ) : (
                
                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-border">
                    <thead className="bg-background">
                      <tr>
                        <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                          {t('name')}
                        </th>
                        <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                          {t('reportType')}
                        </th>
                        <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                          {t('cadence')}
                        </th>
                        <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                          {t('recipients')}
                        </th>
                        <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                          {t('lastRun')}
                        </th>
                        <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                          {t('status')}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {schedules.map((schedule) => (
                        
                        <tr key={schedule.id} className="hover:bg-surface-hover">
                          <td className="px-6 py-4 text-sm font-medium text-foreground">{schedule.name}</td>
                          <td className="px-6 py-4 text-sm text-secondary">
                            {reportTypeLabels[schedule.report_type]}
                          </td>
                          <td className="px-6 py-4 text-sm text-secondary">
                            {cadenceLabels[schedule.cadence]}
                          </td>
                          <td className="px-6 py-4 text-sm text-secondary">{schedule.recipients.join(', ')}</td>
                          <td className="px-6 py-4 text-sm text-secondary">
                            {schedule.last_run_at ? formatDate(schedule.last_run_at) : '-'}
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap">
                            <button
                              onClick={() => handleToggleSchedule(schedule.id, schedule.is_active)}
                              className={`inline-flex items-center px-3 py-1 rounded-full text-xs font-medium cursor-pointer ${
                                schedule.is_active
                                  ? 'bg-success-subtle text-success'
                                  : 'bg-background text-foreground'
                              }`}
                            >
                              {schedule.is_active ? t('active') : t('inactive')}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {activeTab === 'history' && (
            
            <div className="space-y-4">
              {runs.length === 0 ? (
                
                <div className="text-center py-12">
                  <Clock className="h-12 w-12 text-muted mx-auto mb-4" />
                  <p className="text-muted">{t('noReportRunsYet')}</p>
                </div>
              ) : (
                
                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-border">
                    <thead className="bg-background">
                      <tr>
                        <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                          {t('reportType')}
                        </th>
                        <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                          {t('generatedAt')}
                        </th>
                        <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                          {t('duration')}
                        </th>
                        <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                          {t('status')}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {runs.map((run) => {
                        const StatusIcon = statusColors[run.status]?.icon || Clock;
                        const statusConfig = statusColors[run.status];
                        return (
                          
                          <tr key={run.id} className="hover:bg-surface-hover">
                            <td className="px-6 py-4 text-sm text-foreground">
                              {reportTypeLabels[run.report_type]}
                            </td>
                            <td className="px-6 py-4 text-sm text-secondary">
                              {formatDate(run.generated_at)}
                            </td>
                            <td className="px-6 py-4 text-sm text-secondary">
                              {run.duration_ms ? `${run.duration_ms}ms` : '-'}
                            </td>
                            <td className="px-6 py-4 whitespace-nowrap">
                              <span
                                className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${statusConfig.bg} ${statusConfig.text}`}
                              >
                                <StatusIcon className="h-3 w-3 me-1" />
                                {run.status.charAt(0).toUpperCase() + run.status.slice(1)}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {showScheduleModal && (
        
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-surface rounded-xl shadow-sm-lg max-w-md w-full mx-4">
            <div className="px-6 py-4 border-b border-border">
              <h2 className="text-lg font-semibold text-foreground">{t('createSchedule')}</h2>
            </div>
            <form onSubmit={handleCreateSchedule} className="p-6 space-y-4">
              <div>
                <label className="block text-sm font-medium text-secondary mb-1">{t('name')}</label>
                <input
                  type="text"
                  required
                  value={scheduleForm.name}
                  onChange={(e) => setScheduleForm({ ...scheduleForm, name: e.target.value })}
                  className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-secondary mb-1">{t('reportType')}</label>
                <select
                  value={scheduleForm.reportType}
                  onChange={(e) =>
                    setScheduleForm({
                      ...scheduleForm,
                      reportType: e.target.value as ReportType,
                    })
                  }
                  className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                >
                  {Object.entries(reportTypeLabels).map(([key, label]) => (
                    
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-secondary mb-1">{t('cadence')}</label>
                <select
                  value={scheduleForm.cadence}
                  onChange={(e) =>
                    setScheduleForm({
                      ...scheduleForm,
                      cadence: e.target.value as 'daily' | 'weekly' | 'monthly' | 'quarterly',
                    })
                  }
                  className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                >
                  {Object.entries(cadenceLabels).map(([key, label]) => (
                    
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-secondary mb-1">{t('recipientsCommaSeparatedEmails')}</label>
                <input
                  type="text"
                  required
                  value={scheduleForm.recipients}
                  onChange={(e) => setScheduleForm({ ...scheduleForm, recipients: e.target.value })}
                  placeholder={t('user1ExampleComUser2ExampleCom')}
                  className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                />
              </div>
              <div className="flex gap-3 pt-4">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowScheduleModal(false)}
                  className="flex-1"
                >
                  {t('cancel')}
                </Button>
                <Button type="submit" disabled={isSubmittingSchedule} className="flex-1">
                  {isSubmittingSchedule && <Loader2 className="h-4 w-4 me-2 animate-spin" />}
                  {t('create')}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
