'use client';

import { activeLocale } from '@/i18n/active';

import { useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { useAdminLoad } from '../use-admin-load';

import { useMemo, Fragment, useState, useCallback } from 'react';
import {
  ScrollText,
  Loader2,
  AlertCircle,
  CheckCircle,
  Copy,
  Calendar,
  User,
  Zap,
  Search,
  Download,
  Bell,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';

interface AuditEntry {
  id: string;
  user_id: string | null;
  user_email: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  entity_name: string | null;
  severity?: string;
  outcome?: string;
  ip_address?: string | null;
  changed_fields?: string[] | null;
  old_values?: Record<string, unknown> | null;
  new_values?: Record<string, unknown> | null;
  record_hash?: string | null;
  created_at: string;
}

interface VerifyResult {
  valid: boolean;
  checkedCount: number;
  firstBrokenSequence?: number;
}

interface AlertRule {
  id: string;
  name: string;
  description: string | null;
  threshold: number;
  window_minutes: number;
  group_by: string;
  severity: string;
  enabled: boolean;
}

interface AuditAlert {
  id: string;
  rule_name: string;
  severity: string;
  group_key: string;
  event_count: number;
  status: 'open' | 'acknowledged';
  created_at: string;
}

interface AuditSettings {
  retention_days: number;
  archive_after_days: number | null;
  log_reads: boolean;
  log_exports: boolean;
  alerts_enabled: boolean;
}

interface StorageStats {
  liveCount: number;
  archivedCount: number;
  legalHoldCount: number;
}

type TabType = 'trail' | 'alerts' | 'retention' | 'reports' | 'verify';

const makeTabs = (tr: Translator): Array<{ id: TabType; label: string }> => [
  { id: 'trail', label: tr('auditTrail') },
  { id: 'alerts', label: tr('alerts') },
  { id: 'retention', label: tr('retention') },
  { id: 'reports', label: tr('complianceReports') },
  { id: 'verify', label: tr('chainVerification') },
];

const makeReportTemplates = (tr: Translator) => [
  { id: 'audit_trail_soc2', label: tr('soc2AuditTrail') },
  { id: 'audit_trail_iso27001', label: tr('iso27001AuditTrail') },
];

const inputClass =
  'w-full px-3 py-2 border border-border-strong rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/20';

function formatDate(dateString: string) {
  try {
    return new Date(dateString).toLocaleDateString(activeLocale(), {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return dateString;
  }
}

function errorMessage(err: unknown, fallback: string) {
  return err instanceof Error ? err.message : fallback;
}

function downloadBlob(data: Blob, filename: string) {
  const url = window.URL.createObjectURL(data);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.URL.revokeObjectURL(url);
}

function ErrorBanner({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    
    <div className="flex items-center gap-2 p-4 text-sm text-error bg-error-subtle rounded-lg">
      <AlertCircle className="h-4 w-4 flex-shrink-0" />
      {message}
    </div>
  );
}

export default function AuditLogsPage() {
  const tr = useTranslations('admin.auditLogs');
  const TABS = useMemo(() => makeTabs(tr), [tr]);
  const REPORT_TEMPLATES = useMemo(() => makeReportTemplates(tr), [tr]);
  const [activeTab, setActiveTab] = useState<TabType>('trail');
  const [error, setError] = useState<string | null>(null);

  // ---- Audit trail (search / filter / export) ----
  const [logs, setLogs] = useState<AuditEntry[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(null);
  const limit = 50;
  const [query, setQuery] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [actionFilter, setActionFilter] = useState('');
  const [severityFilter, setSeverityFilter] = useState('');
  const [outcomeFilter, setOutcomeFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('live');

  const buildParams = useCallback(() => {
    const params: Record<string, string | number> = {};
    if (query.trim()) params.q = query.trim();
    if (fromDate) params.startDate = new Date(fromDate).toISOString();
    if (toDate) params.endDate = new Date(`${toDate}T23:59:59`).toISOString();
    if (actionFilter) params.action = actionFilter;
    if (severityFilter) params.severity = severityFilter;
    if (outcomeFilter) params.outcome = outcomeFilter;
    if (sourceFilter !== 'live') params.source = sourceFilter;
    return params;
  }, [query, fromDate, toDate, actionFilter, severityFilter, outcomeFilter, sourceFilter]);

  const fetchLogs = useCallback(() => api.get('/v1/audit/search', {
    params: { ...buildParams(), limit, offset: (page - 1) * limit },
  }), [buildParams, page]);
  const { loading: isLoading } = useAdminLoad(
    fetchLogs,
    response => {
      setLogs(response.data?.logs || []);
      setTotal(response.data?.total || 0);
      setError(null);
    },
    err => setError(errorMessage(err, tr('failedToLoadAuditLogs'))),
    activeTab === 'trail',
  );

  const handleExport = async (format: 'csv' | 'json') => {
    try {
      setError(null);
      const response = await api.get('/v1/audit/export', {
        params: { ...buildParams(), format },
        responseType: 'blob',
      });
      downloadBlob(response.data, `audit-trail-${new Date().toISOString().split('T')[0]}.${format}`);
    } catch (err) {
      setError(errorMessage(err, tr('failedToExportAuditTrail')));
    }
  };

  // ---- Alerts ----
  const [alerts, setAlerts] = useState<AuditAlert[]>([]);
  const [rules, setRules] = useState<AlertRule[]>([]);

  const fetchAlerts = useCallback(() => Promise.all([
    api.get('/v1/audit/alerts', { params: { limit: 50 } }),
    api.get('/v1/audit/alert-rules'),
  ]), []);
  const { loading: isAlertsLoading, reload: loadAlerts } = useAdminLoad(
    fetchAlerts,
    ([alertsRes, rulesRes]) => {
      setAlerts(alertsRes.data?.alerts || []);
      setRules(rulesRes.data?.rules || []);
      setError(null);
    },
    err => setError(errorMessage(err, tr('failedToLoadAlerts'))),
    activeTab === 'alerts',
  );

  const acknowledgeAlert = async (id: string) => {
    try {
      await api.post(`/v1/audit/alerts/${id}/acknowledge`);
      loadAlerts();
    } catch (err) {
      setError(errorMessage(err, tr('failedToAcknowledgeAlert')));
    }
  };

  const toggleRule = async (rule: AlertRule) => {
    try {
      await api.patch(`/v1/audit/alert-rules/${rule.id}`, { enabled: !rule.enabled });
      loadAlerts();
    } catch (err) {
      setError(errorMessage(err, tr('failedToUpdateAlertRule')));
    }
  };

  // ---- Retention ----
  const [settings, setSettings] = useState<AuditSettings | null>(null);
  const [storage, setStorage] = useState<StorageStats | null>(null);
  const [retentionDays, setRetentionDays] = useState('');
  const [archiveDays, setArchiveDays] = useState('');
  const [retentionMessage, setRetentionMessage] = useState<string | null>(null);
  const [isRetentionBusy, setIsRetentionBusy] = useState(false);

  const fetchRetention = useCallback(() => api.get('/v1/audit/retention/stats'), []);
  const { reload: loadRetention } = useAdminLoad(
    fetchRetention,
    response => {
      const config: AuditSettings = response.data?.settings;
      setSettings(config);
      setStorage(response.data?.storage || null);
      setRetentionDays(String(config?.retention_days ?? ''));
      setArchiveDays(config?.archive_after_days ? String(config.archive_after_days) : '');
      setError(null);
    },
    err => setError(errorMessage(err, tr('failedToLoadRetentionSettings'))),
    activeTab === 'retention',
  );

  const saveRetention = async () => {
    try {
      setIsRetentionBusy(true);
      setError(null);
      setRetentionMessage(null);
      await api.patch('/v1/audit/settings', {
        retention_days: Number(retentionDays),
        archive_after_days: archiveDays ? Number(archiveDays) : null,
      });
      setRetentionMessage(tr('retentionPolicySaved'));
      loadRetention();
    } catch (err) {
      setError(errorMessage(err, tr('failedToSaveRetentionPolicy')));
    } finally {
      setIsRetentionBusy(false);
    }
  };

  const runRetention = async () => {
    try {
      setIsRetentionBusy(true);
      setError(null);
      const response = await api.post('/v1/audit/retention/run');
      const r = response.data?.result;
      setRetentionMessage(
        tr('archivedArchivedPurgedValueRecords', { archived: r?.archived ?? 0, value: (r?.purgedLive ?? 0) + (r?.purgedArchive ?? 0) })
      );
      loadRetention();
    } catch (err) {
      setError(errorMessage(err, tr('failedToRunRetention')));
    } finally {
      setIsRetentionBusy(false);
    }
  };

  // ---- Compliance reports ----
  const [reportTemplate, setReportTemplate] = useState(REPORT_TEMPLATES[0].id);
  const [reportFrom, setReportFrom] = useState('');
  const [reportTo, setReportTo] = useState('');
  const [reportSummary, setReportSummary] = useState<Record<string, unknown> | null>(null);
  const [isReportBusy, setIsReportBusy] = useState(false);

  const reportParams = (format: 'json' | 'csv') => ({
    from: new Date(reportFrom).toISOString(),
    to: new Date(`${reportTo}T23:59:59`).toISOString(),
    format,
  });

  const generateReport = async () => {
    if (!reportFrom || !reportTo) {
      setError(tr('chooseAStartAndEndDate'));
      return;
    }
    try {
      setIsReportBusy(true);
      setError(null);
      const response = await api.get(`/v1/audit/reports/${reportTemplate}`, {
        params: reportParams('json'),
      });
      setReportSummary(response.data?.summary || null);
    } catch (err) {
      setError(errorMessage(err, tr('failedToGenerateReport')));
    } finally {
      setIsReportBusy(false);
    }
  };

  const downloadReport = async () => {
    if (!reportFrom || !reportTo) return;
    try {
      const response = await api.get(`/v1/audit/reports/${reportTemplate}`, {
        params: reportParams('csv'),
        responseType: 'blob',
      });
      downloadBlob(response.data, `${reportTemplate}-${new Date().toISOString().split('T')[0]}.csv`);
    } catch (err) {
      setError(errorMessage(err, tr('failedToDownloadReport')));
    }
  };

  // ---- Chain verification ----
  const [verifyResult, setVerifyResult] = useState<VerifyResult | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);

  const handleVerifyIntegrity = async () => {
    try {
      setIsVerifying(true);
      setError(null);
      const response = await api.get('/v1/audit/verify');
      setVerifyResult(response.data);
    } catch (err) {
      setError(errorMessage(err, tr('failedToVerifyIntegrity')));
    } finally {
      setIsVerifying(false);
    }
  };

  const getActionColor = (action: string) => {
    const a = action.toLowerCase();
    if (a.includes('create')) return 'bg-success-subtle text-success';
    if (a.includes('delete') || a.includes('revoked') || a.includes('failed')) return 'bg-error-subtle text-error';
    if (a.includes('update')) return 'bg-info-subtle text-foreground';
    if (a.includes('view')) return 'bg-background text-foreground';
    return 'bg-info-subtle text-info';
  };

  const resetPage = () => setPage(1);

  return (
    
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <ScrollText className="h-8 w-8 text-secondary" />
        <div>
          <h1 className="text-2xl font-bold text-foreground">{tr('auditLogs')}</h1>
          <p className="mt-1 text-sm text-secondary">
            {tr('searchSystemActivityReviewAlertsManage')}
          </p>
        </div>
      </div>

      {/* Tabs */}
      <div className="border-b border-border">
        <div className="flex gap-8 overflow-x-auto">
          {TABS.map((tab) => (
            
            <button
              key={tab.id}
              onClick={() => {
                setError(null);
                setActiveTab(tab.id);
              }}
              className={`px-1 py-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
                activeTab === tab.id
                  ? 'border-primary text-primary'
                  : 'border-transparent text-secondary hover:text-foreground'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <ErrorBanner message={error} />

      {/* ------------------------------------------------ Audit trail */}
      {activeTab === 'trail' && (
        
        <div className="space-y-4">
          <div className="bg-surface rounded-xl shadow-sm p-4 space-y-4">
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Search className="h-4 w-4 absolute start-3 top-3 text-muted" />
                <input
                  type="text"
                  aria-label={tr('searchAuditLogs')}
                  placeholder={tr('searchUserEntityActionOrPath')}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    resetPage();
                  }}
                  className={`${inputClass} ps-9`}
                />
              </div>
              <Button variant="outline" onClick={() => handleExport('csv')}>
                <Download className="h-4 w-4 me-2" />
                {tr('exportCsv')}
              </Button>
              <Button variant="outline" onClick={() => handleExport('json')}>
                {tr('exportJson')}
              </Button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-4">
              <div>
                <label className="block text-sm font-medium text-secondary mb-1">
                  <Calendar className="h-4 w-4 inline me-1" />
                  {tr('from')}
                </label>
                <input
                  type="date"
                  value={fromDate}
                  onChange={(e) => {
                    setFromDate(e.target.value);
                    resetPage();
                  }}
                  className={inputClass}
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-secondary mb-1">
                  <Calendar className="h-4 w-4 inline me-1" />
                  {tr('to')}
                </label>
                <input
                  type="date"
                  value={toDate}
                  onChange={(e) => {
                    setToDate(e.target.value);
                    resetPage();
                  }}
                  className={inputClass}
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-secondary mb-1">
                  <Zap className="h-4 w-4 inline me-1" />
                  {tr('action')}
                </label>
                <select
                  value={actionFilter}
                  onChange={(e) => {
                    setActionFilter(e.target.value);
                    resetPage();
                  }}
                  className={inputClass}
                >
                  <option value="">{tr('all')}</option>
                  {[
                    'create', 'update', 'delete', 'view', 'export', 'login', 'login_failed', 'logout',
                    'assign', 'approve', 'reject', 'escalate', 'permission_granted', 'permission_revoked',
                    'config_change', 'retention_run', 'legal_hold',
                  ].map((a) => (
                    
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-secondary mb-1">
                  <User className="h-4 w-4 inline me-1" />
                  {tr('outcome')}
                </label>
                <select
                  value={outcomeFilter}
                  onChange={(e) => {
                    setOutcomeFilter(e.target.value);
                    resetPage();
                  }}
                  className={inputClass}
                >
                  <option value="">{tr('all')}</option>
                  <option value="success">{tr('success')}</option>
                  <option value="failure">{tr('failure')}</option>
                  <option value="denied">{tr('denied')}</option>
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-secondary mb-1">{tr('severity')}</label>
                <select
                  value={severityFilter}
                  onChange={(e) => {
                    setSeverityFilter(e.target.value);
                    resetPage();
                  }}
                  className={inputClass}
                >
                  <option value="">{tr('all')}</option>
                  {['info', 'low', 'medium', 'high', 'critical'].map((s) => (
                    
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-secondary mb-1">{tr('source')}</label>
                <select
                  value={sourceFilter}
                  onChange={(e) => {
                    setSourceFilter(e.target.value);
                    resetPage();
                  }}
                  className={inputClass}
                >
                  <option value="live">{tr('live')}</option>
                  <option value="archive">{tr('archive')}</option>
                  <option value="all">{tr('liveArchive')}</option>
                </select>
              </div>
            </div>
          </div>

          {isLoading ? (
            
            <div className="flex items-center justify-center h-64">
              <Loader2 className="h-8 w-8 animate-spin text-primary" />
            </div>
          ) : (
            
            <div className="bg-surface rounded-xl shadow-sm overflow-hidden">
              <table className="min-w-full divide-y divide-border">
                <thead className="bg-background">
                  <tr>
                    {[tr('timestamp'), tr('user'), tr('action'), tr('entity'), tr('outcome'), 'IP', tr('hash')].map((h) => (
                      
                      <th
                        key={h}
                        className="px-6 py-3 text-start text-xs font-medium text-secondary uppercase tracking-wider"
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="bg-surface divide-y divide-border">
                  {logs.map((entry) => (
                    
                    <Fragment key={entry.id}>
                      <tr
                        className="hover:bg-surface-hover cursor-pointer"
                        onClick={() => setExpanded(expanded === entry.id ? null : entry.id)}
                      >
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-secondary">
                          {formatDate(entry.created_at)}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm">
                          {entry.user_email ? (
                            
                            <span className="text-foreground font-medium">{entry.user_email}</span>
                          ) : (
                            
                            <span className="text-muted">{tr('system')}</span>
                          )}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${getActionColor(
                              entry.action
                            )}`}
                          >
                            {entry.action}
                          </span>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-secondary">
                          {entry.entity_type || '-'}
                          {entry.entity_name ? ` · ${entry.entity_name}` : ''}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-secondary">
                          {entry.outcome || '-'}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-secondary">
                          {entry.ip_address || '-'}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <code className="text-xs text-secondary font-mono">
                              {entry.record_hash ? `${entry.record_hash.substring(0, 12)}...` : '-'}
                            </code>
                            {entry.record_hash && (
                              
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  navigator.clipboard.writeText(entry.record_hash || '');
                                }}
                                className="text-muted hover:text-secondary"
                                title={tr('copyHash')}
                              >
                                <Copy className="h-4 w-4" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                      {expanded === entry.id && (
                        
                        <tr key={`${entry.id}-details`} className="bg-background">
                          <td colSpan={7} className="px-6 py-4 text-sm">
                            {entry.changed_fields && entry.changed_fields.length > 0 ? (
                              
                              <table className="text-xs">
                                <thead>
                                  <tr className="text-secondary">
                                    <th className="pe-6 text-start">{tr('field')}</th>
                                    <th className="pe-6 text-start">{tr('oldValue')}</th>
                                    <th className="text-start">{tr('newValue')}</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {entry.changed_fields.map((field) => (
                                    
                                    <tr key={field}>
                                      <td className="pe-6 font-mono">{field}</td>
                                      <td className="pe-6 font-mono">
                                        {JSON.stringify(entry.old_values?.[field] ?? null)}
                                      </td>
                                      <td className="font-mono">
                                        {JSON.stringify(entry.new_values?.[field] ?? null)}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            ) : (
                              
                              <span className="text-secondary">{tr('noFieldLevelChangesRecorded')}</span>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>

              {logs.length === 0 && (
                
                <div className="text-center py-12">
                  <ScrollText className="h-12 w-12 text-muted mx-auto mb-4" />
                  <h3 className="text-lg font-medium text-foreground mb-2">{tr('noAuditLogEntriesFound')}</h3>
                  <p className="text-secondary">{tr('tryAdjustingYourFilters')}</p>
                </div>
              )}

              <div className="px-6 py-4 border-t border-border flex items-center justify-between">
                <div className="text-sm text-secondary">
                  {tr('showingCountOfTotalEntries', { count: logs.length, total })}
                </div>
                <div className="flex space-x-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    {tr('previous')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page * limit >= total}
                    onClick={() => setPage((p) => p + 1)}
                  >
                    {tr('next')}
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ------------------------------------------------ Alerts */}
      {activeTab === 'alerts' && (
        
        <div className="space-y-6">
          {isAlertsLoading && <Loader2 className="h-6 w-6 animate-spin text-primary" />}
          <div className="bg-surface rounded-xl shadow-sm p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4 flex items-center gap-2">
              <Bell className="h-5 w-5" />{' '}{tr('suspiciousActivityAlerts')}
            </h2>
            {alerts.length === 0 ? (
              
              <p className="text-sm text-secondary">{tr('noAlertsHaveBeenRaised')}</p>
            ) : (
              
              <ul className="divide-y divide-border">
                {alerts.map((alert) => (
                  
                  <li key={alert.id} className="py-3 flex items-center justify-between gap-4">
                    <div>
                      <p className="text-sm font-medium text-foreground">
                        {alert.rule_name}{' '}
                        <span className="text-xs text-secondary">({alert.severity})</span>
                      </p>
                      <p className="text-xs text-secondary">
                        {tr('eventcountEvents', { eventCount: alert.event_count })}
                        {alert.group_key ? ` for ${alert.group_key}` : ''} · {formatDate(alert.created_at)}
                      </p>
                    </div>
                    {alert.status === 'open' ? (
                      
                      <Button variant="outline" size="sm" onClick={() => acknowledgeAlert(alert.id)}>
                        {tr('acknowledge')}
                      </Button>
                    ) : (
                      
                      <span className="text-xs text-secondary">{tr('acknowledged')}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="bg-surface rounded-xl shadow-sm p-6">
            <h2 className="text-lg font-semibold text-foreground mb-4">{tr('alertRules')}</h2>
            <ul className="divide-y divide-border">
              {rules.map((rule) => (
                
                <li key={rule.id} className="py-3 flex items-center justify-between gap-4">
                  <div>
                    <p className="text-sm font-medium text-foreground">{rule.name}</p>
                    <p className="text-xs text-secondary">
                      {tr('thresholdEventsInWindowminutesMinPer', { threshold: rule.threshold, windowMinutes: rule.window_minutes, groupBy: rule.group_by, severity: rule.severity })}
                    </p>
                  </div>
                  <Button variant="outline" size="sm" onClick={() => toggleRule(rule)}>
                    {rule.enabled ? tr('disable') : tr('enable')}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* ------------------------------------------------ Retention */}
      {activeTab === 'retention' && (
        
        <div className="bg-surface rounded-xl shadow-sm p-6 space-y-6">
          <div>
            <h2 className="text-lg font-semibold text-foreground">{tr('retentionAndArchival')}</h2>
            <p className="mt-1 text-sm text-secondary">
              {tr('recordsOlderThanTheArchiveWindow')}
            </p>
          </div>
          {storage && (
            
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="bg-background rounded-xl p-4">
                <p className="text-sm text-secondary">{tr('liveRecords')}</p>
                <p className="text-2xl font-bold text-foreground">{storage.liveCount}</p>
              </div>
              <div className="bg-background rounded-xl p-4">
                <p className="text-sm text-secondary">{tr('archivedRecords')}</p>
                <p className="text-2xl font-bold text-foreground">{storage.archivedCount}</p>
              </div>
              <div className="bg-background rounded-xl p-4">
                <p className="text-sm text-secondary">{tr('underLegalHold')}</p>
                <p className="text-2xl font-bold text-foreground">{storage.legalHoldCount}</p>
              </div>
            </div>
          )}
          {settings && (
            
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-w-xl">
              <div>
                <label className="block text-sm font-medium text-secondary mb-1">
                  {tr('retentionDays303650')}
                </label>
                <input
                  type="number"
                  min={30}
                  max={3650}
                  value={retentionDays}
                  onChange={(e) => setRetentionDays(e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-secondary mb-1">
                  {tr('archiveAfterDaysOptional')}
                </label>
                <input
                  type="number"
                  min={1}
                  value={archiveDays}
                  onChange={(e) => setArchiveDays(e.target.value)}
                  className={inputClass}
                />
              </div>
            </div>
          )}
          <div className="flex items-center gap-3">
            <Button onClick={saveRetention} disabled={isRetentionBusy}>
              {tr('savePolicy')}
            </Button>
            <Button variant="outline" onClick={runRetention} disabled={isRetentionBusy}>
              {tr('runRetentionNow')}
            </Button>
            {retentionMessage &&  <span className="text-sm text-success">{retentionMessage}</span>}
          </div>
        </div>
      )}

      {/* ------------------------------------------------ Reports */}
      {activeTab === 'reports' && (
        
        <div className="bg-surface rounded-xl shadow-sm p-6 space-y-4">
          <div>
            <h2 className="text-lg font-semibold text-foreground">{tr('complianceAuditTrailReports')}</h2>
            <p className="mt-1 text-sm text-secondary">
              {tr('everyEventIsMappedToThe')}
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 max-w-3xl">
            <div>
              <label className="block text-sm font-medium text-secondary mb-1">{tr('template')}</label>
              <select
                value={reportTemplate}
                onChange={(e) => setReportTemplate(e.target.value)}
                className={inputClass}
              >
                {REPORT_TEMPLATES.map((t) => (
                  
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-secondary mb-1">{tr('from')}</label>
              <input
                type="date"
                value={reportFrom}
                onChange={(e) => setReportFrom(e.target.value)}
                className={inputClass}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-secondary mb-1">{tr('to')}</label>
              <input
                type="date"
                value={reportTo}
                onChange={(e) => setReportTo(e.target.value)}
                className={inputClass}
              />
            </div>
          </div>
          <div className="flex gap-3">
            <Button onClick={generateReport} disabled={isReportBusy}>
              {tr('generate')}
            </Button>
            <Button variant="outline" onClick={downloadReport} disabled={!reportFrom || !reportTo}>
              <Download className="h-4 w-4 me-2" />
              {tr('downloadCsv')}
            </Button>
          </div>
          {reportSummary && (
            <pre className="bg-background rounded-xl p-4 text-xs overflow-auto max-h-96">
              {JSON.stringify(reportSummary, null, 2)}
            </pre>
          )}
        </div>
      )}

      {/* ------------------------------------------------ Verify */}
      {activeTab === 'verify' && (
        
        <div className="bg-surface rounded-xl shadow-sm p-6 space-y-4">
          <div className="flex items-start justify-between">
            <div>
              <h2 className="text-lg font-semibold text-foreground">{tr('verifyLogChainIntegrity')}</h2>
              <p className="mt-1 text-sm text-secondary">
                {tr('verifyThatNoAuditRecordHas')}
              </p>
            </div>
            <Button onClick={handleVerifyIntegrity} isLoading={isVerifying} disabled={isVerifying}>
              {tr('verifyIntegrity')}
            </Button>
          </div>
          {verifyResult && (
            
            <div
              className={`p-4 rounded-lg flex items-start gap-3 ${
                verifyResult.valid ? 'bg-success-subtle text-success' : 'bg-error-subtle text-error'
              }`}
            >
              {verifyResult.valid ? (
                <CheckCircle className="h-5 w-5 flex-shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="h-5 w-5 flex-shrink-0 mt-0.5" />
              )}
              <div>
                <p className="font-medium">
                  {verifyResult.valid ? tr('chainIntegrityVerified') : tr('chainIntegrityFailed')}
                </p>
                <p className="text-sm mt-1">
                  {verifyResult.valid
                    ? tr('checkedcountRecordsVerified', { checkedCount: verifyResult.checkedCount })
                    : tr('tamperingDetectedAtSequenceFirstbrokensequence', { firstBrokenSequence: verifyResult.firstBrokenSequence ?? '' })}
                </p>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
