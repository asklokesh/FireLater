'use client';

import { useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { useAdminLoad } from '../use-admin-load';

import { useMemo, useState, useCallback } from 'react';
import {
  Plus,
  Search,
  Filter,
  ChevronDown,
  Users,
  Mail,
  MoreHorizontal,
  Trash2,
  Edit,
  UserPlus,
  Building2,
  Send,
  Loader2,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { groupsApi, usersApi } from '@/lib/api';

interface GroupData {
  id: string;
  name: string;
  description: string | null;
  type: string;
  email: string | null;
  manager_id: string | null;
  manager_name?: string | null;
  parent_id: string | null;
  parent_name?: string | null;
  member_count?: number;
  created_at: string;
}

interface MemberData {
  id: string;
  user_id: string;
  group_id: string;
  role: string;
  name: string;
  email: string;
  joined_at: string;
}

interface UserData {
  id: string;
  name: string;
  email: string;
}

const makeTypeConfig = (t: Translator): Record<string, { icon: typeof Users; bg: string; text: string; label: string }> => ({
  team: { icon: Users, bg: 'bg-primary-subtle', text: 'text-primary', label: t('team') },
  department: { icon: Building2, bg: 'bg-info-subtle', text: 'text-info', label: t('department') },
  distribution: { icon: Send, bg: 'bg-success-subtle', text: 'text-success', label: t('distribution') },
});

export default function GroupsPage() {
  const t = useTranslations('admin.groups');
  const typeConfig = useMemo(() => makeTypeConfig(t), [t]);
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [showFilters, setShowFilters] = useState(false);
  const [groups, setGroups] = useState<GroupData[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const limit = 20;

  // Modal states
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showMembersModal, setShowMembersModal] = useState(false);
  const [selectedGroup, setSelectedGroup] = useState<GroupData | null>(null);
  const [members, setMembers] = useState<MemberData[]>([]);
  const [users, setUsers] = useState<UserData[]>([]);
  const [isLoadingMembers, setIsLoadingMembers] = useState(false);
  const [showDropdown, setShowDropdown] = useState<string | null>(null);

  // Form states
  const [formData, setFormData] = useState({
    name: '',
    description: '',
    type: 'team' as 'team' | 'department' | 'distribution',
    email: '',
    managerId: '',
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [selectedUserId, setSelectedUserId] = useState('');
  const [memberRole, setMemberRole] = useState<'member' | 'lead'>('member');

  const fetchGroups = useCallback(() => {
    const params: Record<string, string | number> = { page, limit };
    if (searchQuery) params.search = searchQuery;
    if (typeFilter !== 'all') params.type = typeFilter;
    return groupsApi.list(params);
  }, [page, searchQuery, typeFilter]);
  const { loading: isLoading, reload: loadGroups } = useAdminLoad(
    fetchGroups,
    response => {
      setGroups(response.data || []);
      setTotal(response.pagination?.total || 0);
    },
    err => console.error('Failed to load groups:', err),
  );

  const fetchUsers = useCallback(() => usersApi.list({ limit: 100 }), []);
  useAdminLoad(
    fetchUsers,
    response => setUsers(response.data || []),
    err => console.error('Failed to load users:', err),
  );

  const loadMembers = async (groupId: string) => {
    try {
      setIsLoadingMembers(true);
      const response = await groupsApi.getMembers(groupId);
      setMembers(response.data || []);
    } catch (err) {
      console.error('Failed to load members:', err);
    } finally {
      setIsLoadingMembers(false);
    }
  };

  const handleOpenMembers = (group: GroupData) => {
    setSelectedGroup(group);
    setShowMembersModal(true);
    loadMembers(group.id);
    setShowDropdown(null);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setIsSubmitting(true);

    try {
      await groupsApi.create({
        name: formData.name,
        description: formData.description || undefined,
        type: formData.type,
        email: formData.email || undefined,
        managerId: formData.managerId || undefined,
      });
      setShowCreateModal(false);
      setFormData({ name: '', description: '', type: 'team', email: '', managerId: '' });
      loadGroups();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('failedToCreateGroup');
      setFormError(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async (groupId: string) => {
    if (!confirm(t('areYouSureYouWantTo'))) return;
    try {
      await groupsApi.delete(groupId);
      loadGroups();
    } catch (err) {
      console.error('Failed to delete group:', err);
    }
    setShowDropdown(null);
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGroup || !selectedUserId) return;

    try {
      await groupsApi.addMember(selectedGroup.id, selectedUserId, memberRole);
      setSelectedUserId('');
      setMemberRole('member');
      loadMembers(selectedGroup.id);
      loadGroups(); // Refresh member count
    } catch (err) {
      console.error('Failed to add member:', err);
    }
  };

  const handleRemoveMember = async (userId: string) => {
    if (!selectedGroup) return;
    if (!confirm(t('areYouSureYouWantTo2'))) return;

    try {
      await groupsApi.removeMember(selectedGroup.id, userId);
      loadMembers(selectedGroup.id);
      loadGroups(); // Refresh member count
    } catch (err) {
      console.error('Failed to remove member:', err);
    }
  };

  const teamCount = groups.filter((g) => g.type === 'team').length;
  const departmentCount = groups.filter((g) => g.type === 'department').length;

  if (isLoading && groups.length === 0) {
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
          <h1 className="text-2xl font-bold text-foreground">{t('groups')}</h1>
          <p className="mt-1 text-sm text-muted">
            {t('manageTeamsDepartmentsAndDistributionGroups')}
          </p>
        </div>
        <Button onClick={() => setShowCreateModal(true)}>
          <Plus className="h-4 w-4 me-2" />
          {t('addGroup')}
        </Button>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-surface rounded-lg shadow p-4">
          <div className="flex items-center">
            <div className="h-10 w-10 rounded-lg bg-primary-subtle flex items-center justify-center">
              <Users className="h-5 w-5 text-primary" />
            </div>
            <div className="ms-4">
              <p className="text-sm text-muted">{t('totalGroups')}</p>
              <p className="text-2xl font-semibold text-foreground">{total}</p>
            </div>
          </div>
        </div>
        <div className="bg-surface rounded-lg shadow p-4">
          <div className="flex items-center">
            <div className="h-10 w-10 rounded-lg bg-primary-subtle flex items-center justify-center">
              <Users className="h-5 w-5 text-primary" />
            </div>
            <div className="ms-4">
              <p className="text-sm text-muted">{t('teams')}</p>
              <p className="text-2xl font-semibold text-foreground">{teamCount}</p>
            </div>
          </div>
        </div>
        <div className="bg-surface rounded-lg shadow p-4">
          <div className="flex items-center">
            <div className="h-10 w-10 rounded-lg bg-info-subtle flex items-center justify-center">
              <Building2 className="h-5 w-5 text-info" />
            </div>
            <div className="ms-4">
              <p className="text-sm text-muted">{t('departments')}</p>
              <p className="text-2xl font-semibold text-foreground">{departmentCount}</p>
            </div>
          </div>
        </div>
        <div className="bg-surface rounded-lg shadow p-4">
          <div className="flex items-center">
            <div className="h-10 w-10 rounded-lg bg-success-subtle flex items-center justify-center">
              <Send className="h-5 w-5 text-success" />
            </div>
            <div className="ms-4">
              <p className="text-sm text-muted">{t('distribution')}</p>
              <p className="text-2xl font-semibold text-foreground">{total - teamCount - departmentCount}</p>
            </div>
          </div>
        </div>
      </div>

      {/* Search and Filters */}
      <div className="bg-surface rounded-lg shadow p-4">
        <div className="flex flex-col sm:flex-row gap-4">
          <div className="flex-1 relative">
            <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted" />
            <input
              type="text"
              placeholder={t('searchByName')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full ps-10 pe-4 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
            />
          </div>
          <Button
            variant="outline"
            onClick={() => setShowFilters(!showFilters)}
            className="flex items-center"
          >
            <Filter className="h-4 w-4 me-2" />
            {t('filters')}
            <ChevronDown className={`h-4 w-4 ms-2 transition-transform ${showFilters ? 'rotate-180' : ''}`} />
          </Button>
        </div>

        {showFilters && (
          
          <div className="mt-4 pt-4 border-t border-border">
            <div>
              <label className="block text-sm font-medium text-secondary mb-1">{t('type')}</label>
              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                className="w-full sm:w-48 px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
              >
                <option value="all">{t('allTypes')}</option>
                <option value="team">{t('team')}</option>
                <option value="department">{t('department')}</option>
                <option value="distribution">{t('distribution')}</option>
              </select>
            </div>
          </div>
        )}
      </div>

      {/* Groups Table */}
      <div className="bg-surface rounded-lg shadow overflow-hidden">
        <table className="min-w-full divide-y divide-border">
          <thead className="bg-surface-hover">
            <tr>
              <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                {t('group')}
              </th>
              <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                {t('type')}
              </th>
              <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                {t('members')}
              </th>
              <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                {t('manager')}
              </th>
              <th className="px-6 py-3 text-start text-xs font-medium text-muted uppercase tracking-wider">
                {t('email')}
              </th>
              <th className="px-6 py-3 text-end text-xs font-medium text-muted uppercase tracking-wider">
                {t('actions')}
              </th>
            </tr>
          </thead>
          <tbody className="bg-surface divide-y divide-border">
            {groups.map((group) => {
              const config = typeConfig[group.type] || typeConfig.team;
              const TypeIcon = config.icon;
              return (
                
                <tr key={group.id} className="hover:bg-surface-hover">
                  <td className="px-6 py-4 whitespace-nowrap">
                    <div className="flex items-center">
                      <div className={`h-10 w-10 rounded-lg ${config.bg} flex items-center justify-center`}>
                        <TypeIcon className={`h-5 w-5 ${config.text}`} />
                      </div>
                      <div className="ms-4">
                        <div className="text-sm font-medium text-foreground">{group.name}</div>
                        {group.description && (
                          
                          <div className="text-sm text-muted truncate max-w-xs">
                            {group.description}
                          </div>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    <span
                      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${config.bg} ${config.text}`}
                    >
                      {config.label}
                    </span>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm text-muted">
                    <button
                      onClick={() => handleOpenMembers(group)}
                      className="flex items-center text-primary hover:text-primary"
                    >
                      <Users className="h-4 w-4 me-1" />
                      {t('membercountMembers', { memberCount: group.member_count || 0 })}
                    </button>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm text-muted">
                    {group.manager_name || '-'}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm text-muted">
                    {group.email ? (
                      
                      <span className="flex items-center">
                        <Mail className="h-3 w-3 me-1" />
                        {group.email}
                      </span>
                    ) : '-'}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-end relative">
                    <button
                      onClick={() => setShowDropdown(showDropdown === group.id ? null : group.id)}
                      className="text-muted hover:text-secondary"
                    >
                      <MoreHorizontal className="h-5 w-5" />
                    </button>
                    {showDropdown === group.id && (
                      
                      <div className="absolute end-6 mt-2 w-48 bg-surface rounded-xl shadow-lg border border-border z-10">
                        <div className="py-1">
                          <button
                            onClick={() => handleOpenMembers(group)}
                            className="w-full text-start px-4 py-2 text-sm text-secondary hover:bg-background flex items-center"
                          >
                            <UserPlus className="h-4 w-4 me-2" />
                            {t('manageMembers')}
                          </button>
                          <button
                            onClick={() => setShowDropdown(null)}
                            className="w-full text-start px-4 py-2 text-sm text-secondary hover:bg-background flex items-center"
                          >
                            <Edit className="h-4 w-4 me-2" />
                            {t('editGroup')}
                          </button>
                          <button
                            onClick={() => handleDelete(group.id)}
                            className="w-full text-start px-4 py-2 text-sm text-error hover:bg-error-subtle flex items-center"
                          >
                            <Trash2 className="h-4 w-4 me-2" />
                            {t('deleteGroup')}
                          </button>
                        </div>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {groups.length === 0 && (
          
          <div className="text-center py-12">
            <Users className="h-12 w-12 text-muted mx-auto mb-4" />
            <h3 className="text-lg font-medium text-foreground mb-2">{t('noGroupsFound')}</h3>
            <p className="text-muted mb-4">{t('getStartedByCreatingYourFirst')}</p>
            <Button onClick={() => setShowCreateModal(true)}>
              <Plus className="h-4 w-4 me-2" />
              {t('addGroup')}
            </Button>
          </div>
        )}

        {/* Pagination */}
        {groups.length > 0 && (
          
          <div className="px-6 py-4 border-t border-border flex items-center justify-between">
            <div className="text-sm text-muted">
              {t('showingCountOfTotalGroups', { count: groups.length, total })}
            </div>
            <div className="flex space-x-2">
              <Button
                variant="outline"
                size="sm"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                {t('previous')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={page * limit >= total}
                onClick={() => setPage((p) => p + 1)}
              >
                {t('next')}
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Create Group Modal */}
      {showCreateModal && (
        
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-surface rounded-lg shadow-xl max-w-md w-full mx-4">
            <div className="flex items-center justify-between px-6 py-4 border-b border-border">
              <h2 className="text-lg font-semibold text-foreground">{t('createGroup')}</h2>
              <button onClick={() => setShowCreateModal(false)} className="text-muted hover:text-secondary">
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleCreate} className="p-6 space-y-4">
              {formError && (
                
                <div className="p-3 text-sm text-error bg-error-subtle rounded-xl">
                  {formError}
                </div>
              )}

              <Input
                label={t('name')}
                value={formData.name}
                onChange={(e) => setFormData((p) => ({ ...p, name: e.target.value }))}
                placeholder={t('engineeringTeam')}
                required
              />

              <div>
                <label className="block text-sm font-medium text-secondary mb-1">{t('description')}</label>
                <textarea
                  value={formData.description}
                  onChange={(e) => setFormData((p) => ({ ...p, description: e.target.value }))}
                  placeholder={t('optionalDescription')}
                  rows={3}
                  className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-secondary mb-1">{t('type')}</label>
                <select
                  value={formData.type}
                  onChange={(e) => setFormData((p) => ({ ...p, type: e.target.value as typeof formData.type }))}
                  className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                >
                  <option value="team">{t('team')}</option>
                  <option value="department">{t('department')}</option>
                  <option value="distribution">{t('distribution')}</option>
                </select>
              </div>

              <Input
                label={t('emailOptional')}
                type="email"
                value={formData.email}
                onChange={(e) => setFormData((p) => ({ ...p, email: e.target.value }))}
                placeholder={t('teamCompanyCom')}
              />

              <div>
                <label className="block text-sm font-medium text-secondary mb-1">{t('managerOptional')}</label>
                <select
                  value={formData.managerId}
                  onChange={(e) => setFormData((p) => ({ ...p, managerId: e.target.value }))}
                  className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                >
                  <option value="">{t('selectAManager')}</option>
                  {users.map((user) => (
                    
                    <option key={user.id} value={user.id}>{user.name} ({user.email})</option>
                  ))}
                </select>
              </div>

              <div className="flex justify-end space-x-3 pt-4">
                <Button type="button" variant="outline" onClick={() => setShowCreateModal(false)}>
                  {t('cancel')}
                </Button>
                <Button type="submit" isLoading={isSubmitting}>
                  {t('createGroup')}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Members Modal */}
      {showMembersModal && selectedGroup && (
        
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-surface rounded-lg shadow-xl max-w-2xl w-full mx-4 max-h-[80vh] overflow-hidden flex flex-col">
            <div className="flex items-center justify-between px-6 py-4 border-b border-border">
              <div>
                <h2 className="text-lg font-semibold text-foreground">{selectedGroup.name}</h2>
                <p className="text-sm text-muted">{t('manageGroupMembers')}</p>
              </div>
              <button onClick={() => setShowMembersModal(false)} className="text-muted hover:text-secondary">
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Add Member Form */}
            <form onSubmit={handleAddMember} className="px-6 py-4 border-b border-border bg-surface-hover">
              <div className="flex items-end gap-3">
                <div className="flex-1">
                  <label className="block text-sm font-medium text-secondary mb-1">{t('addMember')}</label>
                  <select
                    value={selectedUserId}
                    onChange={(e) => setSelectedUserId(e.target.value)}
                    className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                  >
                    <option value="">{t('selectAUser')}</option>
                    {users
                      .filter((u) => !members.some((m) => m.user_id === u.id))
                      .map((user) => (
                        
                        <option key={user.id} value={user.id}>{user.name} ({user.email})</option>
                      ))}
                  </select>
                </div>
                <div className="w-32">
                  <label className="block text-sm font-medium text-secondary mb-1">{t('role')}</label>
                  <select
                    value={memberRole}
                    onChange={(e) => setMemberRole(e.target.value as 'member' | 'lead')}
                    className="w-full px-3 py-2 border border-border-strong rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                  >
                    <option value="member">{t('member')}</option>
                    <option value="lead">{t('lead')}</option>
                  </select>
                </div>
                <Button type="submit" disabled={!selectedUserId}>
                  <UserPlus className="h-4 w-4 me-1" />
                  {t('add')}
                </Button>
              </div>
            </form>

            {/* Members List */}
            <div className="flex-1 overflow-auto p-6">
              {isLoadingMembers ? (
                
                <div className="flex items-center justify-center py-8">
                  <Loader2 className="h-6 w-6 animate-spin text-primary" />
                </div>
              ) : members.length === 0 ? (
                
                <div className="text-center py-8">
                  <Users className="h-12 w-12 text-muted mx-auto mb-4" />
                  <p className="text-muted">{t('noMembersInThisGroupYet')}</p>
                </div>
              ) : (
                
                <div className="space-y-2">
                  {members.map((member) => (
                    
                    <div
                      key={member.id}
                      className="flex items-center justify-between p-3 bg-surface-hover rounded-lg"
                    >
                      <div className="flex items-center">
                        <div className="h-10 w-10 rounded-full bg-surface-hover flex items-center justify-center text-sm font-medium text-secondary">
                          {member.name?.charAt(0) || '?'}
                        </div>
                        <div className="ms-3">
                          <div className="text-sm font-medium text-foreground">{member.name}</div>
                          <div className="text-sm text-muted">{member.email}</div>
                        </div>
                      </div>
                      <div className="flex items-center space-x-3">
                        <span
                          className={`px-2 py-1 text-xs font-medium rounded-full ${
                            member.role === 'lead'
                              ? 'bg-info-subtle text-info'
                              : 'bg-background text-secondary'
                          }`}
                        >
                          {member.role === 'lead' ? t('lead') : t('member')}
                        </span>
                        <button
                          onClick={() => handleRemoveMember(member.user_id)}
                          className="text-error hover:text-error"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="px-6 py-4 border-t border-border flex justify-end">
              <Button variant="outline" onClick={() => setShowMembersModal(false)}>
                {t('close')}
              </Button>
            </div>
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
