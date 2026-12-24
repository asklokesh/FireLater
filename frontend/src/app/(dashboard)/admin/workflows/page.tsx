'use client';

import { useState } from 'react';
import { usePermission } from '@/stores/auth';
import { getErrorMessage } from '@/lib/errorMessages';
import { WorkflowRuleEditor } from './rule-editor';
import {
  Plus,
  Workflow as WorkflowIcon,
  Edit2,
  Trash2,
  ChevronDown,
  ChevronUp,
  Loader2,
  Play,
  Pause,
  Zap,
  Filter,
  History,
  CheckCircle,
  XCircle,
  AlertCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  useWorkflowRules,
  useCreateWorkflowRule,
  useUpdateWorkflowRule,
  useDeleteWorkflowRule,
  useToggleWorkflowRule,
  useWorkflowLogs,
  WorkflowRule,
  WorkflowEntityType,
  WorkflowTriggerType,
  WorkflowConditionOperator,
  WorkflowActionType,
} from '@/hooks/useApi';

const entityTypeLabels: Record<WorkflowEntityType, string> = {
  issue: 'Issues',
  problem: 'Problems',
  change: 'Changes',
  request: 'Requests',
};

const triggerTypeLabels: Record<WorkflowTriggerType, { label: string; color: string }> = {
  on_create: { label: 'On Create', color: 'bg-success-subtle text-success' },
  on_update: { label: 'On Update', color: 'bg-primary-subtle text-primary' },
  on_status_change: { label: 'Status Change', color: 'bg-info-subtle text-info' },
  on_assignment: { label: 'On Assignment', color: 'bg-orange-100 text-orange-800' },
  scheduled: { label: 'Scheduled', color: 'bg-surface-hover text-foreground' },
};

const operatorLabels: Record<WorkflowConditionOperator, string> = {
  equals: 'equals',
  not_equals: 'does not equal',
  contains: 'contains',
  not_contains: 'does not contain',
  starts_with: 'starts with',
  ends_with: 'ends with',
  greater_than: 'is greater than',
  less_than: 'is less than',
  is_empty: 'is empty',
  is_not_empty: 'is not empty',
  in_list: 'is in list',
  not_in_list: 'is not in list',
};

const actionTypeLabels: Record<WorkflowActionType, string> = {
  set_field: 'Set Field',
  assign_to_user: 'Assign to User',
  assign_to_group: 'Assign to Group',
  assign_within_group: 'Assign Within Group',
  change_status: 'Change Status',
  change_priority: 'Change Priority',
  add_comment: 'Add Comment',
  send_notification: 'Send Notification',
  send_email: 'Send Email',
  escalate: 'Escalate',
  link_to_problem: 'Link to Problem',
  create_task: 'Create Task',
};

export default function WorkflowManagementPage() {
  const [activeTab, setActiveTab] = useState<'rules' | 'logs'>('rules');
  const [entityTypeFilter, setEntityTypeFilter] = useState<WorkflowEntityType | 'all'>('all');
  const canWrite = usePermission('workflows:write');
  const [actionError, setActionError] = useState('');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingRule, setEditingRule] = useState<WorkflowRule | null>(null);
  const [expandedRule, setExpandedRule] = useState<string | null>(null);

  // Queries
  const { data: rulesData, isLoading: loadingRules, error: ruleError } = useWorkflowRules(
    entityTypeFilter === 'all' ? undefined : { entityType: entityTypeFilter }
  );
  const { data: allRulesData } = useWorkflowRules();
  const paused = ((allRulesData as { data?: WorkflowRule[] })?.data || []).filter((r) => r.paused_for_review);
  const { data: logsData, isLoading: loadingLogs, error: logError } = useWorkflowLogs({ limit: 50 });

  // Mutations
  const createRule = useCreateWorkflowRule();
  const updateRule = useUpdateWorkflowRule();
  const deleteRule = useDeleteWorkflowRule();
  const toggleRule = useToggleWorkflowRule();

  const rules = (rulesData as { data?: WorkflowRule[] })?.data || [];
  const logs = (logsData as { data?: Array<{
    id: string;
    rule_id: string;
    rule_name: string;
    entity_type: WorkflowEntityType;
    entity_id: string;
    conditions_matched: boolean;
    execution_time_ms: number;
    error?: string;
    executed_at: string;
    actions_executed?: Array<{ note?: string }>;
  }> })?.data || [];

  const handleDeleteRule = async (id: string) => {
    if (!confirm('Are you sure you want to delete this workflow rule?')) return;
    setActionError('');
    try {
      await deleteRule.mutateAsync(id);
    } catch (error) {
      setActionError(getErrorMessage(error));
    }
  };

  const handleToggleRule = async (id: string) => {
    setActionError('');
    try {
      await toggleRule.mutateAsync(id);
    } catch (error) {
      setActionError(getErrorMessage(error));
    }
  };

  const activeCount = rules.filter((r) => r.is_active).length;

  if (loadingRules && rules.length === 0) {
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
          <h1 className="text-2xl font-bold text-foreground">Workflow Automation</h1>
          <p className="mt-1 text-sm text-muted">
            Create and manage automation rules for issues, problems, changes, and requests
          </p>
        </div>
        {canWrite && <Button onClick={() => setShowCreateModal(true)}>
          <Plus className="h-4 w-4 mr-2" />
          Create Rule
        </Button>}
      </div>

      {paused.length > 0 && (
        <div role="status" className="rounded-lg border border-warning bg-surface p-4 text-sm text-foreground">
          <p className="font-medium">
            {paused.length === 1 ? '1 workflow rule was' : paused.length + ' workflow rules were'} paused by an upgrade
          </p>
          <p className="mt-1 text-secondary">
            Rules now run on live records and can change them. Review each paused rule, then turn on the ones that
            should run.
          </p>
          <p className="mt-1 text-muted">{paused.map((r) => r.name).join(', ')}</p>
        </div>
      )}

      {(actionError || (activeTab === 'rules' ? ruleError : logError)) && <p role="alert" className="text-sm text-error">
        {actionError || getErrorMessage(activeTab === 'rules' ? ruleError : logError)}
      </p>}

      {/* Stats Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-surface rounded-lg shadow p-4">
          <div className="flex items-center">
            <div className="h-10 w-10 rounded-lg bg-primary-subtle flex items-center justify-center">
              <WorkflowIcon className="h-5 w-5 text-primary" />
            </div>
            <div className="ml-4">
              <p className="text-sm text-muted">Total Rules</p>
              <p className="text-2xl font-semibold text-foreground">{rules.length}</p>
            </div>
          </div>
        </div>
        <div className="bg-surface rounded-lg shadow p-4">
          <div className="flex items-center">
            <div className="h-10 w-10 rounded-lg bg-success-subtle flex items-center justify-center">
              <Play className="h-5 w-5 text-success" />
            </div>
            <div className="ml-4">
              <p className="text-sm text-muted">Active Rules</p>
              <p className="text-2xl font-semibold text-foreground">{activeCount}</p>
            </div>
          </div>
        </div>
        <div className="bg-surface rounded-lg shadow p-4">
          <div className="flex items-center">
            <div className="h-10 w-10 rounded-lg bg-info-subtle flex items-center justify-center">
              <Zap className="h-5 w-5 text-info" />
            </div>
            <div className="ml-4">
              <p className="text-sm text-muted">Executions Today</p>
              <p className="text-2xl font-semibold text-foreground">
                {logs.filter((l) => {
                  const today = new Date().toDateString();
                  return new Date(l.executed_at).toDateString() === today;
                }).length}
              </p>
            </div>
          </div>
        </div>
        <div className="bg-surface rounded-lg shadow p-4">
          <div className="flex items-center">
            <div className="h-10 w-10 rounded-lg bg-orange-100 flex items-center justify-center">
              <AlertCircle className="h-5 w-5 text-orange-600" />
            </div>
            <div className="ml-4">
              <p className="text-sm text-muted">Failed Today</p>
              <p className="text-2xl font-semibold text-foreground">
                {logs.filter((l) => {
                  const today = new Date().toDateString();
                  return new Date(l.executed_at).toDateString() === today && l.error;
                }).length}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="border-b border-border">
        <nav className="flex space-x-8">
          <button
            onClick={() => setActiveTab('rules')}
            className={`py-3 px-1 border-b-2 text-sm font-medium ${
              activeTab === 'rules'
                ? 'border-blue-500 text-primary'
                : 'border-transparent text-muted hover:text-secondary hover:border-border-strong'
            }`}
          >
            Workflow Rules
          </button>
          <button
            onClick={() => setActiveTab('logs')}
            className={`py-3 px-1 border-b-2 text-sm font-medium ${
              activeTab === 'logs'
                ? 'border-blue-500 text-primary'
                : 'border-transparent text-muted hover:text-secondary hover:border-border-strong'
            }`}
          >
            Execution Logs
          </button>
        </nav>
      </div>

      {activeTab === 'rules' && (
        <>
          {/* Filters */}
          <div className="bg-surface rounded-lg shadow p-4">
            <div className="flex items-center gap-4">
              <Filter className="h-4 w-4 text-muted" />
              <label className="text-sm font-medium text-secondary">Entity Type:</label>
              <select
                value={entityTypeFilter}
                onChange={(e) => setEntityTypeFilter(e.target.value as WorkflowEntityType | 'all')}
                className="px-3 py-2 border border-border-strong rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="all">All Types</option>
                <option value="issue">Issues</option>
                <option value="problem">Problems</option>
                <option value="change">Changes</option>
                <option value="request">Requests</option>
              </select>
            </div>
          </div>

          {/* Rules List */}
          <div className="space-y-4">
            {rules.length === 0 ? (
              <div className="bg-surface rounded-lg shadow p-12 text-center">
                <WorkflowIcon className="h-12 w-12 text-muted mx-auto mb-4" />
                <h3 className="text-lg font-medium text-foreground mb-2">No Workflow Rules</h3>
                <p className="text-muted mb-4">
                  Create your first automation rule to streamline your processes
                </p>
                {canWrite && <Button onClick={() => setShowCreateModal(true)}>
                  <Plus className="h-4 w-4 mr-2" />
                  Create Rule
                </Button>}
              </div>
            ) : (
              rules.map((rule) => (
                <RuleCard
                  key={rule.id}
                  rule={rule}
                  canWrite={canWrite}
                  isExpanded={expandedRule === rule.id}
                  onToggleExpand={() => setExpandedRule(expandedRule === rule.id ? null : rule.id)}
                  onEdit={() => setEditingRule(rule)}
                  onDelete={() => handleDeleteRule(rule.id)}
                  onToggleActive={() => handleToggleRule(rule.id)}
                />
              ))
            )}
          </div>
        </>
      )}

      {activeTab === 'logs' && (
        <ExecutionLogsPanel logs={logs} isLoading={loadingLogs} />
      )}

      {/* Create/Edit Rule Modal */}
      {(showCreateModal || editingRule) && (
        <WorkflowRuleEditor
          rule={editingRule}
          onClose={() => {
            setShowCreateModal(false);
            setEditingRule(null);
          }}
          onSave={async (data) => {
            if (editingRule) {
              const changed = {
                ...(data.name !== editingRule.name && {name: data.name}),
                ...(data.description !== (editingRule.description ?? '') && {description: data.description}),
                ...(data.isActive !== editingRule.is_active && {isActive: data.isActive}),
                ...(data.executionOrder !== editingRule.execution_order && {executionOrder: data.executionOrder}),
                ...(data.stopOnMatch !== !!editingRule.stop_on_match && {stopOnMatch: data.stopOnMatch}),
                ...(data.runOnRuleChanges !== !!editingRule.run_on_rule_changes && {runOnRuleChanges: data.runOnRuleChanges}),
                ...(JSON.stringify(data.conditions) !== JSON.stringify(editingRule.conditions) && {conditions: data.conditions}),
                ...(JSON.stringify(data.actions) !== JSON.stringify(editingRule.actions) && {actions: data.actions}),
              };
              if (Object.keys(changed).length) await updateRule.mutateAsync({ id: editingRule.id, data: changed });
            } else {
              await createRule.mutateAsync(data);
            }
            setShowCreateModal(false);
            setEditingRule(null);
          }}
          isLoading={createRule.isPending || updateRule.isPending}
        />
      )}
    </div>
  );
}

// Rule Card Component
function RuleCard({
  rule,
  canWrite,
  isExpanded,
  onToggleExpand,
  onEdit,
  onDelete,
  onToggleActive,
}: {
  rule: WorkflowRule;
  canWrite: boolean;
  isExpanded: boolean;
  onToggleExpand: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onToggleActive: () => void;
}) {
  return (
    <div className="bg-surface rounded-lg shadow">
      <div className="p-4 cursor-pointer hover:bg-surface-hover" onClick={onToggleExpand}>
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-4">
            <div
              className={`h-10 w-10 rounded-lg flex items-center justify-center ${
                rule.is_active ? 'bg-success-subtle' : 'bg-surface-hover'
              }`}
            >
              <WorkflowIcon
                className={`h-5 w-5 ${rule.is_active ? 'text-success' : 'text-muted'}`}
              />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-lg font-medium text-foreground">{rule.name}</h3>
                <span
                  className={`px-2 py-0.5 text-xs font-medium rounded ${
                    triggerTypeLabels[rule.trigger_type].color
                  }`}
                >
                  {triggerTypeLabels[rule.trigger_type].label}
                </span>
                {!rule.is_active && (
                  <span className="px-2 py-0.5 text-xs font-medium bg-surface-hover text-secondary rounded">
                    {rule.paused_for_review ? 'Paused for review' : 'Inactive'}
                  </span>
                )}
              </div>
              <p className="text-sm text-muted">
                {entityTypeLabels[rule.entity_type]} - {rule.conditions?.length || 0} conditions,{' '}
                {rule.actions?.length || 0} actions
              </p>
            </div>
          </div>
          <div className="flex items-center space-x-2">
            {canWrite && <Button
              variant="ghost"
              size="sm"
              onClick={(e) => {
                e.stopPropagation();
                onToggleActive();
              }}
              aria-label={(rule.is_active ? 'Deactivate ' : 'Activate ') + rule.name}
              title={rule.is_active ? 'Deactivate' : 'Activate'}
            >
              {rule.is_active ? (
                <Pause className="h-4 w-4 text-orange-500" />
              ) : (
                <Play className="h-4 w-4 text-success" />
              )}
            </Button>}
            {canWrite && <Button
              variant="ghost"
              size="sm"
              onClick={(e) => {
                e.stopPropagation();
                onEdit();
              }}
              aria-label={'Edit ' + rule.name}
            >
              <Edit2 className="h-4 w-4" />
            </Button>}
            {canWrite && <Button
              variant="ghost"
              size="sm"
              onClick={(e) => {
                e.stopPropagation();
                onDelete();
              }}
              aria-label={'Delete ' + rule.name}
            >
              <Trash2 className="h-4 w-4 text-error" />
            </Button>}
            <button type="button" aria-label={'Details for ' + rule.name} aria-expanded={isExpanded} className="p-2"
              onClick={event => {event.stopPropagation(); onToggleExpand();}}>
            {isExpanded ? (
              <ChevronUp className="h-5 w-5 text-muted" />
            ) : (
              <ChevronDown className="h-5 w-5 text-muted" />
            )}
            </button>
          </div>
        </div>
      </div>

      {isExpanded && (
        <div className="border-t border-border p-4">
          {rule.description && <p className="text-sm text-secondary mb-4">{rule.description}</p>}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Conditions */}
            <div>
              <h4 className="text-sm font-medium text-foreground mb-3 flex items-center">
                <Filter className="h-4 w-4 mr-2 text-primary" />
                Conditions (IF)
              </h4>
              {rule.conditions && rule.conditions.length > 0 ? (
                <div className="space-y-2">
                  {rule.conditions.map((condition, idx) => (
                    <div
                      key={idx}
                      className="bg-surface-hover rounded-lg p-3 text-sm flex items-center gap-2"
                    >
                      {idx > 0 && (
                        <span className="text-xs font-medium text-muted">
                          {condition.logical_operator || 'AND'}
                        </span>
                      )}
                      <span className="font-medium text-secondary">{condition.field}</span>
                      <span className="text-muted">{operatorLabels[condition.operator]}</span>
                      <span className="font-medium text-primary">
                        {Array.isArray(condition.value)
                          ? condition.value.join(', ')
                          : String(condition.value)}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-muted">No conditions (always matches)</p>
              )}
            </div>

            {/* Actions */}
            <div>
              <h4 className="text-sm font-medium text-foreground mb-3 flex items-center">
                <Zap className="h-4 w-4 mr-2 text-purple-500" />
                Actions (THEN)
              </h4>
              {rule.actions && rule.actions.length > 0 ? (
                <div className="space-y-2">
                  {[...rule.actions]
                    .sort((a, b) => a.order - b.order)
                    .map((action, idx) => (
                      <div key={idx} className="bg-info-subtle rounded-lg p-3 text-sm">
                        <div className="flex items-center gap-2">
                          <span className="inline-flex items-center justify-center h-5 w-5 rounded-full bg-purple-200 text-info text-xs font-medium">
                            {idx + 1}
                          </span>
                          <span className="font-medium text-secondary">
                            {actionTypeLabels[action.action_type as WorkflowActionType]}
                          </span>
                        </div>
                        {Object.keys(action.parameters).length > 0 && (
                          <div className="mt-1 ml-7 text-xs text-muted">
                            {Object.entries(action.parameters).map(([key, value]) => (
                              <span key={key} className="mr-2">
                                {key}: {String(value)}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                </div>
              ) : (
                <p className="text-sm text-muted">No actions configured</p>
              )}
            </div>
          </div>

          {rule.stop_on_match && (
            <div className="mt-4 flex items-center text-sm text-orange-600">
              <AlertCircle className="h-4 w-4 mr-2" />
              Stops processing subsequent rules when this rule matches
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// Execution Logs Panel
function ExecutionLogsPanel({
  logs,
  isLoading,
}: {
  logs: Array<{
    id: string;
    rule_id: string;
    rule_name: string;
    entity_type: WorkflowEntityType;
    entity_id: string;
    conditions_matched: boolean;
    execution_time_ms: number;
    error?: string;
    executed_at: string;
    actions_executed?: Array<{ note?: string }>;
  }>;
  isLoading: boolean;
}) {
  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (logs.length === 0) {
    return (
      <div className="bg-surface rounded-lg shadow p-12 text-center">
        <History className="h-12 w-12 text-muted mx-auto mb-4" />
        <h3 className="text-lg font-medium text-foreground mb-2">No Execution Logs</h3>
        <p className="text-muted">
          Workflow execution logs will appear here once rules start running
        </p>
      </div>
    );
  }

  return (
    <div className="bg-surface rounded-lg shadow overflow-hidden">
      <table className="min-w-full divide-y divide-border">
        <thead className="bg-surface-hover">
          <tr>
            <th className="px-6 py-3 text-left text-xs font-medium text-muted uppercase">
              Executed At
            </th>
            <th className="px-6 py-3 text-left text-xs font-medium text-muted uppercase">
              Rule
            </th>
            <th className="px-6 py-3 text-left text-xs font-medium text-muted uppercase">
              Entity
            </th>
            <th className="px-6 py-3 text-left text-xs font-medium text-muted uppercase">
              Status
            </th>
            <th className="px-6 py-3 text-left text-xs font-medium text-muted uppercase">
              Duration
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {logs.map((log) => (
            <tr key={log.id} className="hover:bg-surface-hover">
              <td className="px-6 py-4 whitespace-nowrap text-sm text-muted">
                {new Date(log.executed_at).toLocaleString()}
              </td>
              <td className="px-6 py-4 whitespace-nowrap">
                <span className="text-sm font-medium text-foreground">{log.rule_name}</span>
                {log.actions_executed?.filter((a) => a.note).map((a, i) => (
                  <p key={i} className="mt-1 max-w-sm whitespace-normal text-xs text-muted">{a.note}</p>
                ))}
              </td>
              <td className="px-6 py-4 whitespace-nowrap text-sm text-muted">
                {entityTypeLabels[log.entity_type]} #{log.entity_id.slice(0, 8)}
              </td>
              <td className="px-6 py-4 whitespace-nowrap">
                {log.error ? (
                  <div><span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-error-subtle text-error">
                    <XCircle className="h-3 w-3 mr-1" />
                    Failed
                  </span><p className="mt-1 max-w-sm whitespace-normal text-xs text-error">{log.error}</p></div>
                ) : log.conditions_matched ? (
                  <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-success-subtle text-success">
                    <CheckCircle className="h-3 w-3 mr-1" />
                    Executed
                  </span>
                ) : (
                  <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-surface-hover text-foreground">
                    Skipped
                  </span>
                )}
              </td>
              <td className="px-6 py-4 whitespace-nowrap text-sm text-muted">
                {log.execution_time_ms}ms
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
