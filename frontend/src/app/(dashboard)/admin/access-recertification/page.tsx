'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { useAdminLoad } from '../use-admin-load';

import { useMemo, useState, useCallback } from 'react';
import {
  UserCheck,
  Plus,
  ChevronDown,
  ChevronRight,
  Loader2,
  XCircle,
  Check,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/auth';

interface Campaign {
  id: string;
  name: string;
  description: string | null;
  scope_type: 'all_users' | 'role' | 'group' | 'resource';
  scope_value: string | null;
  owner_id: string;
  owner_email: string | null;
  due_date: string;
  status: 'draft' | 'active' | 'completed' | 'cancelled';
  total_items: number;
  reviewed_items: number;
  created_at: string;
}

interface RecertItem {
  id: string;
  user_email: string | null;
  user_name: string | null;
  resource_type: string;
  resource_name: string | null;
  decision: 'approved' | 'revoked' | 'delegated' | null;
  status: 'pending' | 'decided' | 'escalated';
}

const statusColors: Record<string, { bg: string; text: string }> = {
  draft: { bg: 'bg-background', text: 'text-foreground' },
  active: { bg: 'bg-info-subtle', text: 'text-foreground' },
  completed: { bg: 'bg-success-subtle', text: 'text-success' },
  cancelled: { bg: 'bg-error-subtle', text: 'text-error' },
};

type ScopeType = 'all_users' | 'role' | 'group' | 'resource';

const makeScopeLabels = (t: Translator): Record<ScopeType, string> => ({
  all_users: t('allUsers'),
  role: t('byRole'),
  group: t('byGroup'),
  resource: t('byResource'),
});

export default function AccessRecertificationPage() {
  const locale = useLocale();
  const t = useTranslations('admin.accessRecertification');
  const scopeLabels = useMemo(() => makeScopeLabels(t), [t]);
  const user = useAuthStore((state) => state.user);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [expandedCampaign, setExpandedCampaign] = useState<string | null>(null);
  const [campaignItems, setCampaignItems] = useState<Record<string, RecertItem[]>>({});
  const [loadingItems, setLoadingItems] = useState<Record<string, boolean>>({});

  // Create campaign modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [createForm, setCreateForm] = useState({
    name: '',
    description: '',
    scopeType: 'all_users' as ScopeType,
    scopeValue: '',
    ownerEmail: user?.email || '',
    dueDate: '',
  });
  const [isCreating, setIsCreating] = useState(false);

  const fetchCampaigns = useCallback(() => api.get('/v1/recertification/campaigns'), []);
  const { loading: isLoading, reload: loadCampaigns } = useAdminLoad(
    fetchCampaigns,
    response => {
      setCampaigns(response.data.data || []);
      setError(null);
    },
    err => setError(err instanceof Error ? err.message : t('failedToLoadCampaigns')),
  );

  const loadCampaignItems = async (campaignId: string) => {
    if (campaignItems[campaignId]) return;

    try {
      setLoadingItems((prev) => ({ ...prev, [campaignId]: true }));
      const response = await api.get(`/v1/recertification/campaigns/${campaignId}/items`);
      setCampaignItems((prev) => ({
        ...prev,
        [campaignId]: response.data.data || [],
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToLoadItems');
      setError(message);
    } finally {
      setLoadingItems((prev) => ({ ...prev, [campaignId]: false }));
    }
  };

  const handleExpandCampaign = (campaignId: string) => {
    if (expandedCampaign === campaignId) {
      setExpandedCampaign(null);
    } else {
      setExpandedCampaign(campaignId);
      loadCampaignItems(campaignId);
    }
  };

  const handleCreateCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsCreating(true);

    try {
      await api.post('/v1/recertification/campaigns', {
        name: createForm.name,
        description: createForm.description || undefined,
        scopeType: createForm.scopeType,
        scopeValue: createForm.scopeValue || undefined,
        ownerId: user?.id,
        ownerEmail: createForm.ownerEmail,
        dueDate: createForm.dueDate,
      });
      setShowCreateModal(false);
      setCreateForm({
        name: '',
        description: '',
        scopeType: 'all_users',
        scopeValue: '',
        ownerEmail: user?.email || '',
        dueDate: '',
      });
      loadCampaigns();
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToCreateCampaign');
      setError(message);
    } finally {
      setIsCreating(false);
    }
  };

  const handleLaunchCampaign = async (campaignId: string) => {
    try {
      await api.post(`/v1/recertification/campaigns/${campaignId}/launch`);
      loadCampaigns();
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToLaunchCampaign');
      setError(message);
    }
  };

  const handleCompleteCampaign = async (campaignId: string) => {
    try {
      await api.post(`/v1/recertification/campaigns/${campaignId}/complete`);
      loadCampaigns();
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToCompleteCampaign');
      setError(message);
    }
  };

  const handleDecideItem = async (itemId: string, decision: 'approved' | 'revoked') => {
    try {
      await api.post(`/v1/recertification/items/${itemId}/decide`, {
        reviewerId: user?.id,
        reviewerEmail: user?.email,
        decision,
        comment: '',
      });
      if (expandedCampaign) {
        await loadCampaignItems(expandedCampaign);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToDecideItem');
      setError(message);
    }
  };

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString(locale, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  };

  if (isLoading) {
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

      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <UserCheck className="h-6 w-6 text-secondary" />
          <div>
            <h1 className="text-2xl font-bold text-foreground">{t('accessRecertification')}</h1>
            <p className="text-sm text-muted">{t('periodicUserAccessReviewsForSox')}</p>
          </div>
        </div>
        <Button onClick={() => setShowCreateModal(true)}>
          <Plus className="h-4 w-4 me-2" />
          {t('newCampaign')}
        </Button>
      </div>

      {campaigns.length === 0 ? (
        
        <div className="bg-surface rounded-xl shadow-sm p-12 text-center">
          <UserCheck className="h-12 w-12 text-muted mx-auto mb-4" />
          <h3 className="text-lg font-medium text-foreground mb-2">{t('noCampaignsYet')}</h3>
          <p className="text-muted">{t('createYourFirstAccessRecertificationCampaign')}</p>
        </div>
      ) : (
        
        <div className="space-y-4">
          {campaigns.map((campaign) => {
            const isExpanded = expandedCampaign === campaign.id;
            const items = campaignItems[campaign.id] || [];
            const progressPercent =
              campaign.total_items > 0 ? Math.round((campaign.reviewed_items / campaign.total_items) * 100) : 0;

            return (
              
              <div key={campaign.id} className="bg-surface rounded-xl shadow-sm overflow-hidden">
                <button
                  onClick={() => handleExpandCampaign(campaign.id)}
                  className="w-full px-6 py-4 flex items-center justify-between hover:bg-background"
                >
                  <div className="flex items-center gap-4 flex-1">
                    {isExpanded ? <ChevronDown className="h-5 w-5 text-muted" /> : <ChevronRight className="h-5 w-5 text-muted" />}
                    <div className="text-start flex-1">
                      <h3 className="font-medium text-foreground">{campaign.name}</h3>
                      <p className="text-sm text-muted">{campaign.description}</p>
                    </div>
                    <div className="hidden sm:flex items-center gap-6">
                      <div className="text-end">
                        <p className="text-sm font-medium text-foreground">{scopeLabels[campaign.scope_type]}</p>
                        {campaign.scope_value &&  <p className="text-xs text-muted">{campaign.scope_value}</p>}
                      </div>
                      <div className="text-end">
                        <p className="text-sm font-medium text-foreground">
                          {campaign.reviewed_items}/{campaign.total_items}
                        </p>
                        <p className="text-xs text-muted">{t('progresspercentReviewed', { progressPercent })}</p>
                      </div>
                      <div>
                        <span className={`inline-flex items-center px-3 py-1 rounded-full text-xs font-medium ${statusColors[campaign.status].bg} ${statusColors[campaign.status].text}`}>
                          {campaign.status.charAt(0).toUpperCase() + campaign.status.slice(1)}
                        </span>
                      </div>
                    </div>
                  </div>
                </button>

                {isExpanded && (
                  
                  <div className="border-t border-border p-6 space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-4">
                      <div>
                        <p className="text-xs text-muted uppercase tracking-wider">{t('dueDate')}</p>
                        <p className="text-sm font-medium text-foreground">{formatDate(campaign.due_date)}</p>
                      </div>
                      <div>
                        <p className="text-xs text-muted uppercase tracking-wider">{t('owner')}</p>
                        <p className="text-sm font-medium text-foreground">{campaign.owner_email}</p>
                      </div>
                      <div>
                        <p className="text-xs text-muted uppercase tracking-wider">{t('progress')}</p>
                        <div className="mt-1 w-full bg-surface-hover rounded-full h-2">
                          <div className="bg-primary h-2 rounded-full" style={{ width: `${progressPercent}%` }} />
                        </div>
                      </div>
                      <div className="flex gap-2">
                        {campaign.status === 'draft' && (
                          
                          <Button size="sm" onClick={() => handleLaunchCampaign(campaign.id)}>
                            {t('launch')}
                          </Button>
                        )}
                        {campaign.status === 'active' && (
                          
                          <Button size="sm" variant="outline" onClick={() => handleCompleteCampaign(campaign.id)}>
                            {t('complete')}
                          </Button>
                        )}
                      </div>
                    </div>

                    {loadingItems[campaign.id] ? (
                      
                      <div className="flex items-center justify-center py-8">
                        <Loader2 className="h-6 w-6 animate-spin text-primary" />
                      </div>
                    ) : items.length === 0 ? (
                      
                      <div className="text-center py-8">
                        <p className="text-muted">{t('noItemsToReview')}</p>
                      </div>
                    ) : (
                      
                      <div className="overflow-x-auto">
                        <table className="min-w-full divide-y divide-border">
                          <thead className="bg-background">
                            <tr>
                              <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                                {t('user')}
                              </th>
                              <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                                {t('resource')}
                              </th>
                              <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                                {t('status')}
                              </th>
                              <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                                {t('decision')}
                              </th>
                              <th className="px-6 py-3 text-end text-xs font-medium text-muted uppercase tracking-wider">
                                {t('actions')}
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-border">
                            {items.map((item) => (
                              
                              <tr key={item.id} className="hover:bg-background">
                                <td className="px-6 py-4 whitespace-nowrap">
                                  <div>
                                    <p className="text-sm font-medium text-foreground">{item.user_name}</p>
                                    <p className="text-xs text-muted">{item.user_email}</p>
                                  </div>
                                </td>
                                <td className="px-6 py-4 whitespace-nowrap">
                                  <div>
                                    <p className="text-sm text-foreground">{item.resource_name}</p>
                                    <p className="text-xs text-muted">{item.resource_type}</p>
                                  </div>
                                </td>
                                <td className="px-6 py-4 whitespace-nowrap">
                                  <span
                                    className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                                      item.status === 'pending'
                                        ? 'bg-warning-subtle text-warning'
                                        : item.status === 'escalated'
                                          ? 'bg-error-subtle text-error'
                                          : 'bg-success-subtle text-success'
                                    }`}
                                  >
                                    {item.status.charAt(0).toUpperCase() + item.status.slice(1)}
                                  </span>
                                </td>
                                <td className="px-6 py-4 whitespace-nowrap text-sm text-foreground">
                                  {item.decision ? (
                                    
                                    <span
                                      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                                        item.decision === 'approved'
                                          ? 'bg-success-subtle text-success'
                                          : item.decision === 'revoked'
                                            ? 'bg-error-subtle text-error'
                                            : 'bg-info-subtle text-foreground'
                                      }`}
                                    >
                                      {item.decision.charAt(0).toUpperCase() + item.decision.slice(1)}
                                    </span>
                                  ) : (
                                    
                                    <span className="text-muted">{t('pending')}</span>
                                  )}
                                </td>
                                <td className="px-6 py-4 whitespace-nowrap text-end space-x-2">
                                  {item.status === 'pending' && (
                                    
                                    <>
                                      <button
                                        onClick={() => handleDecideItem(item.id, 'approved')}
                                        className="inline-flex items-center px-3 py-1 rounded-xl text-xs font-medium bg-success-subtle text-success hover:bg-success-subtle"
                                      >
                                        <Check className="h-3 w-3 me-1" />
                                        {t('approve')}
                                      </button>
                                      <button
                                        onClick={() => handleDecideItem(item.id, 'revoked')}
                                        className="inline-flex items-center px-3 py-1 rounded-xl text-xs font-medium bg-error-subtle text-error hover:bg-error-subtle"
                                      >
                                        <X className="h-3 w-3 me-1" />
                                        {t('revoke')}
                                      </button>
                                    </>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {showCreateModal && (
        
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-surface rounded-xl shadow-sm-lg max-w-md w-full mx-4">
            <div className="px-6 py-4 border-b border-border">
              <h2 className="text-lg font-semibold text-foreground">{t('createCampaign')}</h2>
            </div>
            <form onSubmit={handleCreateCampaign} className="p-6 space-y-4">
              <div>
                <label className="block text-sm font-medium text-secondary mb-1">{t('campaignName')}</label>
                <input
                  type="text"
                  required
                  value={createForm.name}
                  onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })}
                  className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-secondary mb-1">{t('description')}</label>
                <textarea
                  value={createForm.description}
                  onChange={(e) => setCreateForm({ ...createForm, description: e.target.value })}
                  rows={3}
                  className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-secondary mb-1">{t('scopeType')}</label>
                <select
                  value={createForm.scopeType}
                  onChange={(e) => setCreateForm({ ...createForm, scopeType: e.target.value as ScopeType })}
                  className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                >
                  {Object.entries(scopeLabels).map(([key, label]) => (
                    
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              {createForm.scopeType !== 'all_users' && (
                
                <div>
                  <label className="block text-sm font-medium text-secondary mb-1">{t('scopeValue')}</label>
                  <input
                    type="text"
                    value={createForm.scopeValue}
                    onChange={(e) => setCreateForm({ ...createForm, scopeValue: e.target.value })}
                    placeholder={t('enterScopetype', { scopeType: createForm.scopeType })}
                    className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                  />
                </div>
              )}
              <div>
                <label className="block text-sm font-medium text-secondary mb-1">{t('ownerEmail')}</label>
                <input
                  type="email"
                  required
                  value={createForm.ownerEmail}
                  onChange={(e) => setCreateForm({ ...createForm, ownerEmail: e.target.value })}
                  className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-secondary mb-1">{t('dueDate')}</label>
                <input
                  type="date"
                  required
                  value={createForm.dueDate}
                  onChange={(e) => setCreateForm({ ...createForm, dueDate: e.target.value })}
                  className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                />
              </div>
              <div className="flex gap-3 pt-4">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowCreateModal(false)}
                  className="flex-1"
                >
                  {t('cancel')}
                </Button>
                <Button type="submit" disabled={isCreating} className="flex-1">
                  {isCreating && <Loader2 className="h-4 w-4 me-2 animate-spin" />}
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
