'use client';

import { useLocale, useTranslations } from 'next-intl';

import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { reportsApi } from '@/lib/api';
import {
  Plus,
  Search,
  FileText,
  BarChart2,
  PieChart,
  TrendingUp,
  Calendar,
  Clock,
  Download,
  Play,
  MoreHorizontal,
  Trash2,
  Edit,
  Settings,
  RefreshCw,
  CheckCircle,
  XCircle,
  AlertCircle,
  Loader2,
  Pause,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  useReportTemplates,
  useReportExecutions,
  useReportSchedules,
  useExecuteReport,
  useDeleteReportTemplate,
  useDeleteReportSchedule,
  useUpdateReportSchedule,
} from '@/hooks/useApi';

type TabType = 'templates' | 'history' | 'scheduled';

interface ReportTemplate {
  id: string;
  name: string;
  description?: string;
  report_type: string;
  output_format?: string;
  is_public: boolean;
  created_at: string;
  updated_at: string;
}

interface ReportExecution {
  id: string;
  template_id: string;
  template_name?: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  output_format: string;
  output_url?: string;
  file_size?: number;
  started_at?: string;
  completed_at?: string;
  error_message?: string;
  created_at: string;
}

interface ReportSchedule {
  id: string;
  template_id: string;
  template_name?: string;
  name: string;
  schedule_type: 'daily' | 'weekly' | 'monthly' | 'custom';
  cron_expression?: string;
  delivery_method: 'workspace' | 'email' | 'webhook' | 'slack';
  recipients: string[];
  is_active: boolean;
  next_run_at?: string;
  last_run_at?: string;
  last_run_status?: 'completed' | 'failed';
  last_run_error?: string;
  created_at: string;
}

const typeIcons: Record<string, typeof FileText> = {
  issues: AlertCircle,
  changes: TrendingUp,
  applications: PieChart,
  sla: Clock,
  requests: FileText,
  custom: BarChart2,
};

const typeColors: Record<string, string> = {
  issues: 'bg-error-subtle text-error',
  changes: 'bg-warning-subtle text-warning',
  applications: 'bg-info-subtle text-primary',
  sla: 'bg-info-subtle text-primary',
  requests: 'bg-success-subtle text-success',
  custom: 'bg-background text-secondary',
};

export default function ReportsPage() {
  const tr = useTranslations('reports.list');
  return  <Suspense fallback={<p>{tr('loadingReports')}</p>}><ReportList /></Suspense>;
}
function ReportList() {
  const locale = useLocale();
  const tr = useTranslations('reports.list');
  const search = useSearchParams();
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTab, setActiveTab] = useState<TabType>(search.get('tab') === 'scheduled' ? 'scheduled' : 'templates');
  const [showDeleteConfirm, setShowDeleteConfirm] = useState<string | null>(null);

  const { data: templatesData, isLoading: templatesLoading } = useReportTemplates();
  const { data: executionsData, isLoading: executionsLoading } = useReportExecutions();
  const { data: schedulesData, isLoading: schedulesLoading } = useReportSchedules();

  const executeReport = useExecuteReport();
  const deleteTemplate = useDeleteReportTemplate();
  const deleteSchedule = useDeleteReportSchedule();
  const updateSchedule = useUpdateReportSchedule();

  const templates: ReportTemplate[] = templatesData?.data || [];
  const executions: ReportExecution[] = executionsData?.data || [];
  const schedules: ReportSchedule[] = schedulesData?.data || [];

  const filteredTemplates = templates.filter(
    (t) =>
      t.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      t.description?.toLowerCase().includes(searchQuery.toLowerCase())
  );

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

  const formatFileSize = (bytes?: number) => {
    if (!bytes) return '-';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return tr('valueKb', { value: (bytes / 1024).toFixed(1) });
    return tr('valueMb', { value: (bytes / (1024 * 1024)).toFixed(1) });
  };

  const handleRunReport = async (templateId: string) => {
    try {
      await executeReport.mutateAsync({ templateId });
    } catch (error) {
      console.error('Failed to run report:', error);
    }
  };

  const handleDeleteTemplate = async (id: string) => {
    try {
      await deleteTemplate.mutateAsync(id);
      setShowDeleteConfirm(null);
    } catch (error) {
      console.error('Failed to delete template:', error);
    }
  };

  const handleToggleSchedule = async (schedule: ReportSchedule) => {
    try {
      await updateSchedule.mutateAsync({
        id: schedule.id,
        data: { isActive: !schedule.is_active },
      });
    } catch (error) {
      console.error('Failed to toggle schedule:', error);
    }
  };

  const handleDeleteSchedule = async (id: string) => {
    try {
      await deleteSchedule.mutateAsync(id);
      setShowDeleteConfirm(null);
    } catch (error) {
      console.error('Failed to delete schedule:', error);
    }
  };

  const statusIcons: Record<string, typeof CheckCircle> = {
    completed: CheckCircle,
    failed: XCircle,
    running: RefreshCw,
    pending: Clock,
  };

  const statusColors: Record<string, string> = {
    completed: 'text-success',
    failed: 'text-error',
    running: 'text-primary animate-spin',
    pending: 'text-muted',
  };

  return (
    
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">{tr('reports')}</h1>
          <p className="mt-1 text-sm text-muted">{tr('generateAndScheduleReports')}</p>
        </div>
        <Link href="/reports/builder">
          <Button>
            <Plus className="h-4 w-4 me-2" />
            {tr('createReport')}
          </Button>
        </Link>
      </div>

      {/* Search */}
      <div className="relative">
        <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted" />
        <input
          type="text"
          placeholder={tr('searchReports')}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="w-full ps-10 pe-4 py-2 border border-border-strong rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
        />
      </div>

      {/* Tabs */}
      <div className="border-b border-border">
        <nav className="-mb-px flex space-x-8">
          <button
            onClick={() => setActiveTab('templates')}
            className={`py-4 px-1 border-b-2 font-medium text-sm ${
              activeTab === 'templates'
                ? 'border-primary text-primary'
                : 'border-transparent text-muted hover:text-secondary hover:border-border-strong'
            }`}
          >
            {tr('reportTemplates')}
            {templates.length > 0 && (
              
              <span className="ms-2 bg-background text-secondary px-2 py-0.5 rounded-full text-xs">
                {templates.length}
              </span>
            )}
          </button>
          <button
            onClick={() => setActiveTab('history')}
            className={`py-4 px-1 border-b-2 font-medium text-sm ${
              activeTab === 'history'
                ? 'border-primary text-primary'
                : 'border-transparent text-muted hover:text-secondary hover:border-border-strong'
            }`}
          >
            {tr('reportHistory')}
          </button>
          <button
            onClick={() => setActiveTab('scheduled')}
            className={`py-4 px-1 border-b-2 font-medium text-sm ${
              activeTab === 'scheduled'
                ? 'border-primary text-primary'
                : 'border-transparent text-muted hover:text-secondary hover:border-border-strong'
            }`}
          >
            {tr('scheduledReports')}
            {schedules.filter((s) => s.is_active).length > 0 && (
              
              <span className="ms-2 bg-success-subtle text-success px-2 py-0.5 rounded-full text-xs">
                {tr('countActive', { count: schedules.filter((s) => s.is_active).length })}
              </span>
            )}
          </button>
        </nav>
      </div>

      {/* Templates Tab */}
      {activeTab === 'templates' && (
        
        <div>
          {templatesLoading ? (
            
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-8 w-8 animate-spin text-muted" />
            </div>
          ) : filteredTemplates.length === 0 ? (
            
            <div className="text-center py-12 bg-surface rounded-lg shadow">
              <FileText className="mx-auto h-12 w-12 text-muted" />
              <h3 className="mt-2 text-sm font-medium text-foreground">{tr('noReportTemplates')}</h3>
              <p className="mt-1 text-sm text-muted">
                {tr('getStartedByCreatingANew')}
              </p>
              <div className="mt-6">
                <Link href="/reports/builder">
                  <Button>
                    <Plus className="h-4 w-4 me-2" />
                    {tr('createReport')}
                  </Button>
                </Link>
              </div>
            </div>
          ) : (
            
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredTemplates.map((template) => {
                const Icon = typeIcons[template.report_type] || FileText;
                const colorClass = typeColors[template.report_type] || typeColors.custom;
                return (
                  
                  <div key={template.id} className="bg-surface rounded-lg shadow p-6 relative group">
                    <div className="flex items-start justify-between">
                      <div className={`h-10 w-10 rounded-lg ${colorClass} flex items-center justify-center`}>
                        <Icon className="h-5 w-5" />
                      </div>
                      <div className="relative">
                        <button className="text-muted hover:text-secondary p-1">
                          <MoreHorizontal className="h-5 w-5" />
                        </button>
                        <div className="absolute end-0 mt-1 w-48 bg-surface rounded-lg shadow-lg border border-border hidden group-hover:block z-10">
                          <Link
                            href={`/reports/${template.id}`}
                            className="block px-4 py-2 text-sm text-secondary hover:bg-background"
                          >
                            <Edit className="h-4 w-4 inline me-2" />
                            {tr('edit')}
                          </Link>
                          <button
                            onClick={() => setShowDeleteConfirm(template.id)}
                            className="w-full text-start px-4 py-2 text-sm text-error hover:bg-error-subtle"
                          >
                            <Trash2 className="h-4 w-4 inline me-2" />
                            {tr('delete')}
                          </button>
                        </div>
                      </div>
                    </div>
                    <h3 className="mt-4 font-medium text-foreground">{template.name}</h3>
                    <p className="mt-1 text-sm text-muted line-clamp-2">
                      {template.description || tr('noDescription')}
                    </p>
                    <div className="mt-4 flex items-center text-xs text-muted">
                      <Clock className="h-3 w-3 me-1" />
                      {tr('updatedDate', { date: formatDate(template.updated_at) })}
                    </div>
                    <div className="mt-4 flex space-x-2">
                      <Button
                        size="sm"
                        className="flex-1"
                        onClick={() => handleRunReport(template.id)}
                        disabled={executeReport.isPending}
                      >
                        {executeReport.isPending ? (
                          <Loader2 className="h-4 w-4 me-1 animate-spin" />
                        ) : (
                          <Play className="h-4 w-4 me-1" />
                        )}
                        {tr('runNow')}
                      </Button>
                      <Link href={`/reports/${template.id}/schedule`}>
                        <Button size="sm" variant="outline">
                          <Calendar className="h-4 w-4" />
                        </Button>
                      </Link>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* History Tab */}
      {activeTab === 'history' && (
        
        <div className="bg-surface rounded-lg shadow overflow-hidden">
          {executionsLoading ? (
            
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-8 w-8 animate-spin text-muted" />
            </div>
          ) : executions.length === 0 ? (
            
            <div className="text-center py-12">
              <Clock className="mx-auto h-12 w-12 text-muted" />
              <h3 className="mt-2 text-sm font-medium text-foreground">{tr('noReportHistory')}</h3>
              <p className="mt-1 text-sm text-muted">{tr('runAReportToSeeExecution')}</p>
            </div>
          ) : (
            
            <table className="min-w-full divide-y divide-border">
              <thead className="bg-background">
                <tr>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {tr('report')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {tr('status')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {tr('generated')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {tr('format')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {tr('size')}
                  </th>
                  <th className="px-6 py-3 text-end text-xs font-medium text-muted uppercase tracking-wider">
                    {tr('actions')}
                  </th>
                </tr>
              </thead>
              <tbody className="bg-surface divide-y divide-border">
                {executions.map((execution) => {
                  const StatusIcon = statusIcons[execution.status] || Clock;
                  return (
                    
                    <tr key={execution.id} className="hover:bg-background">
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="flex items-center">
                          <FileText className="h-5 w-5 text-muted me-3" />
                          <span className="text-sm font-medium text-foreground">
                            {execution.template_name || tr('unknownReport')}
                          </span>
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <span className={`flex items-center text-sm ${statusColors[execution.status]}`}>
                          <StatusIcon className="h-4 w-4 me-1" />
                          {execution.status.charAt(0).toUpperCase() + execution.status.slice(1)}
                        </span>
                        {execution.error_message && (
                          
                          <p className="text-xs text-error mt-1 truncate max-w-xs">
                            {execution.error_message}
                          </p>
                        )}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-sm text-muted">
                        {execution.completed_at
                          ? formatDate(execution.completed_at)
                          : formatDate(execution.created_at)}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-background text-foreground uppercase">
                          {execution.output_format}
                        </span>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-sm text-muted">
                        {formatFileSize(execution.file_size)}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-end">
                        {execution.status === 'completed' && (
                          
                          <button
                            onClick={() => reportsApi.downloadExecution(execution.id, execution.output_format).catch(() => window.alert(tr('unableToDownloadTheReport')))}
                            className="inline-flex items-center px-3 py-1.5 border border-border-strong rounded-lg text-sm font-medium text-secondary bg-surface hover:bg-background"
                          >
                            <Download className="h-4 w-4 me-1" />
                            {tr('download')}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* Scheduled Tab */}
      {activeTab === 'scheduled' && (
        
        <div className="bg-surface rounded-lg shadow overflow-hidden">
          {schedulesLoading ? (
            
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-8 w-8 animate-spin text-muted" />
            </div>
          ) : schedules.length === 0 ? (
            
            <div className="text-center py-12">
              <Calendar className="mx-auto h-12 w-12 text-muted" />
              <h3 className="mt-2 text-sm font-medium text-foreground">{tr('noScheduledReports')}</h3>
              <p className="mt-1 text-sm text-muted">
                {tr('scheduleAReportFromTheTemplates')}
              </p>
            </div>
          ) : (
            
            <table className="min-w-full divide-y divide-border">
              <thead className="bg-background">
                <tr>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {tr('report')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {tr('schedule')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {tr('delivery')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {tr('nextRun')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {tr('status')}
                  </th>
                  <th className="px-6 py-3 text-end text-xs font-medium text-muted uppercase tracking-wider">
                    {tr('actions')}
                  </th>
                </tr>
              </thead>
              <tbody className="bg-surface divide-y divide-border">
                {schedules.map((schedule) => (
                  
                  <tr key={schedule.id} className="hover:bg-background">
                    <td className="px-6 py-4 whitespace-nowrap">
                      <span className="text-sm font-medium text-foreground">{schedule.name}</span>
                      {schedule.template_name && (
                        
                        <p className="text-xs text-muted">{schedule.template_name}</p>
                      )}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-muted">
                      {schedule.schedule_type.charAt(0).toUpperCase() + schedule.schedule_type.slice(1)}
                      {schedule.cron_expression && (
                        
                        <p className="text-xs text-muted">{schedule.cron_expression}</p>
                      )}
                    </td>
                    <td className="px-6 py-4">
                      <div className="text-sm text-muted">
                        <span className="capitalize">{schedule.delivery_method === 'workspace' ? tr('workspaceHistory') : schedule.delivery_method}</span>
                        {schedule.recipients.length > 0 && (
                          
                          <p className="text-xs text-muted">
                            {schedule.recipients.slice(0, 2).join(', ')}
                            {schedule.recipients.length > 2 && ` +${schedule.recipients.length - 2}`}
                          </p>
                        )}
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-muted">
                      {schedule.next_run_at ? formatDate(schedule.next_run_at) : '-'}
                      {schedule.last_run_status &&  <p className={schedule.last_run_status === 'failed' ? 'text-error text-xs' : 'text-xs text-muted'}>
                        {tr('lastRunLastrunstatus', { lastRunStatus: schedule.last_run_status })}{schedule.last_run_at && ' · ' + formatDate(schedule.last_run_at)}
                        {schedule.last_run_error &&  <span className="block whitespace-normal">{schedule.last_run_error}</span>}
                      </p>}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                          schedule.is_active
                            ? 'bg-success-subtle text-success'
                            : 'bg-background text-foreground'
                        }`}
                      >
                        {schedule.is_active ? tr('active') : tr('paused')}
                      </span>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-end">
                      <div className="flex items-center justify-end space-x-2">
                        <button
                          onClick={() => handleToggleSchedule(schedule)}
                          className={`p-1.5 rounded ${
                            schedule.is_active
                              ? 'text-warning hover:bg-warning-subtle'
                              : 'text-success hover:bg-success-subtle'
                          }`}
                          title={schedule.is_active ? tr('pause') : tr('activate')}
                        >
                          {schedule.is_active ? (
                            <Pause className="h-4 w-4" />
                          ) : (
                            <Play className="h-4 w-4" />
                          )}
                        </button>
                        <Link
                          href={`/reports/${schedule.template_id}/schedule/${schedule.id}`}
                          className="p-1.5 text-muted hover:text-secondary hover:bg-background rounded"
                        >
                          <Settings className="h-4 w-4" />
                        </Link>
                        <button
                          onClick={() => setShowDeleteConfirm(schedule.id)}
                          className="p-1.5 text-error/60 hover:text-error hover:bg-error-subtle rounded"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {showDeleteConfirm && (
        
        <div className="fixed inset-0 z-50 overflow-y-auto">
          <div className="flex items-center justify-center min-h-screen px-4 pt-4 pb-20 text-center">
            <div className="fixed inset-0 transition-opacity" onClick={() => setShowDeleteConfirm(null)}>
              <div className="absolute inset-0 bg-background0 opacity-75" />
            </div>
            <div className="inline-block bg-surface rounded-lg px-4 pt-5 pb-4 text-start overflow-hidden shadow-xl transform transition-all sm:my-8 sm:p-6 sm:max-w-lg sm:w-full">
              <div className="sm:flex sm:items-start">
                <div className="mx-auto flex-shrink-0 flex items-center justify-center h-12 w-12 rounded-full bg-error-subtle sm:mx-0 sm:h-10 sm:w-10">
                  <Trash2 className="h-6 w-6 text-error" />
                </div>
                <div className="mt-3 text-center sm:mt-0 sm:ms-4 sm:text-start">
                  <h3 className="text-lg leading-6 font-medium text-foreground">{tr('deleteConfirmation')}</h3>
                  <div className="mt-2">
                    <p className="text-sm text-muted">
                      {tr('areYouSureYouWantTo')}
                    </p>
                  </div>
                </div>
              </div>
              <div className="mt-5 sm:mt-4 sm:flex sm:flex-row-reverse">
                <button
                  type="button"
                  onClick={() => {
                    if (activeTab === 'templates') {
                      handleDeleteTemplate(showDeleteConfirm);
                    } else if (activeTab === 'scheduled') {
                      handleDeleteSchedule(showDeleteConfirm);
                    }
                  }}
                  className="w-full inline-flex justify-center rounded-lg border border-transparent shadow-sm px-4 py-2 bg-primary text-base font-medium text-white hover:bg-error focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-error sm:ms-3 sm:w-auto sm:text-sm"
                >
                  {tr('delete')}
                </button>
                <button
                  type="button"
                  onClick={() => setShowDeleteConfirm(null)}
                  className="mt-3 w-full inline-flex justify-center rounded-lg border border-border-strong shadow-sm px-4 py-2 bg-surface text-base font-medium text-secondary hover:bg-background focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-primary/20 focus:border-primary sm:mt-0 sm:w-auto sm:text-sm"
                >
                  {tr('cancel')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
