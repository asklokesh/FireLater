'use client';

import { useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import { useMemo, useEffect, useRef, useState, type FormEvent } from 'react';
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
const makeEvents = (t: Translator) => ({
  on_create: t('onCreate'),
  on_update: t('onUpdate'),
  on_status_change: t('onStatusChange'),
  on_assignment: t('onAssignment'),
});
const supportedActions = new Set([
  'set_field',
  'assign_to_user',
  'assign_to_group',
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
  const t = useTranslations('admin.workflowsRuleEditor');
  const events = useMemo(() => makeEvents(t), [t]);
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
            {rule ? t('editWorkflowRule') : t('createWorkflowRule')}
          </h2>
        </header>
        <div className="space-y-6 p-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className={labelClass}>
              {t('ruleName')}
              <input
                type="text"
                required
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className={control}
                placeholder={t('eGAutoAssignCriticalIssues')}
              />
            </label>
            <label className={labelClass}>
              {t('description')}
              <input
                type="text"
                maxLength={500}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className={control}
                placeholder={t('briefDescription')}
              />
            </label>
            <label className={labelClass}>
              {t('entityType')}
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
              {t('trigger')}
              <select
                value={trigger}
                disabled={!!rule}
                className={control}
                onChange={(e) => setTrigger(e.target.value as WorkflowTriggerType)}
              >
                {!(trigger in events) &&  <option value={trigger}>{t('legacyValueTrigger', { value: readable(trigger) })}</option>}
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
              {t('createARuleWithARecord')}
            </p>
          )}
          {(fieldQuery.isError || actionQuery.isError) && (
            
            <div role="alert" className="text-sm text-error">
              {t('workflowOptionsCouldNotBeLoaded')}{' '}
              <button
                type="button"
                className="underline"
                onClick={() => {
                  fieldQuery.refetch();
                  actionQuery.refetch();
                }}
              >
                {t('retry')}
              </button>
            </div>
          )}
          <section aria-label={t('conditions')}>
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="font-semibold">{t('conditionsIf')}</h3>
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
                {t('addCondition')}
              </Button>
            </div>
            {!conditions.length && (
              
              <p className="rounded-lg bg-surface-hover p-3 text-sm text-muted">
                {t('thisRuleMatchesAllValueRecords', { value: readable(entity).toLowerCase() })}
              </p>
            )}
            <div className="space-y-2">
              {conditions.map((condition, index) => {
                const field = fields.find((item) => item.field === condition.field);
                const operators = [...comparisons, ...(field?.type === 'text' ? textComparisons : [])];
                if (!operators.includes(condition.operator)) operators.push(condition.operator);
                return (
                  
                  <fieldset key={index} className="rounded-lg border border-border p-3">
                    <legend className="px-1 text-sm font-medium">{t('conditionValue', { value: index + 1 })}</legend>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {index > 0 && (
                        
                        <label className={labelClass}>
                          {t('combineWithPreviousCondition')}
                          <select
                            className={control}
                            value={condition.logical_operator ?? 'AND'}
                            onChange={(e) =>
                              changeCondition(index, { logical_operator: e.target.value as 'AND' | 'OR' })
                            }
                          >
                            <option>{t('and')}</option>
                            <option>{t('or')}</option>
                          </select>
                        </label>
                      )}
                      <label className={labelClass}>
                        {t('conditionField')}
                        <select
                          aria-label={t('conditionField')}
                          className={control}
                          required
                          value={field?.field ?? ''}
                          onChange={(e) =>
                            changeCondition(index, { field: e.target.value, operator: 'equals', value: '' })
                          }
                        >
                          <option value="">{t('chooseAField')}</option>
                          {fields.map((f) => (
                            
                            <option key={f.field} value={f.field}>
                              {f.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className={labelClass}>
                        {t('comparison')}
                        <select
                          aria-label={t('comparison')}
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
                            {t('matchingValues')}{field.options ? '' : t('onePerLine')}
                            {field.options ? (
                              
                              <select
                                aria-label={t('matchingValues')}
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
                            label={t('comparisonValue')}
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
                      {t('removeConditionValue', { value: index + 1 })}
                    </button>
                  </fieldset>
                );
              })}
            </div>
          </section>
          <section aria-label={t('actions')}>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="font-semibold">{t('actionsThen')}</h3>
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
                {t('addAction')}
              </Button>
            </div>
            {!actions.length && (
              
              <p className="rounded-lg bg-surface-hover p-3 text-sm text-muted">
                {t('addAnActionToRunWhen')}
              </p>
            )}
            <div className="space-y-3">
              {actions.map((action, index) => (
                
                <fieldset key={index} className="space-y-3 rounded-lg border border-border p-3">
                  <legend className="px-1 text-sm font-medium">{t('actionValue', { value: index + 1 })}</legend>
                  <label className={labelClass}>
                    {t('actionType')}
                    <select
                      aria-label={t('actionType')}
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
                      <option value="">{t('chooseAnAction')}</option>
                      {action.action_type && !available.some((a) => a.action_type === action.action_type) && (
                        
                        <option disabled value={action.action_type}>
                          {t('valueUnavailable', { value: readable(action.action_type) })}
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
                      aria-label={t('moveActionUp', { number: index + 1 })}
                      disabled={index === 0}
                      onClick={() => move(index, -1)}
                    >
                      <ArrowUp size={14} />
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={t('moveActionDown', { number: index + 1 })}
                      disabled={index === actions.length - 1}
                      onClick={() => move(index, 1)}
                    >
                      <ArrowDown size={14} />
                    </Button>
                    <button
                      type="button"
                      className="ms-auto inline-flex items-center gap-1 text-sm text-error"
                      onClick={() => setActions((previous) => previous.filter((_, i) => i !== index))}
                    >
                      <Trash2 size={14} />
                      {t('removeActionValue', { value: index + 1 })}
                    </button>
                  </div>
                </fieldset>
              ))}
            </div>
          </section>
          <label className={labelClass}>
            {t('executionOrder')}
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
              <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />{' '}{t('enableThisRule')}
            </label>
            <label className={labelClass}>
              <input type="checkbox" checked={stopOnMatch} onChange={(e) => setStop(e.target.checked)} />{' '}{t('stopProcessingSubsequentRulesWhenThis')}
            </label>
          </div>
          {error && (
            
            <p role="alert" className="text-sm text-error">
              {error}
            </p>
          )}
        </div>
        <footer className="sticky bottom-0 flex justify-end gap-2 border-t border-border bg-surface px-5 py-3">
          <Button type="button" variant="outline" disabled={isLoading} onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button type="submit" disabled={isLoading || !valid}>
            {isLoading ? t('saving') : rule ? t('updateRule') : t('createRule')}
          </Button>
        </footer>
      </form>
    </dialog>
  );
}
