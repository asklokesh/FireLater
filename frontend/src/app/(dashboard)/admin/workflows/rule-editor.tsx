'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { getErrorMessage } from '@/lib/errorMessages';
import {
  useWorkflowActions,
  useWorkflowFields,
  type WorkflowAction,
  type WorkflowActionMeta,
  type WorkflowCondition,
  type WorkflowConditionOperator,
  type WorkflowEntityType,
  type WorkflowRule,
  type WorkflowTriggerType,
} from '@/hooks/useApi';
import {
  ActionParameters,
  completeAction,
  control,
  FieldValue,
  labelClass,
  readable,
  type DraftAction,
  type FieldMeta,
} from './rule-inputs';

const entities: WorkflowEntityType[] = ['issue', 'problem', 'change', 'request'];
const events = {
  on_create: 'On Create',
  on_update: 'On Update',
  on_status_change: 'On Status Change',
  on_assignment: 'On Assignment',
  scheduled: 'Scheduled (checked every minute)',
};
/** Triggers that a change made by another rule can set off. */
const reactive = ['on_update', 'on_status_change', 'on_assignment'];
const supportedActions = new Set([
  'set_field',
  'assign_to_user',
  'assign_to_group',
  'assign_within_group',
  'change_status',
  'change_priority',
  'add_comment',
  'send_notification',
  'escalate',
]);
const comparisons: WorkflowConditionOperator[] = [
  'equals',
  'not_equals',
  'is_empty',
  'is_not_empty',
  'in_list',
  'not_in_list',
];
const textComparisons: WorkflowConditionOperator[] = ['contains', 'not_contains', 'starts_with', 'ends_with'];
const emptyOperator = (op: string) => op === 'is_empty' || op === 'is_not_empty';
const listOperator = (op: string) => op === 'in_list' || op === 'not_in_list';

function completeCondition(condition: WorkflowCondition, fields: FieldMeta[]) {
  const field = fields.find((candidate) => candidate.field === condition.field);
  if (!field) return false;
  if (emptyOperator(condition.operator)) return true;
  const values = Array.isArray(condition.value)
    ? condition.value.map((value) => value.trim()).filter(Boolean)
    : [String(condition.value)];
  return (
    values.length > 0 &&
    values.every((value) => value.trim() && (!field.options || field.options.includes(value)))
  );
}

export interface RuleData {
  name: string;
  description: string;
  entityType: WorkflowEntityType;
  triggerType: WorkflowTriggerType;
  isActive: boolean;
  executionOrder: number;
  stopOnMatch: boolean;
  runOnRuleChanges: boolean;
  conditions: WorkflowCondition[];
  actions: WorkflowAction[];
}

export function WorkflowRuleEditor({
  rule,
  onClose,
  onSave,
  isLoading,
}: {
  rule: WorkflowRule | null;
  onClose: () => void;
  onSave: (rule: RuleData) => Promise<void>;
  isLoading: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (typeof dialog.current?.showModal === 'function') dialog.current.showModal();
    else dialog.current?.setAttribute('open', '');
  }, []);
  const [name, setName] = useState(rule?.name ?? '');
  const [description, setDescription] = useState(rule?.description ?? '');
  const [entity, setEntity] = useState<WorkflowEntityType>(rule?.entity_type ?? 'issue');
  const [trigger, setTrigger] = useState<WorkflowTriggerType>(rule?.trigger_type ?? 'on_create');
  const [active, setActive] = useState(rule?.is_active ?? true);
  const [executionOrder, setOrder] = useState(String(rule?.execution_order ?? 100));
  const [stopOnMatch, setStop] = useState(rule?.stop_on_match ?? false);
  const [runOnRuleChanges, setChained] = useState(rule?.run_on_rule_changes ?? false);
  const [conditions, setConditions] = useState<WorkflowCondition[]>(rule?.conditions ?? []);
  const [actions, setActions] = useState<DraftAction[]>(() =>
    [...(rule?.actions ?? [])].sort((a, b) => a.order - b.order),
  );
  const [error, setError] = useState('');
  const fieldQuery = useWorkflowFields(entity);
  const actionQuery = useWorkflowActions(entity);
  const fields: FieldMeta[] = fieldQuery.data?.data ?? [];
  const available: WorkflowActionMeta[] = (actionQuery.data?.data ?? []).filter((a: WorkflowActionMeta) =>
    supportedActions.has(a.action_type),
  );

  function changeCondition(index: number, patch: Partial<WorkflowCondition>) {
    setConditions((previous) =>
      previous.map((current, i) => (i === index ? { ...current, ...patch } : current)),
    );
  }
  function changeAction(index: number, patch: Partial<DraftAction>) {
    setActions((previous) =>
      previous.map((current, i) => (i === index ? { ...current, ...patch } : current)),
    );
  }
  function move(index: number, offset: number) {
    setActions((previous) => {
      const copy = [...previous];
      [copy[index], copy[index + offset]] = [copy[index + offset], copy[index]];
      return copy;
    });
  }
  const valid =
    name.trim() &&
    trigger in events &&
    executionOrder !== '' &&
    Number.isInteger(Number(executionOrder)) &&
    Number(executionOrder) >= 0 &&
    actions.length > 0 &&
    actions.every(
      (action) =>
        available.some((option) => option.action_type === action.action_type) &&
        completeAction(action, fields, entity),
    ) &&
    conditions.every((condition) => completeCondition(condition, fields));
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid || isLoading) return;
    setError('');
    try {
      await onSave({
        name: name.trim(),
        description: description.trim(),
        entityType: entity,
        triggerType: trigger,
        isActive: active,
        executionOrder: Number(executionOrder),
        stopOnMatch,
        runOnRuleChanges: reactive.includes(trigger) && runOnRuleChanges,
        conditions: conditions.map((condition) => ({
          ...condition,
          value: Array.isArray(condition.value)
            ? condition.value.map((v) => v.trim()).filter(Boolean)
            : condition.value,
        })),
        actions: actions.map((action, order) => ({
          ...action,
          action_type: action.action_type as WorkflowAction['action_type'],
          order,
        })),
      });
    } catch (failure) {
      setError(getErrorMessage(failure));
    }
  }
  return (
    <dialog
      ref={dialog}
      aria-labelledby="workflow-editor-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!isLoading) onClose();
      }}
      className="m-auto max-h-[94dvh] w-[min(46rem,96vw)] overflow-y-auto rounded-xl border border-border bg-surface p-0 text-foreground shadow-xl backdrop:bg-black/55"
    >
      <form onSubmit={submit}>
        <header className="border-b border-border px-5 py-4">
          <h2 id="workflow-editor-title" className="text-lg font-semibold">
            {rule ? 'Edit Workflow Rule' : 'Create Workflow Rule'}
          </h2>
        </header>
        <div className="space-y-6 p-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className={labelClass}>
              Rule Name *
              <input
                type="text"
                required
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className={control}
                placeholder="e.g., Auto-assign critical issues"
              />
            </label>
            <label className={labelClass}>
              Description
              <input
                type="text"
                maxLength={500}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className={control}
                placeholder="Brief description..."
              />
            </label>
            <label className={labelClass}>
              Entity Type *
              <select
                value={entity}
                disabled={!!rule}
                className={control}
                onChange={(e) => setEntity(e.target.value as WorkflowEntityType)}
              >
                {entities.map((type) => (
                  <option key={type} value={type}>
                    {readable(type)}s
                  </option>
                ))}
              </select>
            </label>
            <label className={labelClass}>
              Trigger *
              <select
                value={trigger}
                disabled={!!rule}
                className={control}
                onChange={(e) => setTrigger(e.target.value as WorkflowTriggerType)}
              >
                {!(trigger in events) && <option value={trigger}>Legacy {readable(trigger)} trigger</option>}
                {Object.entries(events).map(([key, text]) => (
                  <option key={key} value={key}>
                    {text}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {!(trigger in events) && (
            <p role="alert" className="text-sm text-error">
              Create a rule with a record event to replace this legacy trigger.
            </p>
          )}
          {trigger === 'scheduled' && (
            <p className="text-sm text-muted">
              Runs on open records that match. Each record is handled once, and again only after it has stopped
              matching or the rule has been edited.
            </p>
          )}
          {(fieldQuery.isError || actionQuery.isError) && (
            <div role="alert" className="text-sm text-error">
              Workflow options could not be loaded.{' '}
              <button
                type="button"
                className="underline"
                onClick={() => {
                  fieldQuery.refetch();
                  actionQuery.refetch();
                }}
              >
                Retry
              </button>
            </div>
          )}
          <section aria-label="Conditions">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="font-semibold">Conditions (IF)</h3>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!fields.length}
                onClick={() =>
                  setConditions((previous) => [
                    ...previous,
                    { field: fields[0].field, operator: 'equals', value: '', logical_operator: 'AND' },
                  ])
                }
              >
                <Plus size={14} />
                Add Condition
              </Button>
            </div>
            {!conditions.length && (
              <p className="rounded-lg bg-surface-hover p-3 text-sm text-muted">
                This rule matches all {readable(entity).toLowerCase()} records for the selected event.
              </p>
            )}
            <div className="space-y-2">
              {conditions.map((condition, index) => {
                const field = fields.find((item) => item.field === condition.field);
                const operators = [...comparisons, ...(field?.type === 'text' ? textComparisons : [])];
                if (!operators.includes(condition.operator)) operators.push(condition.operator);
                return (
                  <fieldset key={index} className="rounded-lg border border-border p-3">
                    <legend className="px-1 text-sm font-medium">Condition {index + 1}</legend>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {index > 0 && (
                        <label className={labelClass}>
                          Combine with previous condition
                          <select
                            className={control}
                            value={condition.logical_operator ?? 'AND'}
                            onChange={(e) =>
                              changeCondition(index, { logical_operator: e.target.value as 'AND' | 'OR' })
                            }
                          >
                            <option>AND</option>
                            <option>OR</option>
                          </select>
                        </label>
                      )}
                      <label className={labelClass}>
                        Condition field
                        <select
                          aria-label="Condition field"
                          className={control}
                          required
                          value={field?.field ?? ''}
                          onChange={(e) =>
                            changeCondition(index, { field: e.target.value, operator: 'equals', value: '' })
                          }
                        >
                          <option value="">Choose a field</option>
                          {fields.map((f) => (
                            <option key={f.field} value={f.field}>
                              {f.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className={labelClass}>
                        Comparison
                        <select
                          aria-label="Comparison"
                          className={control}
                          value={condition.operator}
                          onChange={(e) => {
                            const operator = e.target.value as WorkflowConditionOperator;
                            changeCondition(index, { operator, value: listOperator(operator) ? [] : '' });
                          }}
                        >
                          {operators.map((op) => (
                            <option key={op} value={op}>
                              {readable(op)}
                            </option>
                          ))}
                        </select>
                      </label>
                      {field &&
                        !emptyOperator(condition.operator) &&
                        (listOperator(condition.operator) ? (
                          <label className={labelClass}>
                            Matching values{field.options ? '' : ' (one per line)'}
                            {field.options ? (
                              <select
                                aria-label="Matching values"
                                multiple
                                required
                                className={control}
                                value={
                                  Array.isArray(condition.value) ? condition.value : [String(condition.value)]
                                }
                                onChange={(e) =>
                                  changeCondition(index, {
                                    value: Array.from(e.target.selectedOptions, (option) => option.value),
                                  })
                                }
                              >
                                {field.options.map((option) => (
                                  <option key={option} value={option}>
                                    {readable(option)}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <textarea
                                required
                                className={control}
                                value={
                                  Array.isArray(condition.value)
                                    ? condition.value.join('\n')
                                    : String(condition.value)
                                }
                                onChange={(e) =>
                                  changeCondition(index, { value: e.target.value.split('\n') })
                                }
                              />
                            )}
                          </label>
                        ) : (
                          <FieldValue
                            field={field}
                            label="Comparison value"
                            value={String(condition.value)}
                            onChange={(value) => changeCondition(index, { value })}
                          />
                        ))}
                    </div>
                    <button
                      type="button"
                      className="mt-3 text-sm text-error"
                      onClick={() => setConditions((previous) => previous.filter((_, i) => index !== i))}
                    >
                      Remove condition {index + 1}
                    </button>
                  </fieldset>
                );
              })}
            </div>
          </section>
          <section aria-label="Actions">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="font-semibold">Actions (THEN)</h3>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!available.length}
                onClick={() =>
                  setActions((previous) => [
                    ...previous,
                    { action_type: '', parameters: {}, order: previous.length },
                  ])
                }
              >
                <Plus size={14} />
                Add Action
              </Button>
            </div>
            {!actions.length && (
              <p className="rounded-lg bg-surface-hover p-3 text-sm text-muted">
                Add an action to run when the rule matches.
              </p>
            )}
            <div className="space-y-3">
              {actions.map((action, index) => (
                <fieldset key={index} className="space-y-3 rounded-lg border border-border p-3">
                  <legend className="px-1 text-sm font-medium">Action {index + 1}</legend>
                  <label className={labelClass}>
                    Action type
                    <select
                      aria-label="Action type"
                      required
                      className={control}
                      value={action.action_type}
                      onChange={(e) =>
                        changeAction(index, {
                          action_type: e.target.value as DraftAction['action_type'],
                          parameters: {},
                        })
                      }
                    >
                      <option value="">Choose an action</option>
                      {action.action_type && !available.some((a) => a.action_type === action.action_type) && (
                        <option disabled value={action.action_type}>
                          {readable(action.action_type)} (unavailable)
                        </option>
                      )}
                      {available.map((a) => (
                        <option key={a.action_type} value={a.action_type}>
                          {a.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {available.some((a) => a.action_type === action.action_type) && (
                    <ActionParameters
                      {...{ action, fields, entity }}
                      onChange={(parameters) => changeAction(index, { parameters })}
                    />
                  )}
                  <div className="flex items-center gap-3">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={'Move action ' + (index + 1) + ' up'}
                      disabled={index === 0}
                      onClick={() => move(index, -1)}
                    >
                      <ArrowUp size={14} />
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={'Move action ' + (index + 1) + ' down'}
                      disabled={index === actions.length - 1}
                      onClick={() => move(index, 1)}
                    >
                      <ArrowDown size={14} />
                    </Button>
                    <button
                      type="button"
                      className="ml-auto inline-flex items-center gap-1 text-sm text-error"
                      onClick={() => setActions((previous) => previous.filter((_, i) => i !== index))}
                    >
                      <Trash2 size={14} />
                      Remove action {index + 1}
                    </button>
                  </div>
                </fieldset>
              ))}
            </div>
          </section>
          <label className={labelClass}>
            Execution order
            <input
              className={control}
              type="number"
              step={1}
              min={0}
              required
              value={executionOrder}
              onChange={(e) => setOrder(e.target.value)}
            />
          </label>
          <div className="space-y-2">
            <label className={labelClass}>
              <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Enable
              this rule
            </label>
            <label className={labelClass}>
              <input type="checkbox" checked={stopOnMatch} onChange={(e) => setStop(e.target.checked)} /> Stop
              processing subsequent rules when this rule matches
            </label>
            {reactive.includes(trigger) && (
              <label className={labelClass}>
                <input type="checkbox" checked={runOnRuleChanges} onChange={(e) => setChained(e.target.checked)} /> Also
                run on changes made by other rules (stops after 3 in a row)
              </label>
            )}
          </div>
          {error && (
            <p role="alert" className="text-sm text-error">
              {error}
            </p>
          )}
        </div>
        <footer className="sticky bottom-0 flex justify-end gap-2 border-t border-border bg-surface px-5 py-3">
          <Button type="button" variant="outline" disabled={isLoading} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={isLoading || !valid}>
            {isLoading ? 'Saving…' : rule ? 'Update Rule' : 'Create Rule'}
          </Button>
        </footer>
      </form>
    </dialog>
  );
}
