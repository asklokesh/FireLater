'use client';

import { useLocale, useTranslations } from 'next-intl';

import { useState } from 'react';
import {
  Mail,
  Plus,
  Settings2,
  Trash2,
  Power,
  PowerOff,
  Copy,
  Check,
  AlertCircle,
  Clock,
  Filter,
  X,
  Info,
  RefreshCw,
} from 'lucide-react';
import {
  useEmailConfigs,
  useCreateEmailConfig,
  useUpdateEmailConfig,
  useDeleteEmailConfig,
  useEmailLogs,
  useWebhookUrls,
  EmailConfig,
  EmailLog,
  EmailProvider,
} from '@/hooks/useApi';
import { useApplications, useGroups } from '@/hooks/useApi';

type TabType = 'configs' | 'logs' | 'setup';

export default function EmailIntegrationPage() {
  const t = useTranslations('admin.email');
  const [activeTab, setActiveTab] = useState<TabType>('configs');
  const [showConfigModal, setShowConfigModal] = useState(false);
  const [editingConfig, setEditingConfig] = useState<EmailConfig | null>(null);
  const [logFilters, setLogFilters] = useState({ configId: '', action: '', success: '' });

  const { data: configsData, isLoading: loadingConfigs } = useEmailConfigs();
  const { data: logsData, isLoading: loadingLogs } = useEmailLogs({
    configId: logFilters.configId || undefined,
    action: logFilters.action || undefined,
    success: logFilters.success ? logFilters.success === 'true' : undefined,
  });
  const { data: webhookData } = useWebhookUrls();

  const configs = configsData?.data || [];
  const logs = logsData?.data || [];
  const webhookUrls = webhookData?.data;

  const handleEdit = (config: EmailConfig) => {
    setEditingConfig(config);
    setShowConfigModal(true);
  };

  const handleCreate = () => {
    setEditingConfig(null);
    setShowConfigModal(true);
  };

  const tabs = [
    { id: 'configs' as TabType, label: t('configurations'), icon: Settings2 },
    { id: 'logs' as TabType, label: t('emailLogs'), icon: Clock },
    { id: 'setup' as TabType, label: t('setupGuide'), icon: Info },
  ];

  return (
    
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-foreground">{t('emailIntegration')}</h1>
          <p className="mt-1 text-sm text-muted">
            {t('configureEmailToTicketIntegrationFor')}
          </p>
        </div>
        <button
          onClick={handleCreate}
          className="inline-flex items-center px-4 py-2 border border-transparent rounded-xl shadow-sm text-sm font-medium text-white bg-primary hover:bg-primary-hover"
        >
          <Plus className="h-4 w-4 me-2" />
          {t('addConfiguration')}
        </button>
      </div>

      {/* Tabs */}
      <div className="border-b border-border">
        <nav className="-mb-px flex space-x-8">
          {tabs.map((tab) => (
            
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`
                flex items-center py-4 px-1 border-b-2 font-medium text-sm
                ${
                  activeTab === tab.id
                    ? 'border-primary text-primary'
                    : 'border-transparent text-muted hover:text-secondary hover:border-border-strong'
                }
              `}
            >
              <tab.icon className="h-5 w-5 me-2" />
              {tab.label}
            </button>
          ))}
        </nav>
      </div>

      {/* Content */}
      {activeTab === 'configs' && (
        <ConfigurationsTab
          configs={configs}
          loading={loadingConfigs}
          onEdit={handleEdit}
        />
      )}

      {activeTab === 'logs' && (
        <LogsTab
          logs={logs}
          loading={loadingLogs}
          configs={configs}
          filters={logFilters}
          onFilterChange={setLogFilters}
        />
      )}

      {activeTab === 'setup' && <SetupGuideTab webhookUrls={webhookUrls} />}

      {/* Config Modal */}
      {showConfigModal && (
        <ConfigModal
          config={editingConfig}
          onClose={() => {
            setShowConfigModal(false);
            setEditingConfig(null);
          }}
        />
      )}
    </div>
  );
}

// Configurations Tab
function ConfigurationsTab({
  configs,
  loading,
  onEdit,
}: {
  configs: EmailConfig[];
  loading: boolean;
  onEdit: (config: EmailConfig) => void;
}) {
  const t = useTranslations('admin.email');
  const updateConfig = useUpdateEmailConfig();
  const deleteConfig = useDeleteEmailConfig();

  const handleToggleActive = async (config: EmailConfig) => {
    await updateConfig.mutateAsync({
      id: config.id,
      data: { isActive: !config.is_active },
    });
  };

  const handleDelete = async (config: EmailConfig) => {
    if (confirm(t('areYouSureYouWantTo', { name: config.name }))) {
      await deleteConfig.mutateAsync(config.id);
    }
  };

  const providerColors: Record<EmailProvider, string> = {
    sendgrid: 'bg-primary-subtle text-primary',
    mailgun: 'bg-warning-subtle text-warning',
    postmark: 'bg-warning-subtle text-warning',
    smtp: 'bg-background text-secondary',
  };

  if (loading) {
    return (
      
      <div className="flex items-center justify-center py-12">
        <RefreshCw className="h-8 w-8 text-muted animate-spin" />
      </div>
    );
  }

  if (configs.length === 0) {
    return (
      
      <div className="text-center py-12">
        <Mail className="mx-auto h-12 w-12 text-muted" />
        <h3 className="mt-2 text-sm font-medium text-foreground">{t('noEmailConfigurations')}</h3>
        <p className="mt-1 text-sm text-muted">
          {t('getStartedByCreatingANew')}
        </p>
      </div>
    );
  }

  return (
    
    <div className="bg-surface shadow overflow-hidden sm:rounded-xl">
      <ul className="divide-y divide-border">
        {configs.map((config) => (
          
          <li key={config.id}>
            <div className="px-4 py-4 sm:px-6">
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-3">
                  <div
                    className={`p-2 rounded-lg ${
                      config.is_active ? 'bg-success-subtle' : 'bg-background'
                    }`}
                  >
                    <Mail
                      className={`h-5 w-5 ${
                        config.is_active ? 'text-success' : 'text-muted'
                      }`}
                    />
                  </div>
                  <div>
                    <p className="text-sm font-medium text-foreground">{config.name}</p>
                    <p className="text-sm text-muted">{config.email_address}</p>
                  </div>
                </div>
                <div className="flex items-center space-x-4">
                  <span
                    className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                      providerColors[config.provider]
                    }`}
                  >
                    {config.provider}
                  </span>
                  <span
                    className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                      config.is_active
                        ? 'bg-success-subtle text-success'
                        : 'bg-background text-secondary'
                    }`}
                  >
                    {config.is_active ? t('active') : t('inactive')}
                  </span>
                </div>
              </div>

              <div className="mt-4 flex items-center justify-between">
                <div className="flex items-center space-x-6 text-sm text-muted">
                  <span>{t('priorityDefaultpriority', { defaultPriority: config.default_priority })}</span>
                  {config.auto_reply_enabled && (
                    
                    <span className="flex items-center">
                      <Check className="h-4 w-4 text-success me-1" />
                      {t('autoReply')}
                    </span>
                  )}
                  {config.spam_filter_enabled && (
                    
                    <span className="flex items-center">
                      <Check className="h-4 w-4 text-success me-1" />
                      {t('spamFilter')}
                    </span>
                  )}
                </div>
                <div className="flex items-center space-x-2">
                  <button
                    onClick={() => handleToggleActive(config)}
                    className={`p-2 rounded-xl ${
                      config.is_active
                        ? 'text-success hover:bg-success-subtle'
                        : 'text-muted hover:bg-surface-hover'
                    }`}
                    title={config.is_active ? t('deactivate') : t('activate')}
                  >
                    {config.is_active ? (
                      <Power className="h-5 w-5" />
                    ) : (
                      <PowerOff className="h-5 w-5" />
                    )}
                  </button>
                  <button
                    onClick={() => onEdit(config)}
                    className="p-2 text-muted hover:text-secondary hover:bg-surface-hover rounded-xl"
                    title={t('edit')}
                  >
                    <Settings2 className="h-5 w-5" />
                  </button>
                  <button
                    onClick={() => handleDelete(config)}
                    className="p-2 text-error hover:text-error hover:bg-error-subtle rounded-xl"
                    title={t('delete')}
                  >
                    <Trash2 className="h-5 w-5" />
                  </button>
                </div>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

// Logs Tab
function LogsTab({
  logs,
  loading,
  configs,
  filters,
  onFilterChange,
}: {
  logs: EmailLog[];
  loading: boolean;
  configs: EmailConfig[];
  filters: { configId: string; action: string; success: string };
  onFilterChange: (filters: { configId: string; action: string; success: string }) => void;
}) {
  const locale = useLocale();
  const t = useTranslations('admin.email');
  const actionColors: Record<string, string> = {
    created_issue: 'bg-success-subtle text-success',
    added_comment: 'bg-primary-subtle text-primary',
    rejected_spam: 'bg-warning-subtle text-warning',
    rejected_config_disabled: 'bg-background text-secondary',
    rejected_no_config: 'bg-warning-subtle text-warning',
    error: 'bg-error-subtle text-error',
  };

  const actionLabels: Record<string, string> = {
    created_issue: t('createdIssue'),
    added_comment: t('addedComment'),
    rejected_spam: t('rejectedSpam'),
    rejected_config_disabled: t('rejectedDisabled'),
    rejected_no_config: t('rejectedNoConfig'),
    error: t('error'),
  };

  return (
    
    <div className="space-y-4">
      {/* Filters */}
      <div className="bg-surface shadow rounded-lg p-4">
        <div className="flex items-center space-x-4">
          <div className="flex items-center">
            <Filter className="h-5 w-5 text-muted me-2" />
            <span className="text-sm font-medium text-secondary">{t('filters')}</span>
          </div>
          <select
            value={filters.configId}
            onChange={(e) => onFilterChange({ ...filters, configId: e.target.value })}
            className="block rounded-xl border-border-strong shadow-sm focus:border-primary focus:ring-primary/20 focus:border-primary sm:text-sm"
          >
            <option value="">{t('allConfigurations')}</option>
            {configs.map((config) => (
              
              <option key={config.id} value={config.id}>
                {config.name}
              </option>
            ))}
          </select>
          <select
            value={filters.action}
            onChange={(e) => onFilterChange({ ...filters, action: e.target.value })}
            className="block rounded-xl border-border-strong shadow-sm focus:border-primary focus:ring-primary/20 focus:border-primary sm:text-sm"
          >
            <option value="">{t('allActions')}</option>
            <option value="created_issue">{t('createdIssue')}</option>
            <option value="added_comment">{t('addedComment')}</option>
            <option value="rejected_spam">{t('rejectedSpam')}</option>
            <option value="error">{t('error')}</option>
          </select>
          <select
            value={filters.success}
            onChange={(e) => onFilterChange({ ...filters, success: e.target.value })}
            className="block rounded-xl border-border-strong shadow-sm focus:border-primary focus:ring-primary/20 focus:border-primary sm:text-sm"
          >
            <option value="">{t('allResults')}</option>
            <option value="true">{t('successful')}</option>
            <option value="false">{t('failed')}</option>
          </select>
          {(filters.configId || filters.action || filters.success) && (
            
            <button
              onClick={() => onFilterChange({ configId: '', action: '', success: '' })}
              className="text-sm text-muted hover:text-secondary"
            >
              {t('clearFilters')}
            </button>
          )}
        </div>
      </div>

      {/* Logs Table */}
      <div className="bg-surface shadow overflow-hidden sm:rounded-lg">
        {loading ? (
          
          <div className="flex items-center justify-center py-12">
            <RefreshCw className="h-8 w-8 text-muted animate-spin" />
          </div>
        ) : logs.length === 0 ? (
          
          <div className="text-center py-12">
            <Clock className="mx-auto h-12 w-12 text-muted" />
            <h3 className="mt-2 text-sm font-medium text-foreground">{t('noEmailLogs')}</h3>
            <p className="mt-1 text-sm text-muted">
              {t('emailProcessingLogsWillAppearHere')}
            </p>
          </div>
        ) : (
          
          <table className="min-w-full divide-y divide-border">
            <thead className="bg-surface-hover">
              <tr>
                <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                  {t('from')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                  {t('subject')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                  {t('action')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                  {t('result')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                  {t('time')}
                </th>
              </tr>
            </thead>
            <tbody className="bg-surface divide-y divide-border">
              {logs.map((log) => (
                
                <tr key={log.id} className="hover:bg-surface-hover">
                  <td className="px-6 py-4 whitespace-nowrap">
                    <div className="text-sm font-medium text-foreground">
                      {log.from_name || log.from_email}
                    </div>
                    <div className="text-sm text-muted">{log.from_email}</div>
                  </td>
                  <td className="px-6 py-4">
                    <div className="text-sm text-foreground truncate max-w-xs">
                      {log.subject || t('noSubject')}
                    </div>
                    {log.issue_number && (
                      
                      <div className="text-sm text-primary">
                        {t('issueIssuenumber', { issueNumber: log.issue_number })}
                      </div>
                    )}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    <span
                      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                        actionColors[log.action] || 'bg-background text-secondary'
                      }`}
                    >
                      {actionLabels[log.action] || log.action}
                    </span>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    {log.success ? (
                      
                      <span className="inline-flex items-center text-success">
                        <Check className="h-4 w-4 me-1" />
                        {t('success')}
                      </span>
                    ) : (
                      
                      <span className="inline-flex items-center text-error">
                        <AlertCircle className="h-4 w-4 me-1" />
                        {t('failed')}
                      </span>
                    )}
                    {log.error_message && (
                      
                      <div className="text-xs text-error mt-1 truncate max-w-xs">
                        {log.error_message}
                      </div>
                    )}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm text-muted">
                    {new Date(log.created_at).toLocaleString(locale)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

// Setup Guide Tab
function SetupGuideTab({ webhookUrls }: { webhookUrls?: { sendgrid: string; mailgun: string; generic: string; instructions: { sendgrid: string; mailgun: string; generic: string } } }) {
  const t = useTranslations('admin.email');
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  const copyToClipboard = (url: string, provider: string) => {
    navigator.clipboard.writeText(url);
    setCopiedUrl(provider);
    setTimeout(() => setCopiedUrl(null), 2000);
  };

  return (
    
    <div className="space-y-6">
      {/* Overview */}
      <div className="bg-surface shadow rounded-lg p-6">
        <h3 className="text-lg font-medium text-foreground mb-4">{t('howEmailToTicketWorks')}</h3>
        <div className="prose prose-sm text-secondary">
          <ol className="space-y-2">
            <li>{t('createAnEmailConfigurationForEach')}</li>
            <li>{t('configureYourEmailProviderToForward')}</li>
            <li>{t('whenAnEmailArrivesWeAutomatically')}</li>
            <li>{t('repliesToTicketsAreMatchedUsing')}</li>
          </ol>
        </div>
      </div>

      {/* Webhook URLs */}
      {webhookUrls && (
        
        <div className="bg-surface shadow rounded-lg p-6">
          <h3 className="text-lg font-medium text-foreground mb-4">{t('webhookUrls')}</h3>
          <p className="text-sm text-secondary mb-4">
            {t('useTheseUrlsToConfigureYour')}
          </p>
          <div className="space-y-4">
            {/* SendGrid */}
            <div className="border rounded-lg p-4">
              <div className="flex items-center justify-between mb-2">
                <h4 className="font-medium text-foreground">{t('sendgridInboundParse')}</h4>
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-primary-subtle text-primary">
                  {t('recommended')}
                </span>
              </div>
              <div className="flex items-center space-x-2">
                <code className="flex-1 bg-surface-hover px-3 py-2 rounded text-sm text-secondary break-all">
                  {webhookUrls.sendgrid}
                </code>
                <button
                  onClick={() => copyToClipboard(webhookUrls.sendgrid, 'sendgrid')}
                  className="p-2 text-muted hover:text-secondary hover:bg-background rounded"
                >
                  {copiedUrl === 'sendgrid' ? (
                    <Check className="h-5 w-5 text-success" />
                  ) : (
                    <Copy className="h-5 w-5" />
                  )}
                </button>
              </div>
              <p className="mt-2 text-sm text-muted">{webhookUrls.instructions.sendgrid}</p>
            </div>

            {/* Mailgun */}
            <div className="border rounded-lg p-4">
              <h4 className="font-medium text-foreground mb-2">{t('mailgunRoutes')}</h4>
              <div className="flex items-center space-x-2">
                <code className="flex-1 bg-surface-hover px-3 py-2 rounded text-sm text-secondary break-all">
                  {webhookUrls.mailgun}
                </code>
                <button
                  onClick={() => copyToClipboard(webhookUrls.mailgun, 'mailgun')}
                  className="p-2 text-muted hover:text-secondary hover:bg-background rounded"
                >
                  {copiedUrl === 'mailgun' ? (
                    <Check className="h-5 w-5 text-success" />
                  ) : (
                    <Copy className="h-5 w-5" />
                  )}
                </button>
              </div>
              <p className="mt-2 text-sm text-muted">{webhookUrls.instructions.mailgun}</p>
            </div>

            {/* Generic */}
            <div className="border rounded-lg p-4">
              <h4 className="font-medium text-foreground mb-2">{t('genericCustomIntegration')}</h4>
              <div className="flex items-center space-x-2">
                <code className="flex-1 bg-surface-hover px-3 py-2 rounded text-sm text-secondary break-all">
                  {webhookUrls.generic}
                </code>
                <button
                  onClick={() => copyToClipboard(webhookUrls.generic, 'generic')}
                  className="p-2 text-muted hover:text-secondary hover:bg-background rounded"
                >
                  {copiedUrl === 'generic' ? (
                    <Check className="h-5 w-5 text-success" />
                  ) : (
                    <Copy className="h-5 w-5" />
                  )}
                </button>
              </div>
              <p className="mt-2 text-sm text-muted">{webhookUrls.instructions.generic}</p>
            </div>
          </div>
        </div>
      )}

      {/* Provider Setup Instructions */}
      <div className="bg-surface shadow rounded-lg p-6">
        <h3 className="text-lg font-medium text-foreground mb-4">{t('providerSetupInstructions')}</h3>
        <div className="space-y-6">
          <div>
            <h4 className="font-medium text-foreground mb-2">{t('sendgridInboundParse')}</h4>
            <ol className="list-decimal list-inside text-sm text-secondary space-y-1">
              <li>{t('goToSendgridSettings')}{' '}{'>'}{' '}{t('inboundParse')}</li>
              <li>{t('addYourDomainAndConfigureMx')}</li>
              <li>{t('setTheDestinationUrlToOur')}</li>
              <li>{t('enablePostTheRawFullMime')}</li>
              <li>{t('checkSendRawIfYouNeed')}</li>
            </ol>
          </div>

          <div>
            <h4 className="font-medium text-foreground mb-2">{t('mailgunRoutes')}</h4>
            <ol className="list-decimal list-inside text-sm text-secondary space-y-1">
              <li>{t('goToMailgun')}{' '}{'>'}{' '}{t('receiving')}{' '}{'>'}{' '}{t('createRoute')}</li>
              <li>{t('setExpressionTypeToMatchRecipient')}</li>
              <li>{t('addAForwardActionWithOur')}</li>
              <li>{t('setPriorityAndSaveTheRoute')}</li>
            </ol>
          </div>

          <div>
            <h4 className="font-medium text-foreground mb-2">{t('customSmtpForwarding')}</h4>
            <ol className="list-decimal list-inside text-sm text-secondary space-y-1">
              <li>{t('configureYourMailServerToForward')}</li>
              <li>{t('useTheGenericWebhookUrlWith')}</li>
              <li>
                {t('requiredFields')}{' '}<code className="bg-background px-1 rounded">from</code>,{' '}
                <code className="bg-background px-1 rounded">to</code>,{' '}
                <code className="bg-background px-1 rounded">subject</code>
              </li>
              <li>
                {t('optional')}{' '}<code className="bg-background px-1 rounded">textBody</code>,{' '}
                <code className="bg-background px-1 rounded">htmlBody</code>,{' '}
                <code className="bg-background px-1 rounded">messageId</code>,{' '}
                <code className="bg-background px-1 rounded">inReplyTo</code>
              </li>
            </ol>
          </div>
        </div>
      </div>
    </div>
  );
}

// Config Modal
function ConfigModal({
  config,
  onClose,
}: {
  config: EmailConfig | null;
  onClose: () => void;
}) {
  const t = useTranslations('admin.email');
  const createConfig = useCreateEmailConfig();
  const updateConfig = useUpdateEmailConfig();
  const { data: appsData } = useApplications();
  const { data: groupsData } = useGroups();

  const applications = appsData?.data || [];
  const groups = groupsData?.data || [];

  const [formData, setFormData] = useState({
    name: config?.name || '',
    emailAddress: config?.email_address || '',
    provider: config?.provider || 'sendgrid' as EmailProvider,
    defaultPriority: config?.default_priority || 'medium' as 'low' | 'medium' | 'high' | 'critical',
    defaultApplicationId: config?.default_application_id || '',
    defaultAssignedGroup: config?.default_assigned_group || '',
    autoReplyEnabled: config?.auto_reply_enabled || false,
    autoReplyTemplate: config?.auto_reply_template || '',
    spamFilterEnabled: config?.spam_filter_enabled ?? true,
    allowedDomains: config?.allowed_domains?.join('\n') || '',
    blockedDomains: config?.blocked_domains?.join('\n') || '',
  });

  const [activeSettingsTab, setActiveSettingsTab] = useState<'general' | 'defaults' | 'spam' | 'autoreply'>('general');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const data = {
      name: formData.name,
      emailAddress: formData.emailAddress,
      provider: formData.provider,
      defaultPriority: formData.defaultPriority,
      defaultApplicationId: formData.defaultApplicationId || undefined,
      defaultAssignedGroup: formData.defaultAssignedGroup || undefined,
      autoReplyEnabled: formData.autoReplyEnabled,
      autoReplyTemplate: formData.autoReplyTemplate || undefined,
      spamFilterEnabled: formData.spamFilterEnabled,
      allowedDomains: formData.allowedDomains.split('\n').filter(Boolean),
      blockedDomains: formData.blockedDomains.split('\n').filter(Boolean),
    };

    if (config) {
      await updateConfig.mutateAsync({ id: config.id, data });
    } else {
      await createConfig.mutateAsync(data);
    }

    onClose();
  };

  const settingsTabs = [
    { id: 'general' as const, label: t('general') },
    { id: 'defaults' as const, label: t('defaults') },
    { id: 'spam' as const, label: t('spamFilter2') },
    { id: 'autoreply' as const, label: t('autoReply2') },
  ];

  return (
    
    <div className="fixed inset-0 z-50 overflow-y-auto">
      <div className="flex items-center justify-center min-h-screen px-4 pt-4 pb-20 text-center sm:block sm:p-0">
        <div className="fixed inset-0 transition-opacity" onClick={onClose}>
          <div className="absolute inset-0 bg-surface-hover0 opacity-75" />
        </div>

        <div className="inline-block align-bottom bg-surface rounded-lg px-4 pt-5 pb-4 text-start overflow-hidden shadow-xl transform transition-all sm:my-8 sm:align-middle sm:max-w-lg sm:w-full sm:p-6">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-lg font-medium text-foreground">
              {config ? t('editEmailConfiguration') : t('newEmailConfiguration')}
            </h3>
            <button onClick={onClose} className="text-muted hover:text-muted">
              <X className="h-6 w-6" />
            </button>
          </div>

          {/* Settings Tabs */}
          <div className="border-b border-border mb-4">
            <nav className="-mb-px flex space-x-4">
              {settingsTabs.map((tab) => (
                
                <button
                  key={tab.id}
                  onClick={() => setActiveSettingsTab(tab.id)}
                  className={`
                    py-2 px-1 border-b-2 font-medium text-sm
                    ${
                      activeSettingsTab === tab.id
                        ? 'border-primary text-primary'
                        : 'border-transparent text-muted hover:text-secondary hover:border-border-strong'
                    }
                  `}
                >
                  {tab.label}
                </button>
              ))}
            </nav>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {/* General Tab */}
            {activeSettingsTab === 'general' && (
              
              <>
                <div>
                  <label className="block text-sm font-medium text-secondary">{t('name')}</label>
                  <input
                    type="text"
                    required
                    value={formData.name}
                    onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                    className="mt-1 block w-full rounded-xl border-border-strong shadow-sm focus:border-primary focus:ring-primary/20 focus:border-primary sm:text-sm"
                    placeholder={t('supportInbox')}
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-secondary">{t('emailAddress')}</label>
                  <input
                    type="email"
                    required
                    disabled={!!config}
                    value={formData.emailAddress}
                    onChange={(e) => setFormData({ ...formData, emailAddress: e.target.value })}
                    className="mt-1 block w-full rounded-xl border-border-strong shadow-sm focus:border-primary focus:ring-primary/20 focus:border-primary sm:text-sm disabled:bg-background"
                    placeholder={t('supportCompanyCom')}
                  />
                  {config && (
                    
                    <p className="mt-1 text-xs text-muted">{t('emailAddressCannotBeChanged')}</p>
                  )}
                </div>

                <div>
                  <label className="block text-sm font-medium text-secondary">{t('provider')}</label>
                  <select
                    value={formData.provider}
                    onChange={(e) =>
                      setFormData({ ...formData, provider: e.target.value as EmailProvider })
                    }
                    className="mt-1 block w-full rounded-xl border-border-strong shadow-sm focus:border-primary focus:ring-primary/20 focus:border-primary sm:text-sm"
                  >
                    <option value="sendgrid">{t('sendgrid')}</option>
                    <option value="mailgun">{t('mailgun')}</option>
                    <option value="postmark">{t('postmark')}</option>
                    <option value="smtp">{t('customSmtp')}</option>
                  </select>
                </div>
              </>
            )}

            {/* Defaults Tab */}
            {activeSettingsTab === 'defaults' && (
              
              <>
                <div>
                  <label className="block text-sm font-medium text-secondary">
                    {t('defaultPriority')}
                  </label>
                  <select
                    value={formData.defaultPriority}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        defaultPriority: e.target.value as 'low' | 'medium' | 'high' | 'critical',
                      })
                    }
                    className="mt-1 block w-full rounded-xl border-border-strong shadow-sm focus:border-primary focus:ring-primary/20 focus:border-primary sm:text-sm"
                  >
                    <option value="low">{t('low')}</option>
                    <option value="medium">{t('medium')}</option>
                    <option value="high">{t('high')}</option>
                    <option value="critical">{t('critical')}</option>
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-secondary">
                    {t('defaultApplication')}
                  </label>
                  <select
                    value={formData.defaultApplicationId}
                    onChange={(e) =>
                      setFormData({ ...formData, defaultApplicationId: e.target.value })
                    }
                    className="mt-1 block w-full rounded-xl border-border-strong shadow-sm focus:border-primary focus:ring-primary/20 focus:border-primary sm:text-sm"
                  >
                    <option value="">{t('none')}</option>
                    {applications.map((app: { id: string; name: string }) => (
                      
                      <option key={app.id} value={app.id}>
                        {app.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-secondary">
                    {t('defaultAssignedGroup')}
                  </label>
                  <select
                    value={formData.defaultAssignedGroup}
                    onChange={(e) =>
                      setFormData({ ...formData, defaultAssignedGroup: e.target.value })
                    }
                    className="mt-1 block w-full rounded-xl border-border-strong shadow-sm focus:border-primary focus:ring-primary/20 focus:border-primary sm:text-sm"
                  >
                    <option value="">{t('none')}</option>
                    {groups.map((group: { id: string; name: string }) => (
                      
                      <option key={group.id} value={group.id}>
                        {group.name}
                      </option>
                    ))}
                  </select>
                </div>
              </>
            )}

            {/* Spam Filter Tab */}
            {activeSettingsTab === 'spam' && (
              
              <>
                <div className="flex items-center">
                  <input
                    type="checkbox"
                    checked={formData.spamFilterEnabled}
                    onChange={(e) =>
                      setFormData({ ...formData, spamFilterEnabled: e.target.checked })
                    }
                    className="h-4 w-4 text-primary focus:ring-primary/20 focus:border-primary border-border-strong rounded"
                  />
                  <label className="ms-2 block text-sm text-foreground">{t('enableSpamFiltering')}</label>
                </div>

                {formData.spamFilterEnabled && (
                  
                  <>
                    <div>
                      <label className="block text-sm font-medium text-secondary">
                        {t('allowedDomainsOnePerLine')}
                      </label>
                      <textarea
                        value={formData.allowedDomains}
                        onChange={(e) =>
                          setFormData({ ...formData, allowedDomains: e.target.value })
                        }
                        rows={3}
                        className="mt-1 block w-full rounded-xl border-border-strong shadow-sm focus:border-primary focus:ring-primary/20 focus:border-primary sm:text-sm"
                        placeholder={t('companyCom10PartnerCom')}
                      />
                      <p className="mt-1 text-xs text-muted">
                        {t('ifSpecifiedOnlyEmailsFromThese')}
                      </p>
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-secondary">
                        {t('blockedDomainsOnePerLine')}
                      </label>
                      <textarea
                        value={formData.blockedDomains}
                        onChange={(e) =>
                          setFormData({ ...formData, blockedDomains: e.target.value })
                        }
                        rows={3}
                        className="mt-1 block w-full rounded-xl border-border-strong shadow-sm focus:border-primary focus:ring-primary/20 focus:border-primary sm:text-sm"
                        placeholder={t('spamCom10BlockedOrg')}
                      />
                      <p className="mt-1 text-xs text-muted">
                        {t('emailsFromTheseDomainsWillBe')}
                      </p>
                    </div>
                  </>
                )}
              </>
            )}

            {/* Auto-Reply Tab */}
            {activeSettingsTab === 'autoreply' && (
              
              <>
                <div className="flex items-center">
                  <input
                    type="checkbox"
                    checked={formData.autoReplyEnabled}
                    onChange={(e) =>
                      setFormData({ ...formData, autoReplyEnabled: e.target.checked })
                    }
                    className="h-4 w-4 text-primary focus:ring-primary/20 focus:border-primary border-border-strong rounded"
                  />
                  <label className="ms-2 block text-sm text-foreground">
                    {t('sendAutoReplyWhenTicketIs')}
                  </label>
                </div>

                {formData.autoReplyEnabled && (
                  
                  <div>
                    <label className="block text-sm font-medium text-secondary">
                      {t('autoReplyTemplate')}
                    </label>
                    <textarea
                      value={formData.autoReplyTemplate}
                      onChange={(e) =>
                        setFormData({ ...formData, autoReplyTemplate: e.target.value })
                      }
                      rows={6}
                      className="mt-1 block w-full rounded-xl border-border-strong shadow-sm focus:border-primary focus:ring-primary/20 focus:border-primary sm:text-sm"
                      placeholder={t('thankYouForContactingSupportWe')}
                    />
                    <p className="mt-1 text-xs text-muted">
                      {t('availableVariables')}{' '}{t('issueNumber')}, {t('subject2')}, {t('fromEmail')}
                    </p>
                  </div>
                )}
              </>
            )}

            {/* Actions */}
            <div className="mt-6 flex justify-end space-x-3">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 border border-border-strong rounded-xl shadow-sm text-sm font-medium text-secondary bg-surface hover:bg-surface-hover"
              >
                {t('cancel')}
              </button>
              <button
                type="submit"
                disabled={createConfig.isPending || updateConfig.isPending}
                className="px-4 py-2 border border-transparent rounded-xl shadow-sm text-sm font-medium text-white bg-primary hover:bg-primary-hover disabled:opacity-50"
              >
                {createConfig.isPending || updateConfig.isPending
                  ? t('saving')
                  : config
                  ? t('saveChanges')
                  : t('createConfiguration')}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
