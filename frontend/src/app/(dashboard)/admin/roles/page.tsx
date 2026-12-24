'use client';

import { useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { useAdminLoad } from '../use-admin-load';

import { useMemo, useState, useCallback } from 'react';
import {
  Plus,
  Shield,
  Lock,
  Users,
  MoreHorizontal,
  Edit,
  Check,
  X,
  Loader2,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { rolesApi } from '@/lib/api';

interface RoleData {
  id: string;
  name: string;
  display_name: string;
  description: string | null;
  is_system: boolean;
  user_count: string;
  created_at: string;
}

interface PermissionData {
  id: string;
  resource: string;
  action: string;
  description: string | null;
}

interface RoleWithPermissions extends RoleData {
  permissions: PermissionData[];
}

const makeResourceLabels = (t: Translator): Record<string, string> => ({
  users: t('users'),
  groups: t('groups'),
  applications: t('applications'),
  issues: t('issues'),
  changes: t('changes'),
  catalog: t('serviceCatalog'),
  requests: t('serviceRequests'),
  oncall: t('onCall'),
  reports: t('reports'),
  audit: t('auditLogs'),
  settings: t('settings'),
  approvals: t('approvals'),
});

const makeActionLabels = (t: Translator): Record<string, string> => ({
  create: t('create'),
  read: t('view'),
  update: t('update'),
  delete: t('delete'),
  assign: t('assign'),
  resolve: t('resolve'),
  approve: t('approve'),
});

export default function RolesPage() {
  const t = useTranslations('admin.roles');
  const resourceLabels = useMemo(() => makeResourceLabels(t), [t]);
  const actionLabels = useMemo(() => makeActionLabels(t), [t]);
  const [roles, setRoles] = useState<RoleData[]>([]);
  const [_permissions, setPermissions] = useState<PermissionData[]>([]);
  const [groupedPermissions, setGroupedPermissions] = useState<Record<string, PermissionData[]>>({});
  const [selectedRole, setSelectedRole] = useState<RoleWithPermissions | null>(null);
  const [isLoadingRole, setIsLoadingRole] = useState(false);
  const [showDropdown, setShowDropdown] = useState<string | null>(null);

  // Modal states
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [expandedResources, setExpandedResources] = useState<Record<string, boolean>>({});

  // Form states
  const [formData, setFormData] = useState({
    name: '',
    displayName: '',
    description: '',
    permissionIds: [] as string[],
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const fetchRoles = useCallback(() => rolesApi.list(), []);
  const { loading: isLoading, reload: loadRoles } = useAdminLoad(
    fetchRoles,
    response => {
      setRoles(response.data || []);
    },
    err => console.error('Failed to load roles:', err),
  );

  const fetchPermissions = useCallback(() => rolesApi.getPermissions(), []);
  useAdminLoad(
    fetchPermissions,
    response => {
      setPermissions(response.data || []);
      setGroupedPermissions(response.grouped || {});
    },
    err => console.error('Failed to load permissions:', err),
  );

  const loadRoleDetails = async (roleId: string) => {
    try {
      setIsLoadingRole(true);
      const response = await rolesApi.get(roleId);
      setSelectedRole(response);
    } catch (err) {
      console.error('Failed to load role details:', err);
    } finally {
      setIsLoadingRole(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setIsSubmitting(true);

    try {
      await rolesApi.create({
        name: formData.name,
        displayName: formData.displayName,
        description: formData.description || undefined,
        permissionIds: formData.permissionIds,
      });
      setShowCreateModal(false);
      setFormData({ name: '', displayName: '', description: '', permissionIds: [] });
      loadRoles();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('failedToCreateRole');
      setFormError(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRole) return;
    setFormError(null);
    setIsSubmitting(true);

    try {
      await rolesApi.update(selectedRole.id, {
        displayName: formData.displayName,
        description: formData.description || undefined,
        permissionIds: selectedRole.is_system ? undefined : formData.permissionIds,
      });
      setShowEditModal(false);
      loadRoles();
      loadRoleDetails(selectedRole.id);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('failedToUpdateRole');
      setFormError(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const openEditModal = (role: RoleWithPermissions) => {
    setFormData({
      name: role.name,
      displayName: role.display_name,
      description: role.description || '',
      permissionIds: role.permissions.map((p) => p.id),
    });
    setShowEditModal(true);
    setShowDropdown(null);
  };

  const togglePermission = (permissionId: string) => {
    setFormData((prev) => ({
      ...prev,
      permissionIds: prev.permissionIds.includes(permissionId)
        ? prev.permissionIds.filter((id) => id !== permissionId)
        : [...prev.permissionIds, permissionId],
    }));
  };

  const toggleResource = (resource: string) => {
    const resourcePerms = groupedPermissions[resource] || [];
    const allSelected = resourcePerms.every((p) => formData.permissionIds.includes(p.id));

    if (allSelected) {
      setFormData((prev) => ({
        ...prev,
        permissionIds: prev.permissionIds.filter((id) => !resourcePerms.some((p) => p.id === id)),
      }));
    } else {
      setFormData((prev) => ({
        ...prev,
        permissionIds: [...new Set([...prev.permissionIds, ...resourcePerms.map((p) => p.id)])],
      }));
    }
  };

  const systemRoleCount = roles.filter((r) => r.is_system).length;
  const customRoleCount = roles.filter((r) => !r.is_system).length;

  if (isLoading) {
    return (
      
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">{t('rolesPermissions')}</h1>
          <p className="mt-1 text-sm text-muted">
            {t('manageUserRolesAndTheirAssociated')}
          </p>
        </div>
        <Button onClick={() => setShowCreateModal(true)}>
          <Plus className="h-4 w-4 me-2" />
          {t('addRole')}
        </Button>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-surface rounded-lg shadow p-4">
          <div className="flex items-center">
            <div className="h-10 w-10 rounded-lg bg-primary-subtle flex items-center justify-center">
              <Shield className="h-5 w-5 text-primary" />
            </div>
            <div className="ms-4">
              <p className="text-sm text-muted">{t('totalRoles')}</p>
              <p className="text-2xl font-semibold text-foreground">{roles.length}</p>
            </div>
          </div>
        </div>
        <div className="bg-surface rounded-lg shadow p-4">
          <div className="flex items-center">
            <div className="h-10 w-10 rounded-lg bg-info-subtle flex items-center justify-center">
              <Lock className="h-5 w-5 text-info" />
            </div>
            <div className="ms-4">
              <p className="text-sm text-muted">{t('systemRoles')}</p>
              <p className="text-2xl font-semibold text-foreground">{systemRoleCount}</p>
            </div>
          </div>
        </div>
        <div className="bg-surface rounded-lg shadow p-4">
          <div className="flex items-center">
            <div className="h-10 w-10 rounded-lg bg-success-subtle flex items-center justify-center">
              <Shield className="h-5 w-5 text-success" />
            </div>
            <div className="ms-4">
              <p className="text-sm text-muted">{t('customRoles')}</p>
              <p className="text-2xl font-semibold text-foreground">{customRoleCount}</p>
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Roles List */}
        <div className="lg:col-span-1">
          <div className="bg-surface rounded-lg shadow">
            <div className="px-4 py-3 border-b border-border">
              <h2 className="text-lg font-medium text-foreground">{t('roles')}</h2>
            </div>
            <div className="divide-y divide-border">
              {roles.map((role) => (
                
                <div
                  key={role.id}
                  className={`p-4 cursor-pointer hover:bg-surface-hover ${
                    selectedRole?.id === role.id ? 'bg-primary-subtle' : ''
                  }`}
                  onClick={() => loadRoleDetails(role.id)}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center">
                      <div className={`h-8 w-8 rounded-lg flex items-center justify-center ${
                        role.is_system ? 'bg-info-subtle' : 'bg-primary-subtle'
                      }`}>
                        {role.is_system ? (
                          <Lock className="h-4 w-4 text-info" />
                        ) : (
                          <Shield className="h-4 w-4 text-primary" />
                        )}
                      </div>
                      <div className="ms-3">
                        <p className="text-sm font-medium text-foreground">{role.display_name}</p>
                        <p className="text-xs text-muted">{role.name}</p>
                      </div>
                    </div>
                    <div className="flex items-center space-x-2">
                      <span className="text-xs text-muted">
                        <Users className="h-3 w-3 inline me-1" />
                        {role.user_count}
                      </span>
                      {role.is_system && (
                        
                        <span className="px-2 py-0.5 text-xs font-medium bg-info-subtle text-info rounded-full">
                          {t('system')}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Role Details */}
        <div className="lg:col-span-2">
          <div className="bg-surface rounded-lg shadow">
            {isLoadingRole ? (
              
              <div className="flex items-center justify-center h-64">
                <Loader2 className="h-6 w-6 animate-spin text-primary" />
              </div>
            ) : selectedRole ? (
              
              <>
                <div className="px-6 py-4 border-b border-border flex items-center justify-between">
                  <div>
                    <h2 className="text-lg font-semibold text-foreground">{selectedRole.display_name}</h2>
                    <p className="text-sm text-muted">{selectedRole.description || t('noDescription')}</p>
                  </div>
                  <div className="relative">
                    <button
                      onClick={() => setShowDropdown(showDropdown === selectedRole.id ? null : selectedRole.id)}
                      className="text-muted hover:text-secondary"
                    >
                      <MoreHorizontal className="h-5 w-5" />
                    </button>
                    {showDropdown === selectedRole.id && (
                      
                      <div className="absolute end-0 mt-2 w-48 bg-surface rounded-md shadow-lg border border-border z-10">
                        <div className="py-1">
                          <button
                            onClick={() => openEditModal(selectedRole)}
                            className="w-full text-start px-4 py-2 text-sm text-secondary hover:bg-surface-hover flex items-center"
                          >
                            <Edit className="h-4 w-4 me-2" />
                            {t('editRole')}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                <div className="p-6">
                  <h3 className="text-sm font-medium text-foreground mb-4">{t('permissionsCount', { count: selectedRole.permissions.length })}</h3>

                  <div className="space-y-2">
                    {Object.keys(groupedPermissions).map((resource) => {
                      const resourcePerms = groupedPermissions[resource];
                      const rolePerms = selectedRole.permissions.filter((p) => p.resource === resource);
                      const hasAny = rolePerms.length > 0;
                      const isExpanded = expandedResources[resource];

                      return (
                        
                        <div key={resource} className="border border-border rounded-lg overflow-hidden">
                          <button
                            onClick={() => setExpandedResources((prev) => ({
                              ...prev,
                              [resource]: !prev[resource],
                            }))}
                            className="w-full flex items-center justify-between px-4 py-3 bg-surface-hover hover:bg-surface-hover"
                          >
                            <div className="flex items-center">
                              {isExpanded ? (
                                <ChevronDown className="h-4 w-4 text-muted me-2" />
                              ) : (
                                <ChevronRight className="h-4 w-4 text-muted me-2" />
                              )}
                              <span className="font-medium text-foreground">
                                {resourceLabels[resource] || resource}
                              </span>
                            </div>
                            <div className="flex items-center">
                              {hasAny ? (
                                
                                <span className="px-2 py-0.5 text-xs font-medium bg-success-subtle text-success rounded-full">
                                  {rolePerms.length}/{resourcePerms.length}
                                </span>
                              ) : (
                                
                                <span className="px-2 py-0.5 text-xs font-medium bg-surface-hover text-secondary rounded-full">
                                  {t('none')}
                                </span>
                              )}
                            </div>
                          </button>

                          {isExpanded && (
                            
                            <div className="px-4 py-3 bg-surface">
                              <div className="flex flex-wrap gap-2">
                                {resourcePerms.map((perm) => {
                                  const hasPermission = rolePerms.some((p) => p.id === perm.id);
                                  return (
                                    
                                    <span
                                      key={perm.id}
                                      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                                        hasPermission
                                          ? 'bg-success-subtle text-success'
                                          : 'bg-surface-hover text-muted'
                                      }`}
                                    >
                                      {hasPermission && <Check className="h-3 w-3 me-1" />}
                                      {actionLabels[perm.action] || perm.action}
                                    </span>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </>
            ) : (
              
              <div className="flex flex-col items-center justify-center h-64 text-muted">
                <Shield className="h-12 w-12 mb-4" />
                <p>{t('selectARoleToViewIts')}</p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Create Role Modal */}
      {showCreateModal && (
        
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-surface rounded-lg shadow-xl max-w-2xl w-full mx-4 max-h-[90vh] overflow-hidden flex flex-col">
            <div className="flex items-center justify-between px-6 py-4 border-b border-border">
              <h2 className="text-lg font-semibold text-foreground">{t('createRole')}</h2>
              <button onClick={() => setShowCreateModal(false)} className="text-muted hover:text-secondary">
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleCreate} className="flex flex-col flex-1 overflow-hidden">
              <div className="flex-1 overflow-auto p-6 space-y-4">
                {formError && (
                  
                  <div className="p-3 text-sm text-error bg-error-subtle rounded-md">
                    {formError}
                  </div>
                )}

                <Input
                  label={t('nameLowercaseUnderscoresOnly')}
                  value={formData.name}
                  onChange={(e) => setFormData((p) => ({ ...p, name: e.target.value.toLowerCase().replace(/[^a-z_]/g, '') }))}
                  placeholder={t('customRole')}
                  required
                />

                <Input
                  label={t('displayName')}
                  value={formData.displayName}
                  onChange={(e) => setFormData((p) => ({ ...p, displayName: e.target.value }))}
                  placeholder={t('customRole2')}
                  required
                />

                <div>
                  <label className="block text-sm font-medium text-secondary mb-1">{t('description')}</label>
                  <textarea
                    value={formData.description}
                    onChange={(e) => setFormData((p) => ({ ...p, description: e.target.value }))}
                    placeholder={t('optionalDescription')}
                    rows={2}
                    className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-secondary mb-2">{t('permissions')}</label>
                  <div className="space-y-2 max-h-64 overflow-auto border border-border rounded-lg p-3">
                    {Object.keys(groupedPermissions).map((resource) => {
                      const resourcePerms = groupedPermissions[resource];
                      const selectedCount = resourcePerms.filter((p) => formData.permissionIds.includes(p.id)).length;
                      const allSelected = selectedCount === resourcePerms.length;

                      return (
                        
                        <div key={resource} className="border border-border rounded-lg overflow-hidden">
                          <button
                            type="button"
                            onClick={() => toggleResource(resource)}
                            className="w-full flex items-center justify-between px-3 py-2 bg-surface-hover hover:bg-surface-hover"
                          >
                            <div className="flex items-center">
                              <input
                                type="checkbox"
                                checked={allSelected}
                                onChange={() => toggleResource(resource)}
                                className="h-4 w-4 text-primary rounded me-2"
                              />
                              <span className="font-medium text-sm text-foreground">
                                {resourceLabels[resource] || resource}
                              </span>
                            </div>
                            <span className="text-xs text-muted">{selectedCount}/{resourcePerms.length}</span>
                          </button>
                          <div className="px-3 py-2 bg-surface flex flex-wrap gap-2">
                            {resourcePerms.map((perm) => (
                              
                              <label
                                key={perm.id}
                                className={`inline-flex items-center px-2.5 py-1 rounded text-xs cursor-pointer ${
                                  formData.permissionIds.includes(perm.id)
                                    ? 'bg-primary-subtle text-primary'
                                    : 'bg-surface-hover text-secondary hover:bg-surface-hover'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={formData.permissionIds.includes(perm.id)}
                                  onChange={() => togglePermission(perm.id)}
                                  className="sr-only"
                                />
                                {formData.permissionIds.includes(perm.id) && <Check className="h-3 w-3 me-1" />}
                                {actionLabels[perm.action] || perm.action}
                              </label>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="px-6 py-4 border-t border-border flex justify-end space-x-3">
                <Button type="button" variant="outline" onClick={() => setShowCreateModal(false)}>
                  {t('cancel')}
                </Button>
                <Button type="submit" isLoading={isSubmitting}>
                  {t('createRole')}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Role Modal */}
      {showEditModal && selectedRole && (
        
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-surface rounded-lg shadow-xl max-w-2xl w-full mx-4 max-h-[90vh] overflow-hidden flex flex-col">
            <div className="flex items-center justify-between px-6 py-4 border-b border-border">
              <h2 className="text-lg font-semibold text-foreground">{t('editRoleDisplayname', { displayName: selectedRole.display_name })}</h2>
              <button onClick={() => setShowEditModal(false)} className="text-muted hover:text-secondary">
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleUpdate} className="flex flex-col flex-1 overflow-hidden">
              <div className="flex-1 overflow-auto p-6 space-y-4">
                {formError && (
                  
                  <div className="p-3 text-sm text-error bg-error-subtle rounded-md">
                    {formError}
                  </div>
                )}

                {selectedRole.is_system && (
                  
                  <div className="p-3 text-sm text-amber-800 bg-warning-subtle rounded-md flex items-center">
                    <Lock className="h-4 w-4 me-2" />
                    {t('systemRolePermissionsCannotBeModified')}
                  </div>
                )}

                <Input
                  label={t('displayName')}
                  value={formData.displayName}
                  onChange={(e) => setFormData((p) => ({ ...p, displayName: e.target.value }))}
                  required
                />

                <div>
                  <label className="block text-sm font-medium text-secondary mb-1">{t('description')}</label>
                  <textarea
                    value={formData.description}
                    onChange={(e) => setFormData((p) => ({ ...p, description: e.target.value }))}
                    placeholder={t('optionalDescription')}
                    rows={2}
                    className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                </div>

                {!selectedRole.is_system && (
                  
                  <div>
                    <label className="block text-sm font-medium text-secondary mb-2">{t('permissions')}</label>
                    <div className="space-y-2 max-h-64 overflow-auto border border-border rounded-lg p-3">
                      {Object.keys(groupedPermissions).map((resource) => {
                        const resourcePerms = groupedPermissions[resource];
                        const selectedCount = resourcePerms.filter((p) => formData.permissionIds.includes(p.id)).length;
                        const allSelected = selectedCount === resourcePerms.length;

                        return (
                          
                          <div key={resource} className="border border-border rounded-lg overflow-hidden">
                            <button
                              type="button"
                              onClick={() => toggleResource(resource)}
                              className="w-full flex items-center justify-between px-3 py-2 bg-surface-hover hover:bg-surface-hover"
                            >
                              <div className="flex items-center">
                                <input
                                  type="checkbox"
                                  checked={allSelected}
                                  onChange={() => toggleResource(resource)}
                                  className="h-4 w-4 text-primary rounded me-2"
                                />
                                <span className="font-medium text-sm text-foreground">
                                  {resourceLabels[resource] || resource}
                                </span>
                              </div>
                              <span className="text-xs text-muted">{selectedCount}/{resourcePerms.length}</span>
                            </button>
                            <div className="px-3 py-2 bg-surface flex flex-wrap gap-2">
                              {resourcePerms.map((perm) => (
                                
                                <label
                                  key={perm.id}
                                  className={`inline-flex items-center px-2.5 py-1 rounded text-xs cursor-pointer ${
                                    formData.permissionIds.includes(perm.id)
                                      ? 'bg-primary-subtle text-primary'
                                      : 'bg-surface-hover text-secondary hover:bg-surface-hover'
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={formData.permissionIds.includes(perm.id)}
                                    onChange={() => togglePermission(perm.id)}
                                    className="sr-only"
                                  />
                                  {formData.permissionIds.includes(perm.id) && <Check className="h-3 w-3 me-1" />}
                                  {actionLabels[perm.action] || perm.action}
                                </label>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              <div className="px-6 py-4 border-t border-border flex justify-end space-x-3">
                <Button type="button" variant="outline" onClick={() => setShowEditModal(false)}>
                  {t('cancel')}
                </Button>
                <Button type="submit" isLoading={isSubmitting}>
                  {t('saveChanges')}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Click outside to close dropdown */}
      {showDropdown && (
        <div
          className="fixed inset-0 z-0"
          onClick={() => setShowDropdown(null)}
        />
      )}
    </div>
  );
}
