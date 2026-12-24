'use client';

import { useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { useMemo, useState } from 'react';
import {
  Plus,
  Clock,
  AlertTriangle,
  CheckCircle,
  XCircle,
  Edit2,
  Trash2,
  ChevronDown,
  ChevronUp,
  Loader2,
  BarChart3,
  Target,
  AlertCircle,
  FileText,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  useSlaPolicies,
  useCreateSlaPolicy,
  useUpdateSlaPolicy,
  useDeleteSlaPolicy,
  useCreateSlaTarget,
  useUpdateSlaTarget,
  useDeleteSlaTarget,
  useSlaStats,
  useSlaCalendars,
  SlaCalendar,
  SlaPolicyWithTargets,
  SlaEntityType,
  SlaMetricType,
  SlaPriority,
} from '@/hooks/useApi';

const makeEntityTypeLabels = (t: Translator): Record<SlaEntityType, string> => ({
  issue: t('issues'),
  problem: t('problems'),
  change: t('changes'),
});

const makeMetricTypeLabels = (t: Translator): Record<SlaMetricType, string> => ({
  response_time: t('firstResponseTime'),
  resolution_time: t('resolutionTime'),
});

const makePriorityLabels = (t: Translator): Record<SlaPriority, { label: string; color: string }> => ({
  critical: { label: t('critical'), color: 'bg-error-subtle text-error' },
  high: { label: t('high'), color: 'bg-orange-100 text-orange-800' },
  medium: { label: t('medium'), color: 'bg-warning-subtle text-warning' },
  low: { label: t('low'), color: 'bg-success-subtle text-success' },
});

const makePauseStatusOptions = (t: Translator) => [
  { value: 'new', label: t('new') },
  { value: 'assigned', label: t('assigned') },
  { value: 'in_progress', label: t('inProgress') },
  { value: 'pending', label: t('pendingWaitingOnRequester') },
];

/** "75, 90" to [75, 90]; null when an entry is not a whole number from 1 to 99. */
function parsePercentages(text: string): number[] | null {
  const parts = text.split(',').map((p) => p.trim()).filter(Boolean);
  const values = parts.map(Number);
  return values.every((v) => Number.isInteger(v) && v >= 1 && v <= 99) ? values : null;
}

function formatMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hours < 24) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remainingHours = hours % 24;
  if (remainingHours > 0) return `${days}d ${remainingHours}h`;
  return `${days}d`;
}

export default function SLAManagementPage() {
  const t = useTranslations('admin.sla');
  const [activeTab, setActiveTab] = useState<'policies' | 'stats'>('policies');
  const [entityTypeFilter, setEntityTypeFilter] = useState<SlaEntityType | 'all'>('all');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingPolicy, setEditingPolicy] = useState<SlaPolicyWithTargets | null>(null);
  const [expandedPolicy, setExpandedPolicy] = useState<string | null>(null);
  const [addingTargetToPolicyId, setAddingTargetToPolicyId] = useState<string | null>(null);

  // Queries
  const { data: policiesData, isLoading: loadingPolicies } = useSlaPolicies(
    entityTypeFilter === 'all' ? undefined : { entityType: entityTypeFilter }
  );
  const { data: statsData, isLoading: loadingStats } = useSlaStats({ entityType: 'issue' });

  // Mutations
  const createPolicy = useCreateSlaPolicy();
  const updatePolicy = useUpdateSlaPolicy();
  const deletePolicy = useDeleteSlaPolicy();
  const createTarget = useCreateSlaTarget();
  const _updateTarget = useUpdateSlaTarget();
  const deleteTarget = useDeleteSlaTarget();

  const policies = (policiesData as { data?: SlaPolicyWithTargets[] })?.data || [];
  const stats = (statsData as { data?: { total: number; met: number; breached: number; met_percentage: number } })?.data;

  const handleDeletePolicy = async (id: string) => {
    if (!confirm(t('areYouSureYouWantTo'))) return;
    try {
      await deletePolicy.mutateAsync(id);
    } catch (error) {
      alert(error instanceof Error ? error.message : t('failedToDeletePolicy'));
    }
  };

  const handleDeleteTarget = async (id: string) => {
    if (!confirm(t('areYouSureYouWantTo2'))) return;
    try {
      await deleteTarget.mutateAsync(id);
    } catch (error) {
      alert(error instanceof Error ? error.message : t('failedToDeleteTarget'));
    }
  };

  const activeCount = policies.filter((p) => p.is_active).length;
  const defaultCount = policies.filter((p) => p.is_default).length;

  if (loadingPolicies && policies.length === 0) {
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
          <h1 className="text-2xl font-bold text-foreground">{t('slaManagement')}</h1>
          <p className="mt-1 text-sm text-muted">
            {t('configureServiceLevelAgreementPoliciesAnd')}
          </p>
        </div>
        <Button onClick={() => setShowCreateModal(true)}>
          <Plus className="h-4 w-4 me-2" />
          {t('createPolicy')}
        </Button>
      </div>

      {/* Stats Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-surface rounded-lg shadow p-4">
          <div className="flex items-center">
            <div className="h-10 w-10 rounded-lg bg-primary-subtle flex items-center justify-center">
              <FileText className="h-5 w-5 text-primary" />
            </div>
            <div className="ms-4">
              <p className="text-sm text-muted">{t('totalPolicies')}</p>
              <p className="text-2xl font-semibold text-foreground">{policies.length}</p>
            </div>
          </div>
        </div>
        <div className="bg-surface rounded-lg shadow p-4">
          <div className="flex items-center">
            <div className="h-10 w-10 rounded-lg bg-success-subtle flex items-center justify-center">
              <CheckCircle className="h-5 w-5 text-success" />
            </div>
            <div className="ms-4">
              <p className="text-sm text-muted">{t('activePolicies')}</p>
              <p className="text-2xl font-semibold text-foreground">{activeCount}</p>
            </div>
          </div>
        </div>
        <div className="bg-surface rounded-lg shadow p-4">
          <div className="flex items-center">
            <div className="h-10 w-10 rounded-lg bg-info-subtle flex items-center justify-center">
              <Target className="h-5 w-5 text-info" />
            </div>
            <div className="ms-4">
              <p className="text-sm text-muted">{t('defaultPolicies')}</p>
              <p className="text-2xl font-semibold text-foreground">{defaultCount}</p>
            </div>
          </div>
        </div>
        <div className="bg-surface rounded-lg shadow p-4">
          <div className="flex items-center">
            <div className="h-10 w-10 rounded-lg bg-orange-100 flex items-center justify-center">
              <BarChart3 className="h-5 w-5 text-orange-600" />
            </div>
            <div className="ms-4">
              <p className="text-sm text-muted">{t('slaMetRate')}</p>
              <p className="text-2xl font-semibold text-foreground">
                {stats ? `${stats.met_percentage.toFixed(1)}%` : '-'}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="border-b border-border">
        <nav className="flex space-x-8">
          <button
            onClick={() => setActiveTab('policies')}
            className={`py-3 px-1 border-b-2 text-sm font-medium ${
              activeTab === 'policies'
                ? 'border-blue-500 text-primary'
                : 'border-transparent text-muted hover:text-secondary hover:border-border-strong'
            }`}
          >
            {t('policies')}
          </button>
          <button
            onClick={() => setActiveTab('stats')}
            className={`py-3 px-1 border-b-2 text-sm font-medium ${
              activeTab === 'stats'
                ? 'border-blue-500 text-primary'
                : 'border-transparent text-muted hover:text-secondary hover:border-border-strong'
            }`}
          >
            {t('statistics')}
          </button>
        </nav>
      </div>

      {activeTab === 'policies' && (
        
        <>
          {/* Filters */}
          <div className="bg-surface rounded-lg shadow p-4">
            <div className="flex items-center gap-4">
              <label className="text-sm font-medium text-secondary">{t('entityType')}</label>
              <select
                value={entityTypeFilter}
                onChange={(e) => setEntityTypeFilter(e.target.value as SlaEntityType | 'all')}
                className="px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="all">{t('allTypes')}</option>
                <option value="issue">{t('issues')}</option>
                <option value="problem">{t('problems')}</option>
                <option value="change">{t('changes')}</option>
              </select>
            </div>
          </div>

          {/* Policies List */}
          <div className="space-y-4">
            {policies.length === 0 ? (
              
              <div className="bg-surface rounded-lg shadow p-12 text-center">
                <Clock className="h-12 w-12 text-muted mx-auto mb-4" />
                <h3 className="text-lg font-medium text-foreground mb-2">{t('noSlaPolicies')}</h3>
                <p className="text-muted mb-4">{t('createYourFirstSlaPolicyTo')}</p>
                <Button onClick={() => setShowCreateModal(true)}>
                  <Plus className="h-4 w-4 me-2" />
                  {t('createPolicy')}
                </Button>
              </div>
            ) : (
              policies.map((policy) => (
                <PolicyCard
                  key={policy.id}
                  policy={policy}
                  isExpanded={expandedPolicy === policy.id}
                  onToggleExpand={() =>
                    setExpandedPolicy(expandedPolicy === policy.id ? null : policy.id)
                  }
                  onEdit={() => setEditingPolicy(policy)}
                  onDelete={() => handleDeletePolicy(policy.id)}
                  onAddTarget={() => setAddingTargetToPolicyId(policy.id)}
                  onDeleteTarget={handleDeleteTarget}
                  onToggleActive={async () => {
                    await updatePolicy.mutateAsync({
                      id: policy.id,
                      data: { isActive: !policy.is_active },
                    });
                  }}
                />
              ))
            )}
          </div>
        </>
      )}

      {activeTab === 'stats' && (
        <SLAStatisticsPanel stats={stats} isLoading={loadingStats} />
      )}

      {/* Create/Edit Policy Modal */}
      {(showCreateModal || editingPolicy) && (
        <PolicyModal
          policy={editingPolicy}
          onClose={() => {
            setShowCreateModal(false);
            setEditingPolicy(null);
          }}
          onSave={async (data) => {
            if (editingPolicy) {
              await updatePolicy.mutateAsync({ id: editingPolicy.id, data });
            } else {
              await createPolicy.mutateAsync(data);
            }
            setShowCreateModal(false);
            setEditingPolicy(null);
          }}
          isLoading={createPolicy.isPending || updatePolicy.isPending}
        />
      )}

      {/* Add Target Modal */}
      {addingTargetToPolicyId && (
        <TargetModal
          policyId={addingTargetToPolicyId}
          onClose={() => setAddingTargetToPolicyId(null)}
          onSave={async (data) => {
            await createTarget.mutateAsync({
              policyId: addingTargetToPolicyId,
              data,
            });
            setAddingTargetToPolicyId(null);
          }}
          isLoading={createTarget.isPending}
        />
      )}
    </div>
  );
}

// Policy Card Component
function PolicyCard({
  policy,
  isExpanded,
  onToggleExpand,
  onEdit,
  onDelete,
  onAddTarget,
  onDeleteTarget,
  onToggleActive,
}: {
  policy: SlaPolicyWithTargets;
  isExpanded: boolean;
  onToggleExpand: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onAddTarget: () => void;
  onDeleteTarget: (id: string) => void;
  onToggleActive: () => void;
}) {
  const t = useTranslations('admin.sla');
  const entityTypeLabels = useMemo(() => makeEntityTypeLabels(t), [t]);
  const metricTypeLabels = useMemo(() => makeMetricTypeLabels(t), [t]);
  const priorityLabels = useMemo(() => makePriorityLabels(t), [t]);
  return (
    
    <div className="bg-surface rounded-lg shadow">
      <div
        className="p-4 cursor-pointer hover:bg-surface-hover"
        onClick={onToggleExpand}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-4">
            <div className={`h-10 w-10 rounded-lg flex items-center justify-center ${
              policy.is_active ? 'bg-success-subtle' : 'bg-surface-hover'
            }`}>
              <Clock className={`h-5 w-5 ${policy.is_active ? 'text-success' : 'text-muted'}`} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-lg font-medium text-foreground">{policy.name}</h3>
                {policy.is_default && (
                  
                  <span className="px-2 py-0.5 text-xs font-medium bg-primary-subtle text-primary rounded">
                    {t('default')}
                  </span>
                )}
                {!policy.is_active && (
                  
                  <span className="px-2 py-0.5 text-xs font-medium bg-surface-hover text-secondary rounded">
                    {t('inactive')}
                  </span>
                )}
              </div>
              <p className="text-sm text-muted">
                {t('valueCountTargets', { value: entityTypeLabels[policy.entity_type], count: policy.targets?.length || 0 })}
              </p>
            </div>
          </div>
          <div className="flex items-center space-x-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={(e) => {
                e.stopPropagation();
                onToggleActive();
              }}
            >
              {policy.is_active ? (
                <XCircle className="h-4 w-4 text-error" />
              ) : (
                <CheckCircle className="h-4 w-4 text-success" />
              )}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={(e) => {
                e.stopPropagation();
                onEdit();
              }}
            >
              <Edit2 className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={(e) => {
                e.stopPropagation();
                onDelete();
              }}
              disabled={policy.is_default}
            >
              <Trash2 className="h-4 w-4 text-error" />
            </Button>
            {isExpanded ? (
              <ChevronUp className="h-5 w-5 text-muted" />
            ) : (
              <ChevronDown className="h-5 w-5 text-muted" />
            )}
          </div>
        </div>
      </div>

      {isExpanded && (
        
        <div className="border-t border-border p-4">
          {policy.description && (
            
            <p className="text-sm text-secondary mb-4">{policy.description}</p>
          )}

          <div className="flex items-center justify-between mb-4">
            <h4 className="text-sm font-medium text-foreground">{t('slaTargets')}</h4>
            <Button size="sm" variant="outline" onClick={onAddTarget}>
              <Plus className="h-3 w-3 me-1" />
              {t('addTarget')}
            </Button>
          </div>

          {policy.targets && policy.targets.length > 0 ? (
            
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-border">
                <thead className="bg-surface-hover">
                  <tr>
                    <th className="px-4 py-2 text-start text-xs font-medium text-muted uppercase">
                      {t('priority')}
                    </th>
                    <th className="px-4 py-2 text-start text-xs font-medium text-muted uppercase">
                      {t('metric')}
                    </th>
                    <th className="px-4 py-2 text-start text-xs font-medium text-muted uppercase">
                      {t('target')}
                    </th>
                    <th className="px-4 py-2 text-start text-xs font-medium text-muted uppercase">
                      {t('warningAt')}
                    </th>
                    <th className="px-4 py-2 text-end text-xs font-medium text-muted uppercase">
                      {t('actions')}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {policy.targets.map((target) => (
                    
                    <tr key={target.id}>
                      <td className="px-4 py-2">
                        <span
                          className={`px-2 py-0.5 text-xs font-medium rounded ${
                            priorityLabels[target.priority].color
                          }`}
                        >
                          {priorityLabels[target.priority].label}
                        </span>
                      </td>
                      <td className="px-4 py-2 text-sm text-foreground">
                        {metricTypeLabels[target.metric_type]}
                      </td>
                      <td className="px-4 py-2 text-sm font-medium text-foreground">
                        {formatMinutes(target.target_minutes)}
                      </td>
                      <td className="px-4 py-2 text-sm text-muted">
                        {target.warning_threshold_percent
                          ? `${target.warning_threshold_percent}%`
                          : '-'}
                      </td>
                      <td className="px-4 py-2 text-end">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => onDeleteTarget(target.id)}
                        >
                          <Trash2 className="h-3 w-3 text-error" />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            
            <div className="text-center py-6 text-muted">
              <Target className="h-8 w-8 mx-auto mb-2 text-muted" />
              <p className="text-sm">{t('noTargetsConfigured')}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// Policy Modal Component
function PolicyModal({
  policy,
  onClose,
  onSave,
  isLoading,
}: {
  policy: SlaPolicyWithTargets | null;
  onClose: () => void;
  onSave: (data: {
    name: string;
    description?: string;
    entityType: SlaEntityType;
    isDefault?: boolean;
    isActive?: boolean;
    calendarId?: string | null;
    pauseStatuses?: string[];
    warningPercentages?: number[];
  }) => Promise<void>;
  isLoading: boolean;
}) {
  const t = useTranslations('admin.sla');
  const pauseStatusOptions = useMemo(() => makePauseStatusOptions(t), [t]);
  const [name, setName] = useState(policy?.name || '');
  const [description, setDescription] = useState(policy?.description || '');
  const [entityType, setEntityType] = useState<SlaEntityType>(policy?.entity_type || 'issue');
  const [isDefault, setIsDefault] = useState(policy?.is_default || false);
  const { data: calendarData } = useSlaCalendars();
  const calendars = (calendarData as { data?: SlaCalendar[] })?.data || [];
  // undefined until chosen: an existing policy keeps its calendar, a new one
  // starts on the default calendar once the list has loaded.
  const [chosenCalendarId, setChosenCalendarId] = useState<string | undefined>(
    policy ? policy.calendar_id || '' : undefined
  );
  const calendarId = chosenCalendarId ?? calendars.find((c) => c.is_default)?.id ?? '';
  const [pauseStatuses, setPauseStatuses] = useState<string[]>(policy?.pause_statuses || []);
  const [warningText, setWarningText] = useState((policy?.warning_percentages ?? [75, 90]).join(', '));
  const warningPercentages = parsePercentages(warningText);
  // Only issues have an SLA clock.
  const hasClock = entityType === 'issue';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (hasClock && !warningPercentages) return;
    await onSave({
      name,
      description: description || undefined,
      entityType,
      isDefault,
      ...(hasClock && {
        calendarId: calendarId || null,
        pauseStatuses,
        warningPercentages: warningPercentages as number[],
      }),
    });
  };

  return (
    
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
      <div className="bg-surface rounded-lg shadow-xl max-w-md w-full mx-4 max-h-[90vh] overflow-y-auto">
        <div className="px-6 py-4 border-b border-border">
          <h2 className="text-lg font-semibold text-foreground">
            {policy ? t('editSlaPolicy') : t('createSlaPolicy')}
          </h2>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="p-6 space-y-4">
            <div>
              <label className="block text-sm font-medium text-secondary mb-1">
                {t('policyName')}
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                placeholder={t('eGStandardIssueSla')}
                required
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-secondary mb-1">
                {t('description')}
              </label>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                placeholder={t('describeThisSlaPolicy')}
                rows={3}
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-secondary mb-1">
                {t('entityType2')}
              </label>
              <select
                value={entityType}
                onChange={(e) => setEntityType(e.target.value as SlaEntityType)}
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                disabled={!!policy}
              >
                <option value="issue">{t('issues')}</option>
                <option value="problem">{t('problems')}</option>
                <option value="change">{t('changes')}</option>
              </select>
            </div>

            <div className="flex items-center">
              <input
                type="checkbox"
                id="isDefault"
                checked={isDefault}
                onChange={(e) => setIsDefault(e.target.checked)}
                className="h-4 w-4 text-primary border-border-strong rounded focus:ring-primary"
              />
              <label htmlFor="isDefault" className="ms-2 text-sm text-secondary">
                {t('setAsDefaultPolicyForThis')}
              </label>
            </div>

            {hasClock && (
              
              <>
                <div>
                  <label htmlFor="slaCalendar" className="block text-sm font-medium text-secondary mb-1">
                    {t('businessCalendar')}
                  </label>
                  <select
                    id="slaCalendar"
                    value={calendarId}
                    onChange={(e) => setChosenCalendarId(e.target.value)}
                    className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  >
                    <option value="">{t('n24x7NoCalendar')}</option>
                    {calendars.map((calendar) => (
                      
                      <option key={calendar.id} value={calendar.id}>
                        {calendar.name} ({calendar.timezone})
                      </option>
                    ))}
                  </select>
                </div>

                <fieldset>
                  <legend className="block text-sm font-medium text-secondary mb-1">
                    {t('pauseTheClockWhileAnIssue')}
                  </legend>
                  {pauseStatusOptions.map((option) => (
                    
                    <label key={option.value} className="flex items-center text-sm text-secondary">
                      <input
                        type="checkbox"
                        checked={pauseStatuses.includes(option.value)}
                        onChange={(e) =>
                          setPauseStatuses(
                            e.target.checked
                              ? [...pauseStatuses, option.value]
                              : pauseStatuses.filter((s) => s !== option.value)
                          )
                        }
                        className="h-4 w-4 me-2 text-primary border-border-strong rounded focus:ring-primary"
                      />
                      {option.label}
                    </label>
                  ))}
                </fieldset>

                <div>
                  <label htmlFor="slaWarnings" className="block text-sm font-medium text-secondary mb-1">
                    {t('warnAtOfTarget')}
                  </label>
                  <input
                    id="slaWarnings"
                    type="text"
                    value={warningText}
                    onChange={(e) => setWarningText(e.target.value)}
                    className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                    placeholder="75, 90"
                  />
                  {!warningPercentages && (
                    
                    <p role="alert" className="mt-1 text-xs text-error">
                      {t('enterWholeNumbersFrom1To')}
                    </p>
                  )}
                </div>
                <p className="text-xs text-muted">{t('changesApplyToIssuesCreatedFrom')}</p>
              </>
            )}
          </div>

          <div className="px-6 py-4 border-t border-border flex justify-end gap-3">
            <Button type="button" variant="outline" onClick={onClose}>
              {t('cancel')}
            </Button>
            <Button type="submit" disabled={isLoading || !name || (hasClock && !warningPercentages)}>
              {isLoading && <Loader2 className="h-4 w-4 me-2 animate-spin" />}
              {policy ? t('updatePolicy') : t('createPolicy')}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

// Target Modal Component
function TargetModal({
  policyId: _policyId,
  onClose,
  onSave,
  isLoading,
}: {
  policyId: string;
  onClose: () => void;
  onSave: (data: {
    metricType: SlaMetricType;
    priority: SlaPriority;
    targetMinutes: number;
    warningThresholdPercent?: number;
    businessHoursOnly?: boolean;
  }) => Promise<void>;
  isLoading: boolean;
}) {
  const t = useTranslations('admin.sla');
  const [metricType, setMetricType] = useState<SlaMetricType>('response_time');
  const [priority, setPriority] = useState<SlaPriority>('medium');
  const [targetHours, setTargetHours] = useState(1);
  const [targetMinutes, setTargetMinutes] = useState(0);
  const [warningPercent, setWarningPercent] = useState<number | ''>('');
  const [businessHoursOnly, setBusinessHoursOnly] = useState(true);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const totalMinutes = targetHours * 60 + targetMinutes;
    if (totalMinutes <= 0) {
      alert(t('targetTimeMustBeGreaterThan'));
      return;
    }
    await onSave({
      metricType,
      priority,
      targetMinutes: totalMinutes,
      warningThresholdPercent: warningPercent || undefined,
      businessHoursOnly,
    });
  };

  return (
    
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
      <div className="bg-surface rounded-lg shadow-xl max-w-md w-full mx-4">
        <div className="px-6 py-4 border-b border-border">
          <h2 className="text-lg font-semibold text-foreground">{t('addSlaTarget')}</h2>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="p-6 space-y-4">
            <div>
              <label className="block text-sm font-medium text-secondary mb-1">
                {t('metricType')}
              </label>
              <select
                value={metricType}
                onChange={(e) => setMetricType(e.target.value as SlaMetricType)}
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="response_time">{t('firstResponseTime')}</option>
                <option value="resolution_time">{t('resolutionTime')}</option>
              </select>
            </div>

            <div>
              <label className="block text-sm font-medium text-secondary mb-1">
                {t('priority2')}
              </label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as SlaPriority)}
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="critical">{t('critical')}</option>
                <option value="high">{t('high')}</option>
                <option value="medium">{t('medium')}</option>
                <option value="low">{t('low')}</option>
              </select>
            </div>

            <div>
              <label className="block text-sm font-medium text-secondary mb-1">
                {t('targetTime')}
              </label>
              <div className="flex gap-2">
                <div className="flex-1">
                  <div className="flex items-center">
                    <input
                      type="number"
                      value={targetHours}
                      onChange={(e) => setTargetHours(parseInt(e.target.value) || 0)}
                      className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                      min={0}
                    />
                    <span className="ms-2 text-sm text-muted">{t('hours')}</span>
                  </div>
                </div>
                <div className="flex-1">
                  <div className="flex items-center">
                    <input
                      type="number"
                      value={targetMinutes}
                      onChange={(e) => setTargetMinutes(parseInt(e.target.value) || 0)}
                      className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                      min={0}
                      max={59}
                    />
                    <span className="ms-2 text-sm text-muted">{t('minutes')}</span>
                  </div>
                </div>
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-secondary mb-1">
                {t('warningThreshold')}
              </label>
              <input
                type="number"
                value={warningPercent}
                onChange={(e) =>
                  setWarningPercent(e.target.value ? parseInt(e.target.value) : '')
                }
                className="w-full px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                placeholder="e.g., 80"
                min={1}
                max={100}
              />
              <p className="mt-1 text-xs text-muted">
                {t('notUsedForAlertsWarningsFollow')}
              </p>
            </div>

            <label className="flex items-center text-sm text-secondary">
              <input
                type="checkbox"
                checked={businessHoursOnly}
                onChange={(e) => setBusinessHoursOnly(e.target.checked)}
                className="h-4 w-4 me-2 text-primary border-border-strong rounded focus:ring-primary"
              />
              {t('countBusinessHoursOnlyWhenThe')}
            </label>
          </div>

          <div className="px-6 py-4 border-t border-border flex justify-end gap-3">
            <Button type="button" variant="outline" onClick={onClose}>
              {t('cancel')}
            </Button>
            <Button type="submit" disabled={isLoading}>
              {isLoading && <Loader2 className="h-4 w-4 me-2 animate-spin" />}
              {t('addTarget')}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

// Statistics Panel Component
function SLAStatisticsPanel({
  stats,
  isLoading,
}: {
  stats?: { total: number; met: number; breached: number; met_percentage: number };
  isLoading: boolean;
}) {
  const t = useTranslations('admin.sla');
  if (isLoading) {
    return (
      
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!stats) {
    return (
      
      <div className="bg-surface rounded-lg shadow p-12 text-center">
        <BarChart3 className="h-12 w-12 text-muted mx-auto mb-4" />
        <h3 className="text-lg font-medium text-foreground mb-2">{t('noStatisticsAvailable')}</h3>
        <p className="text-muted">
          {t('slaStatisticsWillAppearOnceThere')}
        </p>
      </div>
    );
  }

  const _breachRate = stats.total > 0 ? ((stats.breached / stats.total) * 100).toFixed(1) : 0;

  return (
    
    <div className="space-y-6">
      {/* Overview Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-surface rounded-lg shadow p-6">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-muted">{t('totalEvaluated')}</p>
              <p className="text-3xl font-bold text-foreground">{stats.total}</p>
            </div>
            <div className="h-12 w-12 rounded-full bg-primary-subtle flex items-center justify-center">
              <FileText className="h-6 w-6 text-primary" />
            </div>
          </div>
        </div>

        <div className="bg-surface rounded-lg shadow p-6">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-muted">{t('slaMet')}</p>
              <p className="text-3xl font-bold text-success">{stats.met}</p>
            </div>
            <div className="h-12 w-12 rounded-full bg-success-subtle flex items-center justify-center">
              <CheckCircle className="h-6 w-6 text-success" />
            </div>
          </div>
        </div>

        <div className="bg-surface rounded-lg shadow p-6">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-muted">{t('slaBreached')}</p>
              <p className="text-3xl font-bold text-error">{stats.breached}</p>
            </div>
            <div className="h-12 w-12 rounded-full bg-error-subtle flex items-center justify-center">
              <AlertTriangle className="h-6 w-6 text-error" />
            </div>
          </div>
        </div>

        <div className="bg-surface rounded-lg shadow p-6">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-muted">{t('complianceRate')}</p>
              <p className={`text-3xl font-bold ${
                stats.met_percentage >= 90 ? 'text-success' :
                stats.met_percentage >= 70 ? 'text-warning' : 'text-error'
              }`}>
                {stats.met_percentage.toFixed(1)}%
              </p>
            </div>
            <div className={`h-12 w-12 rounded-full flex items-center justify-center ${
              stats.met_percentage >= 90 ? 'bg-success-subtle' :
              stats.met_percentage >= 70 ? 'bg-warning-subtle' : 'bg-error-subtle'
            }`}>
              <BarChart3 className={`h-6 w-6 ${
                stats.met_percentage >= 90 ? 'text-success' :
                stats.met_percentage >= 70 ? 'text-warning' : 'text-error'
              }`} />
            </div>
          </div>
        </div>
      </div>

      {/* Progress Bar */}
      <div className="bg-surface rounded-lg shadow p-6">
        <h3 className="text-lg font-medium text-foreground mb-4">{t('slaComplianceOverview')}</h3>
        <div className="space-y-4">
          <div>
            <div className="flex justify-between text-sm mb-1">
              <span className="text-secondary">{t('metMet', { met: stats.met })}</span>
              <span className="text-secondary">{t('breachedBreached', { breached: stats.breached })}</span>
            </div>
            <div className="h-4 bg-surface-hover rounded-full overflow-hidden">
              <div
                className="h-full bg-success rounded-full transition-all"
                style={{ width: `${stats.met_percentage}%` }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Tips */}
      <div className="bg-primary-subtle rounded-lg p-4 flex items-start space-x-3">
        <AlertCircle className="h-5 w-5 text-primary flex-shrink-0 mt-0.5" />
        <div>
          <h4 className="text-sm font-medium text-primary">{t('improveYourSlaCompliance')}</h4>
          <p className="text-sm text-primary mt-1">
            {t('toImproveSlaComplianceConsiderPrioritizing')}
          </p>
        </div>
      </div>
    </div>
  );
}
