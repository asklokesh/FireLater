'use client';

import { useTranslations } from 'next-intl';

import { useAdminLoad } from '../use-admin-load';

import { useState, useCallback } from 'react';
import {
  GitBranch,
  Plus,
  Loader2,
  AlertCircle,
  Trash2,
  ToggleLeft,
  ToggleRight,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';

interface SodPolicy {
  id: string;
  conflicting_role_a: string;
  conflicting_role_b: string;
  description: string | null;
  is_active: boolean;
  name: string;
  entity_type: string;
  created_at: string;
  updated_at: string;
}

export default function SodPoliciesPage() {
  const t = useTranslations('admin.sodPolicies');
  const [policies, setPolicies] = useState<SodPolicy[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);

  // Form state
  const [formData, setFormData] = useState({
    conflicting_role_a: '',
    conflicting_role_b: '',
    description: '',
    name: '',
    entity_type: 'change',
    is_active: true,
  });

  const fetchPolicies = useCallback(() => api.get('/v1/sod/policies'), []);
  const { loading: isLoading, reload: loadPolicies } = useAdminLoad(
    fetchPolicies,
    response => {
      setPolicies(response.data?.policies || response.data || []);
      setError(null);
    },
    err => setError(err instanceof Error ? err.message : t('failedToLoadSodPolicies')),
  );

  const handleCreatePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    setIsSubmitting(true);

    try {
      await api.post('/v1/sod/policies', {
        conflicting_role_a: formData.conflicting_role_a,
        conflicting_role_b: formData.conflicting_role_b,
        description: formData.description || undefined,
        is_active: formData.is_active,
        name: formData.name,
        entity_type: formData.entity_type,
      });

      setShowCreateModal(false);
      setFormData({
        conflicting_role_a: '',
        conflicting_role_b: '',
        description: '',
        name: '',
        entity_type: 'change',
        is_active: true,
      });
      loadPolicies();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('failedToCreatePolicy');
      setSubmitError(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleToggleActive = async (id: string, currentActive: boolean) => {
    try {
      await api.put(`/v1/sod/policies/${id}`, {
        is_active: !currentActive,
      });
      loadPolicies();
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToUpdatePolicy');
      setError(message);
    }
  };

  const handleDeletePolicy = async (id: string) => {
    try {
      await api.delete(`/v1/sod/policies/${id}`);
      setDeleteConfirm(null);
      loadPolicies();
    } catch (err) {
      const message = err instanceof Error ? err.message : t('failedToDeletePolicy');
      setError(message);
    }
  };

  return (
    
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <GitBranch className="h-8 w-8 text-secondary" />
          <div>
            <h1 className="text-2xl font-bold text-foreground">{t('segregationOfDutiesPolicies')}</h1>
            <p className="mt-1 text-sm text-muted">
              {t('preventConflictingRoleCombinationsToMeet')}
            </p>
          </div>
        </div>
        <Button onClick={() => setShowCreateModal(true)}>
          <Plus className="h-4 w-4 me-2" />
          {t('addPolicy')}
        </Button>
      </div>

      {/* Error Alert */}
      {error && (
        
        <div className="flex items-center gap-2 p-4 text-sm text-error bg-error-subtle rounded-xl">
          <AlertCircle className="h-4 w-4 flex-shrink-0" />
          {error}
          <button
            onClick={() => setError(null)}
            className="ms-auto text-error hover:text-error"
          >
            {t('dismiss')}
          </button>
        </div>
      )}

      {/* Loading State */}
      {isLoading ? (
        
        <div className="flex items-center justify-center h-64">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      ) : (
        
        <div className="bg-surface rounded-xl shadow-sm overflow-hidden">
          <table className="min-w-full divide-y divide-border">
            <thead className="bg-background">
              <tr>
                <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                  {t('roleA')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                  {t('roleB')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                  {t('description')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                  {t('recordType')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                  {t('status')}
                </th>
                <th className="px-6 py-3 text-end text-xs font-medium text-muted uppercase tracking-wider">
                  {t('actions')}
                </th>
              </tr>
            </thead>
            <tbody className="bg-surface divide-y divide-border">
              {policies.map((policy) => (
                
                <tr key={policy.id} className="hover:bg-surface-hover">
                  <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-foreground">
                    {policy.conflicting_role_a}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-foreground">
                    {policy.conflicting_role_b}
                  </td>
                  <td className="px-6 py-4 text-sm text-secondary max-w-xs truncate">
                    <strong className="block">{policy.name}</strong>
                    {policy.description}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    {policy.entity_type}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    {policy.is_active ? (
                      
                      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-success-subtle text-success">
                        {t('active')}
                      </span>
                    ) : (
                      
                      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-background text-foreground">
                        {t('inactive')}
                      </span>
                    )}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-end text-sm font-medium flex items-center justify-end gap-2">
                    <button
                      onClick={() => handleToggleActive(policy.id, policy.is_active)}
                      className="text-muted hover:text-secondary"
                      title={policy.is_active ? t('disablePolicy') : t('enablePolicy')}
                    >
                      {policy.is_active ? (
                        <ToggleRight className="h-5 w-5 text-success" />
                      ) : (
                        <ToggleLeft className="h-5 w-5" />
                      )}
                    </button>
                    <button
                      onClick={() => setDeleteConfirm(policy.id)}
                      className="text-muted hover:text-error"
                      title={t('deletePolicy')}
                    >
                      <Trash2 className="h-5 w-5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {policies.length === 0 && (
            
            <div className="text-center py-12">
              <GitBranch className="h-12 w-12 text-muted mx-auto mb-4" />
              <h3 className="text-lg font-medium text-foreground mb-2">{t('noPoliciesFound')}</h3>
              <p className="text-muted mb-4">{t('createYourFirstSodPolicyTo')}</p>
              <Button onClick={() => setShowCreateModal(true)} size="sm">
                <Plus className="h-4 w-4 me-2" />
                {t('addPolicy')}
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Create Modal */}
      {showCreateModal && (
        
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-surface rounded-xl shadow-sm-xl max-w-md w-full max-h-[90vh] overflow-hidden flex flex-col">
            <div className="flex items-center justify-between px-6 py-4 border-b border-border">
              <h2 className="text-lg font-semibold text-foreground">{t('createSodPolicy')}</h2>
              <button
                onClick={() => {
                  setShowCreateModal(false);
                  setSubmitError(null);
                }}
                className="text-muted hover:text-secondary"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleCreatePolicy} className="flex flex-col flex-1 overflow-hidden">
              <div className="flex-1 overflow-auto p-6 space-y-4">
                {submitError && (
                  
                  <div className="p-3 text-sm text-error bg-error-subtle rounded-xl flex items-start gap-2">
                    <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" />
                    <div>{submitError}</div>
                  </div>
                )}

                <div>
                  <label className="block text-sm font-medium text-secondary mb-1">
                    {t('roleA')}
                  </label>
                  <Input
                    type="text"
                    value={formData.conflicting_role_a}
                    onChange={(e) =>
                      setFormData((prev) => ({ ...prev, conflicting_role_a: e.target.value }))
                    }
                    placeholder={t('eGApprover')}
                    required
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-secondary mb-1">
                    {t('roleB')}
                  </label>
                  <Input
                    type="text"
                    value={formData.conflicting_role_b}
                    onChange={(e) =>
                      setFormData((prev) => ({ ...prev, conflicting_role_b: e.target.value }))
                    }
                    placeholder={t('eGPreparer')}
                    required
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-secondary mb-1">
                    {t('description')}
                  </label>
                  <textarea
                    value={formData.description}
                    onChange={(e) =>
                      setFormData((prev) => ({ ...prev, description: e.target.value }))
                    }
                    placeholder={t('explainWhyTheseRolesConflictOptional')}
                    rows={2}
                    className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                  />
                </div>

                <Input label={t('policyName')} value={formData.name} maxLength={255} required
                  onChange={(event) => setFormData((previous) => ({ ...previous, name: event.target.value }))} />
                <Input label={t('recordType')} value={formData.entity_type} maxLength={100} required
                  onChange={(event) => setFormData((previous) => ({ ...previous, entity_type: event.target.value }))} />

                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="is_active"
                    checked={formData.is_active}
                    onChange={(e) =>
                      setFormData((prev) => ({ ...prev, is_active: e.target.checked }))
                    }
                    className="h-4 w-4 text-primary rounded border-border-strong"
                  />
                  <label
                    htmlFor="is_active"
                    className="text-sm font-medium text-secondary cursor-pointer"
                  >
                    {t('activatePolicyImmediately')}
                  </label>
                </div>
              </div>

              <div className="px-6 py-4 border-t border-border flex justify-end space-x-3">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setShowCreateModal(false);
                    setSubmitError(null);
                  }}
                >
                  {t('cancel')}
                </Button>
                <Button type="submit" isLoading={isSubmitting} disabled={isSubmitting}>
                  {t('createPolicy')}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation */}
      {deleteConfirm && (
        
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-surface rounded-xl shadow-sm-xl max-w-sm w-full">
            <div className="p-6">
              <div className="flex items-center justify-center w-12 h-12 rounded-full bg-error-subtle mx-auto mb-4">
                <AlertCircle className="h-6 w-6 text-error" />
              </div>
              <h3 className="text-lg font-medium text-foreground text-center mb-2">
                {t('deletePolicy2')}
              </h3>
              <p className="text-sm text-secondary text-center mb-6">
                {t('areYouSureYouWantTo')}
              </p>
              <div className="flex gap-3">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setDeleteConfirm(null)}
                  className="flex-1"
                >
                  {t('cancel')}
                </Button>
                <Button
                  type="button"
                  onClick={() => handleDeletePolicy(deleteConfirm)}
                  className="flex-1 bg-primary hover:bg-error"
                >
                  {t('delete')}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
