'use client';

import { useLocale, useTranslations } from 'next-intl';

import { useState } from 'react';
import {
  Key,
  Webhook,
  Plug,
  Plus,
  Trash2,
  Eye,
  EyeOff,
  Copy,
  Check,
  AlertCircle,
  CheckCircle,
  Clock,
  Send,
  RefreshCw,
  ExternalLink,
} from 'lucide-react';
import {
  useApiKeys,
  useCreateApiKey,
  useUpdateApiKey,
  useDeleteApiKey,
  useWebhooks,
  useCreateWebhook,
  useUpdateWebhook,
  useDeleteWebhook,
  useTestWebhook,
  useWebhookEvents,
  useWebhookDeliveries,
  useIntegrations,
  useCreateIntegration,
  useUpdateIntegration,
  useDeleteIntegration,
  useTestIntegration,
  useIntegrationTypes,
  ApiKey,
  Webhook as WebhookType,
  WebhookDelivery,
  Integration,
} from '@/hooks/useApi';

// Tab components
function ApiKeysTab() {
  const locale = useLocale();
  const tr = useTranslations('admin.integrations');
  const { data: apiKeysData, isLoading } = useApiKeys({ includeInactive: true });
  const createApiKey = useCreateApiKey();
  const updateApiKey = useUpdateApiKey();
  const deleteApiKey = useDeleteApiKey();
  const [showModal, setShowModal] = useState(false);
  const [newKeyResult, setNewKeyResult] = useState<{ key: string; prefix: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [formData, setFormData] = useState({
    name: '',
    description: '',
    rateLimit: 1000,
    expiresAt: '',
  });

  const apiKeys = apiKeysData?.data || [];

  const handleCreate = async () => {
    try {
      const result = await createApiKey.mutateAsync({
        name: formData.name,
        description: formData.description || undefined,
        rateLimit: formData.rateLimit,
        expiresAt: formData.expiresAt || undefined,
      });
      setNewKeyResult({ key: result.key, prefix: result.data.key_prefix });
      setFormData({ name: '', description: '', rateLimit: 1000, expiresAt: '' });
    } catch {
      // Error handling
    }
  };

  const handleCopyKey = async () => {
    if (newKeyResult) {
      await navigator.clipboard.writeText(newKeyResult.key);
      setCopiedKey(true);
      setTimeout(() => setCopiedKey(false), 2000);
    }
  };

  const handleToggleActive = async (key: ApiKey) => {
    await updateApiKey.mutateAsync({
      id: key.id,
      data: { isActive: !key.is_active },
    });
  };

  const handleDelete = async (id: string) => {
    if (confirm(tr('areYouSureYouWantTo'))) {
      await deleteApiKey.mutateAsync(id);
    }
  };

  if (isLoading) {
    return  <div className="animate-pulse">{tr('loadingApiKeys')}</div>;
  }

  return (
    
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h3 className="text-lg font-medium text-foreground">{tr('apiKeys')}</h3>
          <p className="text-sm text-muted">
            {tr('manageApiKeysForProgrammaticAccess')}
          </p>
        </div>
        <button
          onClick={() => setShowModal(true)}
          className="inline-flex items-center px-4 py-2 bg-primary text-white rounded-lg hover:bg-primary-hover"
        >
          <Plus className="h-4 w-4 me-2" />
          {tr('createApiKey')}
        </button>
      </div>

      {/* New key result modal */}
      {newKeyResult && (
        
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-surface rounded-lg p-6 max-w-lg w-full mx-4">
            <div className="flex items-center text-success mb-4">
              <CheckCircle className="h-6 w-6 me-2" />
              <h3 className="text-lg font-medium">{tr('apiKeyCreated')}</h3>
            </div>
            <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4 mb-4">
              <p className="text-sm text-warning mb-2">
                <strong>{tr('important')}</strong>{' '}{tr('copyYourApiKeyNowYou')}
              </p>
              <div className="flex items-center gap-2 bg-surface p-2 rounded border font-mono text-sm break-all">
                <span className="flex-1">{newKeyResult.key}</span>
                <button
                  onClick={handleCopyKey}
                  className="p-1 hover:bg-background rounded"
                >
                  {copiedKey ? <Check className="h-4 w-4 text-success" /> : <Copy className="h-4 w-4" />}
                </button>
              </div>
            </div>
            <button
              onClick={() => {
                setNewKeyResult(null);
                setShowModal(false);
              }}
              className="w-full px-4 py-2 bg-background text-secondary rounded-lg hover:bg-surface-hover"
            >
              {tr('done')}
            </button>
          </div>
        </div>
      )}

      {/* Create modal */}
      {showModal && !newKeyResult && (
        
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-surface rounded-lg p-6 max-w-md w-full mx-4">
            <h3 className="text-lg font-medium text-foreground mb-4">{tr('createApiKey')}</h3>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-secondary">{tr('name')}</label>
                <input
                  type="text"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  className="mt-1 block w-full border border-border-strong rounded-lg px-3 py-2"
                  placeholder={tr('eGProductionApi')}
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-secondary">{tr('description')}</label>
                <textarea
                  value={formData.description}
                  onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                  className="mt-1 block w-full border border-border-strong rounded-lg px-3 py-2"
                  rows={2}
                  placeholder={tr('optionalDescription')}
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-secondary">{tr('rateLimitRequestsHour')}</label>
                <input
                  type="number"
                  value={formData.rateLimit}
                  onChange={(e) => setFormData({ ...formData, rateLimit: parseInt(e.target.value) || 1000 })}
                  className="mt-1 block w-full border border-border-strong rounded-lg px-3 py-2"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-secondary">{tr('expiresAtOptional')}</label>
                <input
                  type="datetime-local"
                  value={formData.expiresAt}
                  onChange={(e) => setFormData({ ...formData, expiresAt: e.target.value })}
                  className="mt-1 block w-full border border-border-strong rounded-lg px-3 py-2"
                />
              </div>
            </div>
            <div className="mt-6 flex gap-3">
              <button
                onClick={() => setShowModal(false)}
                className="flex-1 px-4 py-2 border border-border-strong text-secondary rounded-lg hover:bg-surface-hover"
              >
                {tr('cancel')}
              </button>
              <button
                onClick={handleCreate}
                disabled={!formData.name || createApiKey.isPending}
                className="flex-1 px-4 py-2 bg-primary text-white rounded-lg hover:bg-primary-hover disabled:opacity-50"
              >
                {createApiKey.isPending ? tr('creating') : tr('create')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* API Keys list */}
      <div className="bg-surface rounded-lg border">
        {apiKeys.length === 0 ? (
          
          <div className="p-8 text-center text-muted">
            <Key className="h-12 w-12 mx-auto mb-4 opacity-50" />
            <p>{tr('noApiKeysCreatedYet')}</p>
          </div>
        ) : (
          
          <table className="min-w-full divide-y divide-gray-200">
            <thead className="bg-surface-hover">
              <tr>
                <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase">{tr('name')}</th>
                <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase">{tr('keyPrefix')}</th>
                <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase">{tr('status')}</th>
                <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase">{tr('usage')}</th>
                <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase">{tr('lastUsed')}</th>
                <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase">{tr('actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200">
              {apiKeys.map((key: ApiKey) => (
                
                <tr key={key.id}>
                  <td className="px-6 py-4">
                    <div>
                      <div className="font-medium text-foreground">{key.name}</div>
                      {key.description && (
                        
                        <div className="text-sm text-muted">{key.description}</div>
                      )}
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    <code className="text-sm bg-background px-2 py-1 rounded">{key.key_prefix}...</code>
                  </td>
                  <td className="px-6 py-4">
                    <span
                      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                        key.is_active
                          ? 'bg-success-subtle text-success'
                          : 'bg-background text-secondary'
                      }`}
                    >
                      {key.is_active ? tr('active') : tr('inactive')}
                    </span>
                  </td>
                  <td className="px-6 py-4 text-sm text-muted">
                    {tr('dateDate2Hr', { date: key.usage_count.toLocaleString(locale), date2: key.rate_limit.toLocaleString(locale) })}
                  </td>
                  <td className="px-6 py-4 text-sm text-muted">
                    {key.last_used_at
                      ? new Date(key.last_used_at).toLocaleDateString(locale)
                      : tr('never')}
                  </td>
                  <td className="px-6 py-4">
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => handleToggleActive(key)}
                        className="p-1 text-muted hover:text-secondary"
                        title={key.is_active ? tr('deactivate') : tr('activate')}
                      >
                        {key.is_active ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                      <button
                        onClick={() => handleDelete(key.id)}
                        className="p-1 text-error hover:text-error"
                        title={tr('delete')}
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
    </div>
  );
}

function WebhooksTab() {
  const locale = useLocale();
  const tr = useTranslations('admin.integrations');
  const { data: webhooksData, isLoading } = useWebhooks({ includeInactive: true });
  const { data: eventsData } = useWebhookEvents();
  const createWebhook = useCreateWebhook();
  const updateWebhook = useUpdateWebhook();
  const deleteWebhook = useDeleteWebhook();
  const testWebhook = useTestWebhook();
  const [showModal, setShowModal] = useState(false);
  const [_selectedWebhook, _setSelectedWebhook] = useState<WebhookType | null>(null);
  const [showDeliveries, setShowDeliveries] = useState<string | null>(null);
  const [formData, setFormData] = useState({
    name: '',
    description: '',
    url: '',
    secret: '',
    events: [] as string[],
    retryCount: 3,
    timeout: 30,
  });

  const webhooks = webhooksData?.data || [];
  const availableEvents = eventsData?.data || [];

  const handleCreate = async () => {
    try {
      await createWebhook.mutateAsync({
        name: formData.name,
        description: formData.description || undefined,
        url: formData.url,
        secret: formData.secret || undefined,
        events: formData.events,
        retryCount: formData.retryCount,
        timeout: formData.timeout,
      });
      setShowModal(false);
      setFormData({ name: '', description: '', url: '', secret: '', events: [], retryCount: 3, timeout: 30 });
    } catch {
      // Error handling
    }
  };

  const handleToggleActive = async (webhook: WebhookType) => {
    await updateWebhook.mutateAsync({
      id: webhook.id,
      data: { isActive: !webhook.is_active },
    });
  };

  const handleTest = async (id: string) => {
    try {
      await testWebhook.mutateAsync(id);
      alert(tr('testWebhookSentSuccessfully'));
    } catch {
      alert(tr('failedToSendTestWebhook'));
    }
  };

  const handleDelete = async (id: string) => {
    if (confirm(tr('areYouSureYouWantTo2'))) {
      await deleteWebhook.mutateAsync(id);
    }
  };

  const toggleEvent = (event: string) => {
    setFormData((prev) => ({
      ...prev,
      events: prev.events.includes(event)
        ? prev.events.filter((e) => e !== event)
        : [...prev.events, event],
    }));
  };

  if (isLoading) {
    return  <div className="animate-pulse">{tr('loadingWebhooks')}</div>;
  }

  return (
    
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h3 className="text-lg font-medium text-foreground">{tr('webhooks')}</h3>
          <p className="text-sm text-muted">
            {tr('sendRealTimeNotificationsToExternal')}
          </p>
        </div>
        <button
          onClick={() => setShowModal(true)}
          className="inline-flex items-center px-4 py-2 bg-primary text-white rounded-lg hover:bg-primary-hover"
        >
          <Plus className="h-4 w-4 me-2" />
          {tr('createWebhook')}
        </button>
      </div>

      {/* Create modal */}
      {showModal && (
        
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-surface rounded-lg p-6 max-w-lg w-full mx-4 max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-medium text-foreground mb-4">{tr('createWebhook')}</h3>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-secondary">{tr('name')}</label>
                <input
                  type="text"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  className="mt-1 block w-full border border-border-strong rounded-lg px-3 py-2"
                  placeholder={tr('eGSlackNotifications')}
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-secondary">{tr('url')}</label>
                <input
                  type="url"
                  value={formData.url}
                  onChange={(e) => setFormData({ ...formData, url: e.target.value })}
                  className="mt-1 block w-full border border-border-strong rounded-lg px-3 py-2"
                  placeholder="https://example.com/webhook"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-secondary">{tr('secretOptional')}</label>
                <input
                  type="text"
                  value={formData.secret}
                  onChange={(e) => setFormData({ ...formData, secret: e.target.value })}
                  className="mt-1 block w-full border border-border-strong rounded-lg px-3 py-2"
                  placeholder={tr('usedForHmacSignatureVerification')}
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-secondary mb-2">{tr('events')}</label>
                <div className="border rounded-lg p-3 max-h-48 overflow-y-auto">
                  <div className="grid grid-cols-2 gap-2">
                    {availableEvents.map((event: string) => (
                      
                      <label key={event} className="flex items-center text-sm">
                        <input
                          type="checkbox"
                          checked={formData.events.includes(event)}
                          onChange={() => toggleEvent(event)}
                          className="rounded border-border-strong text-primary"
                        />
                        <span className="ms-2">{event}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-secondary">{tr('retryCount')}</label>
                  <input
                    type="number"
                    value={formData.retryCount}
                    onChange={(e) => setFormData({ ...formData, retryCount: parseInt(e.target.value) || 3 })}
                    className="mt-1 block w-full border border-border-strong rounded-lg px-3 py-2"
                    min={0}
                    max={10}
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-secondary">{tr('timeoutSeconds')}</label>
                  <input
                    type="number"
                    value={formData.timeout}
                    onChange={(e) => setFormData({ ...formData, timeout: parseInt(e.target.value) || 30 })}
                    className="mt-1 block w-full border border-border-strong rounded-lg px-3 py-2"
                    min={1}
                    max={120}
                  />
                </div>
              </div>
            </div>
            <div className="mt-6 flex gap-3">
              <button
                onClick={() => setShowModal(false)}
                className="flex-1 px-4 py-2 border border-border-strong text-secondary rounded-lg hover:bg-surface-hover"
              >
                {tr('cancel')}
              </button>
              <button
                onClick={handleCreate}
                disabled={!formData.name || !formData.url || formData.events.length === 0 || createWebhook.isPending}
                className="flex-1 px-4 py-2 bg-primary text-white rounded-lg hover:bg-primary-hover disabled:opacity-50"
              >
                {createWebhook.isPending ? tr('creating') : tr('create')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Deliveries modal */}
      {showDeliveries && (
        <WebhookDeliveriesModal
          webhookId={showDeliveries}
          onClose={() => setShowDeliveries(null)}
        />
      )}

      {/* Webhooks list */}
      <div className="space-y-4">
        {webhooks.length === 0 ? (
          
          <div className="bg-surface rounded-lg border p-8 text-center text-muted">
            <Webhook className="h-12 w-12 mx-auto mb-4 opacity-50" />
            <p>{tr('noWebhooksConfiguredYet')}</p>
          </div>
        ) : (
          webhooks.map((webhook: WebhookType) => (
            
            <div key={webhook.id} className="bg-surface rounded-lg border p-4">
              <div className="flex items-start justify-between">
                <div className="flex-1">
                  <div className="flex items-center gap-3">
                    <h4 className="font-medium text-foreground">{webhook.name}</h4>
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${
                        webhook.is_active
                          ? 'bg-success-subtle text-success'
                          : 'bg-background text-secondary'
                      }`}
                    >
                      {webhook.is_active ? tr('active') : tr('inactive')}
                    </span>
                  </div>
                  <p className="text-sm text-muted mt-1 break-all">{webhook.url}</p>
                  <div className="flex flex-wrap gap-1 mt-2">
                    {webhook.events.map((event) => (
                      
                      <span
                        key={event}
                        className="inline-flex items-center px-2 py-0.5 rounded-full text-xs bg-primary-subtle text-primary"
                      >
                        {event}
                      </span>
                    ))}
                  </div>
                  <div className="flex items-center gap-4 mt-3 text-sm text-muted">
                    <span className="flex items-center gap-1">
                      <CheckCircle className="h-4 w-4 text-success" />
                      {tr('successcountDelivered', { successCount: webhook.success_count })}
                    </span>
                    <span className="flex items-center gap-1">
                      <AlertCircle className="h-4 w-4 text-error" />
                      {tr('failurecountFailed', { failureCount: webhook.failure_count })}
                    </span>
                    {webhook.last_triggered_at && (
                      
                      <span className="flex items-center gap-1">
                        <Clock className="h-4 w-4" />
                        {tr('lastDate', { date: new Date(webhook.last_triggered_at).toLocaleString(locale) })}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => handleTest(webhook.id)}
                    className="p-2 text-muted hover:text-primary"
                    title={tr('sendTest')}
                  >
                    <Send className="h-4 w-4" />
                  </button>
                  <button
                    onClick={() => setShowDeliveries(webhook.id)}
                    className="p-2 text-muted hover:text-secondary"
                    title={tr('viewDeliveries')}
                  >
                    <ExternalLink className="h-4 w-4" />
                  </button>
                  <button
                    onClick={() => handleToggleActive(webhook)}
                    className="p-2 text-muted hover:text-secondary"
                    title={webhook.is_active ? tr('deactivate') : tr('activate')}
                  >
                    {webhook.is_active ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                  <button
                    onClick={() => handleDelete(webhook.id)}
                    className="p-2 text-error hover:text-error"
                    title={tr('delete')}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function WebhookDeliveriesModal({ webhookId, onClose }: { webhookId: string; onClose: () => void }) {
  const locale = useLocale();
  const tr = useTranslations('admin.integrations');
  const { data: deliveriesData, isLoading } = useWebhookDeliveries(webhookId);
  const deliveries = deliveriesData?.data || [];

  return (
    
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
      <div className="bg-surface rounded-lg p-6 max-w-2xl w-full mx-4 max-h-[80vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-medium text-foreground">{tr('webhookDeliveries')}</h3>
          <button onClick={onClose} className="text-muted hover:text-secondary">
            &times;
          </button>
        </div>
        {isLoading ? (
          
          <div className="animate-pulse">{tr('loadingDeliveries')}</div>
        ) : deliveries.length === 0 ? (
          
          <p className="text-muted text-center py-8">{tr('noDeliveriesYet')}</p>
        ) : (
          
          <div className="space-y-3">
            {deliveries.map((delivery: WebhookDelivery) => (
              
              <div key={delivery.id} className="border rounded-lg p-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    {delivery.status === 'success' ? (
                      <CheckCircle className="h-4 w-4 text-success" />
                    ) : delivery.status === 'failed' ? (
                      <AlertCircle className="h-4 w-4 text-error" />
                    ) : (
                      <Clock className="h-4 w-4 text-yellow-500" />
                    )}
                    <span className="font-medium">{delivery.event}</span>
                    <span
                      className={`px-2 py-0.5 rounded text-xs ${
                        delivery.status === 'success'
                          ? 'bg-success-subtle text-success'
                          : delivery.status === 'failed'
                          ? 'bg-error-subtle text-error'
                          : 'bg-warning-subtle text-warning'
                      }`}
                    >
                      {delivery.status}
                    </span>
                  </div>
                  <span className="text-sm text-muted">
                    {new Date(delivery.created_at).toLocaleString(locale)}
                  </span>
                </div>
                {delivery.response_status && (
                  
                  <p className="text-sm text-muted mt-1">
                    {tr('responseResponsestatus', { responseStatus: delivery.response_status })}
                  </p>
                )}
                {delivery.error_message && (
                  
                  <p className="text-sm text-error mt-1">{delivery.error_message}</p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function IntegrationsTab() {
  const locale = useLocale();
  const tr = useTranslations('admin.integrations');
  const { data: integrationsData, isLoading } = useIntegrations({ includeInactive: true });
  const { data: typesData } = useIntegrationTypes();
  const createIntegration = useCreateIntegration();
  const updateIntegration = useUpdateIntegration();
  const deleteIntegration = useDeleteIntegration();
  const testIntegration = useTestIntegration();
  const [showModal, setShowModal] = useState(false);
  const [formData, setFormData] = useState({
    name: '',
    type: '',
    description: '',
    syncEnabled: false,
    syncInterval: 60,
    syncDirection: 'both' as 'inbound' | 'outbound' | 'both',
  });

  const integrations = integrationsData?.data || [];
  const integrationTypes = typesData?.data || [];

  const handleCreate = async () => {
    try {
      await createIntegration.mutateAsync({
        name: formData.name,
        type: formData.type,
        description: formData.description || undefined,
        syncEnabled: formData.syncEnabled,
        syncInterval: formData.syncInterval,
        syncDirection: formData.syncDirection,
      });
      setShowModal(false);
      setFormData({ name: '', type: '', description: '', syncEnabled: false, syncInterval: 60, syncDirection: 'both' });
    } catch {
      // Error handling
    }
  };

  const handleToggleActive = async (integration: Integration) => {
    await updateIntegration.mutateAsync({
      id: integration.id,
      data: { isActive: !integration.is_active },
    });
  };

  const handleTest = async (id: string) => {
    try {
      const result = await testIntegration.mutateAsync(id);
      alert(result.data?.success ? tr('connectionSuccessful') : tr('connectionFailed'));
    } catch {
      alert(tr('failedToTestConnection'));
    }
  };

  const handleDelete = async (id: string) => {
    if (confirm(tr('areYouSureYouWantTo3'))) {
      await deleteIntegration.mutateAsync(id);
    }
  };

  if (isLoading) {
    return  <div className="animate-pulse">{tr('loadingIntegrations')}</div>;
  }

  return (
    
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h3 className="text-lg font-medium text-foreground">{tr('thirdPartyIntegrations')}</h3>
          <p className="text-sm text-muted">
            {tr('connectWithExternalToolsLikeSlack')}
          </p>
        </div>
        <button
          onClick={() => setShowModal(true)}
          className="inline-flex items-center px-4 py-2 bg-primary text-white rounded-lg hover:bg-primary-hover"
        >
          <Plus className="h-4 w-4 me-2" />
          {tr('addIntegration')}
        </button>
      </div>

      {/* Create modal */}
      {showModal && (
        
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-surface rounded-lg p-6 max-w-md w-full mx-4">
            <h3 className="text-lg font-medium text-foreground mb-4">{tr('addIntegration')}</h3>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-secondary">{tr('integrationType')}</label>
                <select
                  value={formData.type}
                  onChange={(e) => setFormData({ ...formData, type: e.target.value })}
                  className="mt-1 block w-full border border-border-strong rounded-lg px-3 py-2"
                >
                  <option value="">{tr('selectAType')}</option>
                  {integrationTypes.map((type: { id: string; name: string }) => (
                    
                    <option key={type.id} value={type.id}>
                      {type.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-secondary">{tr('name')}</label>
                <input
                  type="text"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  className="mt-1 block w-full border border-border-strong rounded-lg px-3 py-2"
                  placeholder={tr('eGProductionSlack')}
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-secondary">{tr('description')}</label>
                <textarea
                  value={formData.description}
                  onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                  className="mt-1 block w-full border border-border-strong rounded-lg px-3 py-2"
                  rows={2}
                />
              </div>
              <div className="flex items-center gap-3">
                <input
                  type="checkbox"
                  id="syncEnabled"
                  checked={formData.syncEnabled}
                  onChange={(e) => setFormData({ ...formData, syncEnabled: e.target.checked })}
                  className="rounded border-border-strong"
                />
                <label htmlFor="syncEnabled" className="text-sm font-medium text-secondary">
                  {tr('enableAutomaticSync')}
                </label>
              </div>
              {formData.syncEnabled && (
                
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-secondary">{tr('syncIntervalMin')}</label>
                    <input
                      type="number"
                      value={formData.syncInterval}
                      onChange={(e) => setFormData({ ...formData, syncInterval: parseInt(e.target.value) || 60 })}
                      className="mt-1 block w-full border border-border-strong rounded-lg px-3 py-2"
                      min={1}
                      max={1440}
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-secondary">{tr('direction')}</label>
                    <select
                      value={formData.syncDirection}
                      onChange={(e) =>
                        setFormData({ ...formData, syncDirection: e.target.value as 'inbound' | 'outbound' | 'both' })
                      }
                      className="mt-1 block w-full border border-border-strong rounded-lg px-3 py-2"
                    >
                      <option value="both">{tr('both')}</option>
                      <option value="inbound">{tr('inboundOnly')}</option>
                      <option value="outbound">{tr('outboundOnly')}</option>
                    </select>
                  </div>
                </div>
              )}
            </div>
            <div className="mt-6 flex gap-3">
              <button
                onClick={() => setShowModal(false)}
                className="flex-1 px-4 py-2 border border-border-strong text-secondary rounded-lg hover:bg-surface-hover"
              >
                {tr('cancel')}
              </button>
              <button
                onClick={handleCreate}
                disabled={!formData.name || !formData.type || createIntegration.isPending}
                className="flex-1 px-4 py-2 bg-primary text-white rounded-lg hover:bg-primary-hover disabled:opacity-50"
              >
                {createIntegration.isPending ? tr('creating') : tr('create')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Integration types grid */}
      {integrations.length === 0 ? (
        
        <div className="bg-surface rounded-lg border p-8 text-center text-muted">
          <Plug className="h-12 w-12 mx-auto mb-4 opacity-50" />
          <p className="mb-4">{tr('noIntegrationsConfiguredYet')}</p>
          <p className="text-sm">{tr('connectWithExternalToolsToEnhance')}</p>
        </div>
      ) : (
        
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {integrations.map((integration: Integration) => {
            const typeInfo = integrationTypes.find((t: { id: string }) => t.id === integration.type);
            return (
              
              <div key={integration.id} className="bg-surface rounded-lg border p-4">
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 bg-background rounded-lg flex items-center justify-center">
                      <Plug className="h-5 w-5 text-secondary" />
                    </div>
                    <div>
                      <h4 className="font-medium text-foreground">{integration.name}</h4>
                      <p className="text-sm text-muted">{typeInfo?.name || integration.type}</p>
                    </div>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded text-xs font-medium ${
                      integration.connection_status === 'connected'
                        ? 'bg-success-subtle text-success'
                        : integration.connection_status === 'failed'
                        ? 'bg-error-subtle text-error'
                        : 'bg-warning-subtle text-warning'
                    }`}
                  >
                    {integration.connection_status}
                  </span>
                </div>
                {integration.description && (
                  
                  <p className="text-sm text-muted mt-2">{integration.description}</p>
                )}
                <div className="flex items-center gap-4 mt-4 text-sm text-muted">
                  {integration.sync_enabled && (
                    
                    <span className="flex items-center gap-1">
                      <RefreshCw className="h-3 w-3" />
                      {tr('everySyncintervalMin', { syncInterval: integration.sync_interval })}
                    </span>
                  )}
                  {integration.last_sync_at && (
                    
                    <span>{tr('lastSyncDate', { date: new Date(integration.last_sync_at).toLocaleString(locale) })}</span>
                  )}
                </div>
                <div className="flex items-center gap-2 mt-4 pt-4 border-t">
                  <button
                    onClick={() => handleTest(integration.id)}
                    className="flex-1 px-3 py-1.5 text-sm border border-border-strong rounded-lg hover:bg-surface-hover"
                  >
                    {tr('testConnection')}
                  </button>
                  <button
                    onClick={() => handleToggleActive(integration)}
                    className="p-1.5 text-muted hover:text-secondary"
                    title={integration.is_active ? tr('deactivate') : tr('activate')}
                  >
                    {integration.is_active ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                  <button
                    onClick={() => handleDelete(integration.id)}
                    className="p-1.5 text-error hover:text-error"
                    title={tr('delete')}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function IntegrationsPage() {
  const tr = useTranslations('admin.integrations');
  const [activeTab, setActiveTab] = useState<'api-keys' | 'webhooks' | 'integrations'>('api-keys');

  const tabs = [
    { id: 'api-keys' as const, name: tr('apiKeys'), icon: Key },
    { id: 'webhooks' as const, name: tr('webhooks'), icon: Webhook },
    { id: 'integrations' as const, name: tr('integrations'), icon: Plug },
  ];

  return (
    
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">{tr('integrations')}</h1>
        <p className="text-secondary">
          {tr('manageApiAccessWebhooksAndThird')}
        </p>
      </div>

      {/* Tabs */}
      <div className="border-b border-border">
        <nav className="-mb-px flex space-x-8">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            return (
              
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`flex items-center gap-2 py-4 px-1 border-b-2 font-medium text-sm ${
                  activeTab === tab.id
                    ? 'border-primary text-primary'
                    : 'border-transparent text-muted hover:text-secondary hover:border-border-strong'
                }`}
              >
                <Icon className="h-4 w-4" />
                {tab.name}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Tab content */}
      <div>
        {activeTab === 'api-keys' && <ApiKeysTab />}
        {activeTab === 'webhooks' && <WebhooksTab />}
        {activeTab === 'integrations' && <IntegrationsTab />}
      </div>
    </div>
  );
}
