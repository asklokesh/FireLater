'use client';

import { useLocale, useTranslations } from 'next-intl';

import { useAdminLoad } from '../use-admin-load';

import { useState, useCallback } from 'react';
import { KeyRound, Check, X, Clock, AlertCircle, RefreshCw, Edit2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/auth';

interface PrivilegedGrant {
  id: string;
  requester_id: string;
  requester_email: string | null;
  privilege_type: string;
  reason: string;
  requested_duration_hours: number;
  status: 'pending' | 'active' | 'expired' | 'revoked' | 'rejected';
  granted_at: string | null;
  expires_at: string | null;
  approver_id: string | null;
  approver_email: string | null;
  created_at: string;
  updated_at: string;
}

interface PrivilegeConfig {
  id: string;
  privilege_type: string;
  max_duration_hours: number;
  requires_approver: boolean;
  auto_approve: boolean;
  allowed_roles: string[];
}

interface SummaryStats {
  total: number;
  pending: number;
  active: number;
  revoked: number;
}

type TabType = 'pending' | 'active' | 'all' | 'configs';

export default function PAMPage() {
  const t = useTranslations('admin.pam');
  const [activeTab, setActiveTab] = useState<TabType>('pending');
  const [grants, setGrants] = useState<PrivilegedGrant[]>([]);
  const [configs, setConfigs] = useState<PrivilegeConfig[]>([]);
  const [summary, setSummary] = useState<SummaryStats>({ total: 0, pending: 0, active: 0, revoked: 0 });
  const [error, setError] = useState<string | null>(null);
  const [editingConfig, setEditingConfig] = useState<PrivilegeConfig | null>(null);
  const [showConfigModal, setShowConfigModal] = useState(false);
  const user = useAuthStore((state) => state.user);

  const fetchGrants = useCallback(() => Promise.all([
    api.get<PrivilegedGrant[]>('/v1/pam/grants'),
    activeTab === 'configs' ? api.get<PrivilegeConfig[]>('/v1/pam/config') : undefined,
  ]), [activeTab]);
  const { loading: loading, reload: loadData } = useAdminLoad(
    fetchGrants,
    ([grantsResult, configResult]) => {
      const all = grantsResult.data;
      setSummary({
        total: all.length, pending: all.filter(grant => grant.status === 'pending').length,
        active: all.filter(grant => grant.status === 'active').length,
        revoked: all.filter(grant => grant.status === 'revoked').length,
      });
      setGrants(activeTab === 'all' ? all : all.filter(grant => grant.status === activeTab));
      if (configResult) setConfigs(configResult.data);
      setError(null);
    },
    err => setError(err instanceof Error ? err.message : t('failedToLoadData')),
  );

  const handleApprove = async (grantId: string) => {
    if (!user) return;
    try {
      await api.post(`/v1/pam/grants/${grantId}/approve`, {
        approverId: user.id,
        approverEmail: user.email,
      });
      loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('failedToApproveGrant'));
    }
  };

  const handleRevoke = async (grantId: string) => {
    const reason = prompt(t('enterReasonForRevocation'));
    if (!reason) return;
    if (!user) return;

    try {
      await api.post(`/v1/pam/grants/${grantId}/revoke`, {
        revokedBy: user.id,
        reason,
      });
      loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('failedToRevokeGrant'));
    }
  };

  const handleUpdateConfig = async (config: PrivilegeConfig) => {
    try {
      await api.put(`/v1/pam/config/${config.privilege_type}`, {
        maxDurationHours: config.max_duration_hours,
        requiresApprover: config.requires_approver,
        autoApprove: config.auto_approve,
      });
      setEditingConfig(null);
      setShowConfigModal(false);
      loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('failedToUpdateConfig'));
    }
  };

  const tabs = [
    { id: 'pending' as TabType, label: t('pending'), count: summary.pending },
    { id: 'active' as TabType, label: t('active'), count: summary.active },
    { id: 'all' as TabType, label: t('allGrants'), count: summary.total },
    { id: 'configs' as TabType, label: t('configurations') },
  ];

  return (
    
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <div className="flex items-center space-x-3">
            <KeyRound className="h-8 w-8 text-foreground" />
            <div>
              <h1 className="text-2xl font-semibold text-foreground">{t('privilegedAccessManagement')}</h1>
              <p className="mt-1 text-sm text-muted">{t('justInTimePrivilegedAccessGrants')}</p>
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-4 gap-4">
        <StatCard label={t('totalGrants')} value={summary.total} />
        <StatCard label={t('pending')} value={summary.pending} highlight="yellow" />
        <StatCard label={t('active')} value={summary.active} highlight="green" />
        <StatCard label={t('revoked')} value={summary.revoked} highlight="red" />
      </div>

      {error && (
        
        <div className="bg-error-subtle border border-red-200 rounded-xl p-4 flex items-start space-x-3">
          <AlertCircle className="h-5 w-5 text-error mt-0.5" />
          <div className="flex-1">
            <p className="text-sm font-medium text-error">{error}</p>
            <button onClick={() => setError(null)} className="text-xs text-error mt-1">
              {t('dismiss')}
            </button>
          </div>
        </div>
      )}

      <div className="border-b border-border">
        <nav className="-mb-px flex space-x-8">
          {tabs.map((tab) => (
            
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`py-4 px-1 border-b-2 font-medium text-sm flex items-center space-x-2 ${
                activeTab === tab.id
                  ? 'border-primary text-primary'
                  : 'border-transparent text-muted hover:text-secondary hover:border-border-strong'
              }`}
            >
              <span>{tab.label}</span>
              {tab.count !== undefined && (
                
                <span
                  className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                    activeTab === tab.id ? 'bg-info-subtle text-foreground' : 'bg-background text-foreground'
                  }`}
                >
                  {tab.count}
                </span>
              )}
            </button>
          ))}
        </nav>
      </div>

      {loading ? (
        
        <div className="flex items-center justify-center py-12">
          <RefreshCw className="h-8 w-8 text-muted animate-spin" />
        </div>
      ) : activeTab === 'configs' ? (
        <ConfigsTab configs={configs} onEdit={(config) => {
          setEditingConfig(config);
          setShowConfigModal(true);
        }} />
      ) : (
        <GrantsTable
          grants={grants}
          onApprove={handleApprove}
          onRevoke={handleRevoke}
          status={activeTab}
        />
      )}

      {showConfigModal && editingConfig && (
        <ConfigModal
          config={editingConfig}
          onSave={handleUpdateConfig}
          onClose={() => {
            setShowConfigModal(false);
            setEditingConfig(null);
          }}
        />
      )}
    </div>
  );
}

function StatCard({
  label,
  value,
  highlight,
}: {
  label: string;
  value: number;
  highlight?: 'yellow' | 'green' | 'red';
}) {
  const colors = {
    yellow: 'bg-warning-subtle border-yellow-200',
    green: 'bg-success-subtle border-green-200',
    red: 'bg-error-subtle border-red-200',
  };

  return (
    
    <div className={`border rounded-xl p-4 ${highlight ? colors[highlight] : 'bg-surface border-border'}`}>
      <p className="text-sm text-secondary">{label}</p>
      <p className="text-3xl font-semibold text-foreground mt-2">{value}</p>
    </div>
  );
}

function GrantsTable({
  grants,
  onApprove,
  onRevoke,
  status,
}: {
  grants: PrivilegedGrant[];
  onApprove: (id: string) => void;
  onRevoke: (id: string) => void;
  status: string;
}) {
  const locale = useLocale();
  const t = useTranslations('admin.pam');
  if (grants.length === 0) {
    return (
      
      <div className="text-center py-12 bg-surface border rounded-xl">
        <Clock className="mx-auto h-12 w-12 text-muted" />
        <h3 className="mt-2 text-sm font-medium text-foreground">{t('noGrantsFound')}</h3>
        <p className="mt-1 text-sm text-muted">{t('noPrivilegedAccessGrantsWithThis')}</p>
      </div>
    );
  }

  return (
    
    <div className="bg-surface shadow-sm overflow-hidden sm:rounded-xl">
      <table className="min-w-full divide-y divide-border">
        <thead className="bg-background">
          <tr>
            <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">{t('requester')}</th>
            <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">{t('privilegeType')}</th>
            <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">{t('reason')}</th>
            <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">{t('duration')}</th>
            <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">{t('status')}</th>
            <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">{t('requested')}</th>
            {status !== 'pending' && (
              
              <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">{t('expires')}</th>
            )}
            <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">{t('actions')}</th>
          </tr>
        </thead>
        <tbody className="bg-surface divide-y divide-border">
          {grants.map((grant) => (
            
            <tr key={grant.id} className="hover:bg-background">
              <td className="px-6 py-4 whitespace-nowrap">
                <div className="text-sm font-medium text-foreground">{grant.requester_email || grant.requester_id}</div>
              </td>
              <td className="px-6 py-4 whitespace-nowrap">
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-info-subtle text-foreground">
                  {grant.privilege_type}
                </span>
              </td>
              <td className="px-6 py-4">
                <p className="text-sm text-foreground max-w-xs truncate">{grant.reason}</p>
              </td>
              <td className="px-6 py-4 whitespace-nowrap text-sm text-muted">
                {t('requesteddurationhoursHours', { requestedDurationHours: grant.requested_duration_hours })}
              </td>
              <td className="px-6 py-4 whitespace-nowrap">
                <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${status === 'pending' ? 'bg-warning-subtle text-warning' : 'bg-success-subtle text-success'}`}>
                  {grant.status.charAt(0).toUpperCase() + grant.status.slice(1)}
                </span>
              </td>
              <td className="px-6 py-4 whitespace-nowrap text-sm text-muted">
                {new Date(grant.created_at).toLocaleDateString(locale)}
              </td>
              {status !== 'pending' && (
                
                <td className="px-6 py-4 whitespace-nowrap text-sm text-muted">
                  {grant.expires_at ? new Date(grant.expires_at).toLocaleDateString(locale) : '-'}
                </td>
              )}
              <td className="px-6 py-4 whitespace-nowrap text-sm font-medium space-x-2">
                {status === 'pending' && (
                  
                  <>
                    <button
                      onClick={() => onApprove(grant.id)}
                      className="text-success hover:text-success inline-flex items-center space-x-1"
                    >
                      <Check className="h-4 w-4" />
                      <span>{t('approve')}</span>
                    </button>
                    <button
                      onClick={() => onRevoke(grant.id)}
                      className="text-error hover:text-error inline-flex items-center space-x-1"
                    >
                      <X className="h-4 w-4" />
                      <span>{t('reject')}</span>
                    </button>
                  </>
                )}
                {status === 'active' && (
                  
                  <button
                    onClick={() => onRevoke(grant.id)}
                    className="text-error hover:text-error inline-flex items-center space-x-1"
                  >
                    <X className="h-4 w-4" />
                    <span>{t('revoke')}</span>
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ConfigsTab({ configs, onEdit }: { configs: PrivilegeConfig[]; onEdit: (config: PrivilegeConfig) => void }) {
  const t = useTranslations('admin.pam');
  if (configs.length === 0) {
    return (
      
      <div className="text-center py-12 bg-surface border rounded-xl">
        <AlertCircle className="mx-auto h-12 w-12 text-muted" />
        <h3 className="mt-2 text-sm font-medium text-foreground">{t('noConfigurations')}</h3>
        <p className="mt-1 text-sm text-muted">{t('configurePrivilegeTypesToEnablePam')}</p>
      </div>
    );
  }

  return (
    
    <div className="bg-surface shadow-sm overflow-hidden sm:rounded-xl">
      <table className="min-w-full divide-y divide-border">
        <thead className="bg-background">
          <tr>
            <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">{t('privilegeType')}</th>
            <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">{t('maxDuration')}</th>
            <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">{t('requiresApprover')}</th>
            <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">{t('autoApprove')}</th>
            <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">{t('allowedRoles')}</th>
            <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">{t('actions')}</th>
          </tr>
        </thead>
        <tbody className="bg-surface divide-y divide-border">
          {configs.map((config) => (
            
            <tr key={config.id} className="hover:bg-background">
              <td className="px-6 py-4 whitespace-nowrap">
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-info-subtle text-info">
                  {config.privilege_type}
                </span>
              </td>
              <td className="px-6 py-4 whitespace-nowrap text-sm text-foreground">
                {t('maxdurationhoursHours', { maxDurationHours: config.max_duration_hours })}
              </td>
              <td className="px-6 py-4 whitespace-nowrap">
                {config.requires_approver ? (
                  <Check className="h-5 w-5 text-success" />
                ) : (
                  <X className="h-5 w-5 text-muted" />
                )}
              </td>
              <td className="px-6 py-4 whitespace-nowrap">
                {config.auto_approve ? (
                  <Check className="h-5 w-5 text-success" />
                ) : (
                  <X className="h-5 w-5 text-muted" />
                )}
              </td>
              <td className="px-6 py-4 text-sm text-muted">
                {config.allowed_roles?.length > 0 ? config.allowed_roles.join(', ') : '-'}
              </td>
              <td className="px-6 py-4 whitespace-nowrap text-sm font-medium">
                <button
                  onClick={() => onEdit(config)}
                  className="text-primary hover:text-primary inline-flex items-center space-x-1"
                >
                  <Edit2 className="h-4 w-4" />
                  <span>{t('edit')}</span>
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ConfigModal({
  config,
  onSave,
  onClose,
}: {
  config: PrivilegeConfig;
  onSave: (config: PrivilegeConfig) => void;
  onClose: () => void;
}) {
  const t = useTranslations('admin.pam');
  const [formData, setFormData] = useState({
    max_duration_hours: config.max_duration_hours,
    requires_approver: config.requires_approver,
    auto_approve: config.auto_approve,
  });
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      await onSave({
        ...config,
        ...formData,
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    
    <div className="fixed inset-0 z-50 overflow-y-auto">
      <div className="flex items-center justify-center min-h-screen px-4 pt-4 pb-20 text-center sm:block sm:p-0">
        <div className="fixed inset-0 transition-opacity" onClick={onClose}>
          <div className="absolute inset-0 bg-background0 opacity-75" />
        </div>

        <div className="inline-block align-bottom bg-surface rounded-xl px-4 pt-5 pb-4 text-start overflow-hidden shadow-sm-xl transform transition-all sm:my-8 sm:align-middle sm:max-w-lg sm:w-full sm:p-6">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-lg font-medium text-foreground">
              {t('editPrivilegetypeConfiguration', { privilegeType: config.privilege_type })}
            </h3>
            <button onClick={onClose} className="text-muted hover:text-muted">
              <X className="h-6 w-6" />
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-secondary">{t('maxDurationHours')}</label>
              <input
                type="number"
                min="1"
                value={formData.max_duration_hours}
                onChange={(e) =>
                  setFormData({ ...formData, max_duration_hours: parseInt(e.target.value) })
                }
                className="mt-1 block w-full rounded-xl border-border-strong shadow-sm-sm focus:border-primary focus:ring-primary/20 focus:border-primary sm:text-sm"
              />
            </div>

            <div className="space-y-3">
              <div className="flex items-center">
                <input
                  type="checkbox"
                  id="requires_approver"
                  checked={formData.requires_approver}
                  onChange={(e) =>
                    setFormData({ ...formData, requires_approver: e.target.checked })
                  }
                  className="h-4 w-4 text-primary focus:ring-primary/20 focus:border-primary border-border-strong rounded"
                />
                <label htmlFor="requires_approver" className="ms-2 block text-sm text-foreground">
                  {t('requiresApproval')}
                </label>
              </div>

              <div className="flex items-center">
                <input
                  type="checkbox"
                  id="auto_approve"
                  checked={formData.auto_approve}
                  onChange={(e) => setFormData({ ...formData, auto_approve: e.target.checked })}
                  className="h-4 w-4 text-primary focus:ring-primary/20 focus:border-primary border-border-strong rounded"
                />
                <label htmlFor="auto_approve" className="ms-2 block text-sm text-foreground">
                  {t('autoApprove')}
                </label>
              </div>
            </div>

            <div className="mt-6 flex justify-end space-x-3">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 border border-border-strong rounded-xl shadow-sm-sm text-sm font-medium text-secondary bg-surface hover:bg-background"
              >
                {t('cancel')}
              </button>
              <button
                type="submit"
                disabled={loading}
                className="px-4 py-2 border border-transparent rounded-xl shadow-sm-sm text-sm font-medium text-white bg-primary hover:hover:bg-primary-hover disabled:opacity-50"
              >
                {loading ? t('saving') : t('saveChanges')}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
