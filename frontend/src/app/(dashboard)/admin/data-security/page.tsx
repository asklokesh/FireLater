'use client';

import { useLocale, useTranslations } from 'next-intl';

import { useAdminLoad } from '../use-admin-load';

import { useState, useCallback } from 'react';
import { Lock, Plus, Trash2, Loader2, AlertCircle, CheckCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';

interface DataSecuritySettings {
  id: string;
  data_residency_region: string;
  encryption_key_id: string | null;
  pii_masking_enabled: boolean;
  pci_tokenization_enabled: boolean;
  created_at: string;
  updated_at: string;
}

interface FieldClassification {
  id: string;
  table_name: string;
  field_name: string;
  classification: 'PII' | 'PCI' | 'NPI' | 'SENSITIVE';
  masking_strategy: 'full' | 'partial' | 'tokenize' | 'hash';
  unmask_permission: string;
  created_at: string;
}

const classificationColors: Record<string, { bg: string; text: string }> = {
  PII: { bg: 'bg-error-subtle', text: 'text-error' },
  PCI: { bg: 'bg-warning-subtle', text: 'text-warning' },
  NPI: { bg: 'bg-warning-subtle', text: 'text-warning' },
  SENSITIVE: { bg: 'bg-info-subtle', text: 'text-info' },
};

export default function DataSecurityPage() {
  const locale = useLocale();
  const t = useTranslations('admin.dataSecurity');
  // State for settings
  const [formData, setFormData] = useState({
    data_residency_region: '',
    encryption_key_id: '',
    pii_masking_enabled: false,
    pci_tokenization_enabled: false,
  });

  // State for classifications
  const [classifications, setClassifications] = useState<FieldClassification[]>([]);
  const [showAddModal, setShowAddModal] = useState(false);
  const [newClassification, setNewClassification] = useState({
    table_name: '',
    field_name: '',
    classification: 'PII' as FieldClassification['classification'],
    masking_strategy: 'full' as FieldClassification['masking_strategy'],
    unmask_permission: 'admin:write',
  });

  // State for loading/errors
  const [isSaving, setIsSaving] = useState(false);
  const [isAddingClassification, setIsAddingClassification] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Load settings and classifications
  const fetchSecurity = useCallback(() => Promise.all([
    api.get<DataSecuritySettings>('/v1/data-security/settings'),
    api.get('/v1/data-security/classifications'),
  ]), []);
  const { loading: isLoading, reload: loadData } = useAdminLoad(
    fetchSecurity,
    ([settingsRes, classificationsRes]) => {
      setFormData({
        data_residency_region: settingsRes.data.data_residency_region || '',
        encryption_key_id: settingsRes.data.encryption_key_id || '',
        pii_masking_enabled: settingsRes.data.pii_masking_enabled || false,
        pci_tokenization_enabled: settingsRes.data.pci_tokenization_enabled || false,
      });
      setClassifications(classificationsRes.data.classifications || []);
      setError(null);
    },
    err => setError(err instanceof Error ? err.message : t('failedToLoadDataSecuritySettings')),
  );

  const handleSaveSettings = async () => {
    try {
      setIsSaving(true);
      setError(null);

      await api.put('/v1/data-security/settings', formData);
      setSuccessMessage(t('settingsSavedSuccessfully'));
      setTimeout(() => setSuccessMessage(null), 3000);
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToSaveSettings');
      setError(message);
    } finally {
      setIsSaving(false);
    }
  };

  const handleAddClassification = async () => {
    try {
      setIsAddingClassification(true);
      setError(null);

      await api.post('/v1/data-security/classifications', newClassification);

      setSuccessMessage(t('classificationAddedSuccessfully'));
      setTimeout(() => setSuccessMessage(null), 3000);

      // Reset form
      setNewClassification({
        table_name: '',
        field_name: '',
        classification: 'PII',
        masking_strategy: 'full',
        unmask_permission: 'admin:write',
      });
      setShowAddModal(false);

      // Reload classifications
      loadData();
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToAddClassification');
      setError(message);
    } finally {
      setIsAddingClassification(false);
    }
  };

  const handleDeleteClassification = async (id: string) => {
    if (!confirm(t('areYouSureYouWantTo'))) return;

    try {
      setError(null);
      await api.delete(`/v1/data-security/classifications/${id}`);

      setSuccessMessage(t('classificationDeletedSuccessfully'));
      setTimeout(() => setSuccessMessage(null), 3000);

      loadData();
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToDeleteClassification');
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
        
        <div className="flex items-start gap-3 p-4 text-sm text-error bg-error-subtle rounded-xl">
          <AlertCircle className="h-5 w-5 flex-shrink-0 mt-0.5" />
          <div className="flex-1">{error}</div>
          <button
            onClick={() => setError(null)}
            className="text-error hover:text-error font-medium"
          >
            {t('dismiss')}
          </button>
        </div>
      )}

      {successMessage && (
        
        <div className="flex items-start gap-3 p-4 text-sm text-success bg-success-subtle rounded-xl">
          <CheckCircle className="h-5 w-5 flex-shrink-0 mt-0.5" />
          <div className="flex-1">{successMessage}</div>
        </div>
      )}

      <div>
        <div className="flex items-center gap-3">
          <Lock className="h-8 w-8 text-primary" />
          <div>
            <h1 className="text-2xl font-bold text-foreground">{t('dataSecurity')}</h1>
            <p className="mt-1 text-sm text-muted">
              {t('managePiiMaskingPciTokenizationAnd')}
            </p>
          </div>
        </div>
      </div>

      <div className="bg-surface rounded-xl shadow-sm p-6 space-y-4">
        <h2 className="text-lg font-semibold text-foreground">{t('securitySettings')}</h2>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-secondary mb-1">
              {t('dataResidencyRegion')}
            </label>
            <input
              type="text"
              placeholder={t('eGUsEast1')}
              value={formData.data_residency_region}
              onChange={(e) =>
                setFormData((prev) => ({
                  ...prev,
                  data_residency_region: e.target.value,
                }))
              }
              className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-secondary mb-1">
              {t('encryptionKeyId')}{' '}<span className="text-muted">{t('optional')}</span>
            </label>
            <input
              type="text"
              placeholder={t('eGKey12345')}
              value={formData.encryption_key_id}
              onChange={(e) =>
                setFormData((prev) => ({
                  ...prev,
                  encryption_key_id: e.target.value,
                }))
              }
              className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
          <div className="flex items-center justify-between p-3 border border-border rounded-xl">
            <label className="text-sm font-medium text-secondary">{t('piiMaskingEnabled')}</label>
            <button
              onClick={() =>
                setFormData((prev) => ({
                  ...prev,
                  pii_masking_enabled: !prev.pii_masking_enabled,
                }))
              }
              className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                formData.pii_masking_enabled ? 'bg-primary' : 'bg-muted'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-surface transition-transform ${
                  formData.pii_masking_enabled ? 'translate-x-6 rtl:-translate-x-6' : 'translate-x-1 rtl:-translate-x-1'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between p-3 border border-border rounded-xl">
            <label className="text-sm font-medium text-secondary">{t('pciTokenizationEnabled')}</label>
            <button
              onClick={() =>
                setFormData((prev) => ({
                  ...prev,
                  pci_tokenization_enabled: !prev.pci_tokenization_enabled,
                }))
              }
              className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                formData.pci_tokenization_enabled ? 'bg-primary' : 'bg-muted'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-surface transition-transform ${
                  formData.pci_tokenization_enabled ? 'translate-x-6 rtl:-translate-x-6' : 'translate-x-1 rtl:-translate-x-1'
                }`}
              />
            </button>
          </div>
        </div>

        <div className="flex justify-end pt-2">
          <Button onClick={handleSaveSettings} disabled={isSaving}>
            {isSaving && <Loader2 className="h-4 w-4 me-2 animate-spin" />}
            {isSaving ? t('saving') : t('saveSettings')}
          </Button>
        </div>
      </div>

      <div className="bg-surface rounded-xl shadow-sm">
        <div className="flex items-center justify-between p-6 border-b border-border">
          <h2 className="text-lg font-semibold text-foreground">{t('fieldClassifications')}</h2>
          <Button onClick={() => setShowAddModal(true)} size="sm">
            <Plus className="h-4 w-4 me-2" />
            {t('addClassification')}
          </Button>
        </div>

        <div className="overflow-x-auto">
          {classifications.length > 0 ? (
            
            <table className="min-w-full divide-y divide-border">
              <thead className="bg-background">
                <tr>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('tableName')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('fieldName')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('classification')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('maskingStrategy')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('unmaskPermission')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                    {t('createdAt')}
                  </th>
                  <th className="px-6 py-3 text-end text-xs font-medium text-muted uppercase tracking-wider">
                    {t('actions')}
                  </th>
                </tr>
              </thead>
              <tbody className="bg-surface divide-y divide-border">
                {classifications.map((classification) => {
                  const colors =
                    classificationColors[classification.classification] ||
                    classificationColors.SENSITIVE;
                  return (
                    
                    <tr key={classification.id} className="hover:bg-background">
                      <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-foreground">
                        {classification.table_name}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-sm text-muted">
                        {classification.field_name}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${colors.bg} ${colors.text}`}
                        >
                          {classification.classification}
                        </span>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-sm text-muted">
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-xl text-xs font-medium bg-background text-foreground">
                          {classification.masking_strategy}
                        </span>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-sm text-muted">
                        {classification.unmask_permission}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-sm text-muted">
                        {formatDate(classification.created_at)}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-end">
                        <button
                          onClick={() => handleDeleteClassification(classification.id)}
                          className="text-error hover:text-error"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            
            <div className="text-center py-12">
              <Lock className="h-12 w-12 text-muted mx-auto mb-4" />
              <h3 className="text-lg font-medium text-foreground mb-2">{t('noClassificationsYet')}</h3>
              <p className="text-muted mb-4">
                {t('addFieldClassificationsToControlData')}
              </p>
              <Button onClick={() => setShowAddModal(true)} variant="outline" size="sm">
                {t('addFirstClassification')}
              </Button>
            </div>
          )}
        </div>
      </div>

      {showAddModal && (
        
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50">
          <div className="bg-surface rounded-xl shadow-sm-lg max-w-md w-full mx-4 p-6 space-y-4">
            <h3 className="text-lg font-semibold text-foreground">{t('addFieldClassification')}</h3>

            <div className="space-y-3">
              <div>
                <label className="block text-sm font-medium text-secondary mb-1">
                  {t('tableName')}
                </label>
                <input
                  type="text"
                  placeholder={t('eGUsers')}
                  value={newClassification.table_name}
                  onChange={(e) =>
                    setNewClassification((prev) => ({
                      ...prev,
                      table_name: e.target.value,
                    }))
                  }
                  className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-secondary mb-1">
                  {t('fieldName')}
                </label>
                <input
                  type="text"
                  placeholder={t('eGEmail')}
                  value={newClassification.field_name}
                  onChange={(e) =>
                    setNewClassification((prev) => ({
                      ...prev,
                      field_name: e.target.value,
                    }))
                  }
                  className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-secondary mb-1">
                  {t('classification')}
                </label>
                <select
                  value={newClassification.classification}
                  onChange={(e) =>
                    setNewClassification((prev) => ({
                      ...prev,
                      classification: e.target.value as FieldClassification['classification'],
                    }))
                  }
                  className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                >
                  <option value="PII">{t('pii')}</option>
                  <option value="PCI">{t('pci')}</option>
                  <option value="NPI">{t('npi')}</option>
                  <option value="SENSITIVE">{t('sensitive')}</option>
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium text-secondary mb-1">
                  {t('maskingStrategy')}
                </label>
                <select
                  value={newClassification.masking_strategy}
                  onChange={(e) =>
                    setNewClassification((prev) => ({
                      ...prev,
                      masking_strategy: e.target.value as FieldClassification['masking_strategy'],
                    }))
                  }
                  className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                >
                  <option value="full">{t('fullMasking')}</option>
                  <option value="partial">{t('partialMasking')}</option>
                  <option value="tokenize">{t('tokenization')}</option>
                  <option value="hash">{t('hashing')}</option>
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium text-secondary mb-1">
                  {t('unmaskPermission')}
                </label>
                <input
                  type="text"
                  placeholder={t('eGAdminWrite')}
                  value={newClassification.unmask_permission}
                  onChange={(e) =>
                    setNewClassification((prev) => ({
                      ...prev,
                      unmask_permission: e.target.value,
                    }))
                  }
                  className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-4">
              <Button
                variant="outline"
                onClick={() => setShowAddModal(false)}
                disabled={isAddingClassification}
              >
                {t('cancel')}
              </Button>
              <Button onClick={handleAddClassification} disabled={isAddingClassification}>
                {isAddingClassification && <Loader2 className="h-4 w-4 me-2 animate-spin" />}
                {isAddingClassification ? t('adding') : t('addClassification')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
