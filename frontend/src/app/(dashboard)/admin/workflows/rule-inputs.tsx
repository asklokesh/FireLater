'use client';

import { useTranslations } from 'next-intl';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { groupsApi, usersApi } from '@/lib/api';
import type { WorkflowAction, WorkflowActionType, WorkflowEntityType, WorkflowField } from '@/hooks/useApi';

export const control =
  'mt-1 block w-full min-w-0 rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-primary';
export const labelClass = 'block min-w-0 text-sm font-medium text-secondary';
const uuidPattern = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const uuid = new RegExp('^' + uuidPattern + '$');
function editableField(fields: FieldMeta[], key: unknown) {
  return fields.find(
    (f) =>
      f.writable && (f.field === key || f.key === key || (key === 'category' && f.field === 'category_id')),
  );
}

export const readable = (value: string) =>
  value.replace(/_/g, ' ').replace(/^./, (char) => char.toUpperCase());

export interface FieldMeta extends WorkflowField {
  options?: string[];
  destinations?: string[];
  nullable?: boolean;
  writable?: boolean;
  key?: string;
}
export type DraftAction = Omit<WorkflowAction, 'action_type'> & { action_type: WorkflowActionType | '' };

interface FieldProps {
  field: FieldMeta;
  label: string;
  value: string;
  onChange: (value: string) => void;
  destination?: boolean;
}

function DirectoryPicker({
  kind,
  label,
  value,
  onChange,
  optional = false,
}: {
  kind: 'user' | 'group';
  label: string;
  value: string;
  onChange: (value: string) => void;
  optional?: boolean;
}) {
  const t = useTranslations('admin.workflowsRuleInputs');
  const [search, setSearch] = useState('');
  const query = useQuery({
    queryKey: ['workflow', 'directory', kind, search],
    queryFn: () =>
      kind === 'user'
        ? usersApi.list({ limit: 50, search, status: 'active' })
        : groupsApi.list({ limit: 50, search }),
  });
  const entries: { id: string; name: string; email?: string }[] = query.data?.data ?? [];
  if (query.isError) {
    return (
      
      <label className={labelClass}>
        {t('labelId', { label })}
        <input
          className={control}
          value={value}
          pattern={uuidPattern}
          required={!optional}
          onChange={(event) => onChange(event.target.value)}
        />
      </label>
    );
  }
  return (
    
    <div className="grid gap-2 sm:grid-cols-2">
      <label className={labelClass}>
        {t('searchKind', { kind })}
        <input
          type="search"
          className={control}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </label>
      <label className={labelClass}>
        {label}
        <select
          aria-label={label}
          className={control}
          value={value}
          required={!optional}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">{t('chooseKind', { kind })}</option>
          {value && !entries.some((row) => row.id === value) &&  <option value={value}>{value}</option>}
          {entries.map((row) => (
            
            <option key={row.id} value={row.id}>
              {row.name}
              {row.email ? ' · ' + row.email : ''}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

export function FieldValue({ field, label, value, onChange, destination }: FieldProps) {
  const t = useTranslations('admin.workflowsRuleInputs');
  if (field.type === 'user' || field.type === 'group')
    return <DirectoryPicker kind={field.type} {...{ label, value, onChange }} />;
  const options = (destination ? field.destinations : undefined) ?? field.options;
  return (
    
    <label className={labelClass}>
      {label}
      {options ? (
        
        <select
          aria-label={label}
          required
          className={control}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">{t('chooseAValue')}</option>
          {options.map((option) => (
            
            <option key={option} value={option}>
              {readable(option)}
            </option>
          ))}
        </select>
      ) : (
        <input
          required
          className={control}
          value={value}
          pattern={field.type === 'uuid' ? uuidPattern : undefined}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </label>
  );
}

function requiresReason(entity: WorkflowEntityType, status: unknown) {
  return (
    (entity === 'request' && status === 'cancelled') ||
    (entity === 'change' && (status === 'failed' || status === 'rolled_back'))
  );
}

export function ActionParameters({
  action,
  fields,
  entity,
  onChange,
}: {
  action: DraftAction;
  fields: FieldMeta[];
  entity: WorkflowEntityType;
  onChange: (parameters: Record<string, unknown>) => void;
}) {
  const t = useTranslations('admin.workflowsRuleInputs');
  const p = action.parameters;
  const set = (key: string, value: unknown) => onChange({ ...p, [key]: value });
  const text = (key: string) => (typeof p[key] === 'string' ? (p[key] as string) : '');
  const statusReason = (status: unknown) => (
    
    <label className={labelClass}>
      {t('transitionReason')}{requiresReason(entity, status) ? t('required') : ''}
      <input
        className={control}
        maxLength={500}
        required={requiresReason(entity, status)}
        value={text('reason')}
        onChange={(event) => set('reason', event.target.value)}
      />
    </label>
  );
  switch (action.action_type) {
    case 'change_priority':
    case 'change_status': {
      const key = action.action_type === 'change_status' ? 'status' : 'priority';
      const field = fields.find((f) => f.field === key);
      return (
        field && (
          
          <>
            <FieldValue
              field={field}
              destination
              label={t('destinationKey', { key })}
              value={text(key)}
              onChange={(value) => set(key, value)}
            />
            {key === 'status' && statusReason(p.status)}
          </>
        )
      );
    }
    case 'assign_to_user':
    case 'assign_to_group': {
      const user = action.action_type === 'assign_to_user';
      return (
        <DirectoryPicker
          kind={user ? 'user' : 'group'}
          label={user ? t('assignee') : t('assignmentGroup')}
          value={text(user ? 'userId' : 'groupId')}
          onChange={(value) => set(user ? 'userId' : 'groupId', value)}
        />
      );
    }
    case 'set_field': {
      const field = editableField(fields, p.field);
      return (
        
        <>
          <label className={labelClass}>
            {t('fieldToUpdate')}
            <select
              className={control}
              required
              value={field?.field ?? ''}
              onChange={(event) => onChange({ field: event.target.value, value: '' })}
            >
              <option value="">{t('chooseAField')}</option>
              {fields
                .filter((f) => f.writable)
                .map((f) => (
                  
                  <option key={f.field} value={f.field}>
                    {f.label}
                  </option>
                ))}
            </select>
          </label>
          {field?.nullable && (
            
            <label className={labelClass}>
              <input
                type="checkbox"
                checked={p.value === null}
                onChange={(event) => set('value', event.target.checked ? null : '')}
              />{' '}{t('clearThisField')}
            </label>
          )}
          {field && p.value !== null && (
            <FieldValue
              field={field}
              label={t('newValue')}
              destination
              value={String(p.value ?? '')}
              onChange={(value) => set('value', value)}
            />
          )}
          {field?.field === 'status' && statusReason(p.value)}
        </>
      );
    }
    case 'add_comment':
      return (
        
        <>
          <label className={labelClass}>
            {t('commentText')}
            <textarea
              required
              maxLength={5000}
              className={control}
              value={text('content')}
              onChange={(event) => set('content', event.target.value)}
            />
          </label>
          <label className={labelClass}>
            <input
              type="checkbox"
              checked={p.isInternal === true}
              onChange={(event) => set('isInternal', event.target.checked)}
            />{' '}{t('internalNote')}
          </label>
        </>
      );
    case 'send_notification': {
      const recipients = Array.isArray(p.recipientIds)
        ? p.recipientIds.filter((id): id is string => typeof id === 'string')
        : [];
      return (
        
        <>
          <label className={labelClass}>
            {t('notificationMessage')}
            <textarea
              required
              className={control}
              maxLength={5000}
              value={text('message')}
              onChange={(event) => set('message', event.target.value)}
            />
          </label>
          {recipients.map((id, index) => (
            
            <div key={index} className="space-y-1">
              <DirectoryPicker
                kind="user"
                label={t('recipientNumber', { number: index + 1 })}
                value={id}
                onChange={(value) =>
                  set(
                    'recipientIds',
                    recipients.map((old, i) => (i === index ? value : old)),
                  )
                }
              />
              <button
                type="button"
                className="text-sm text-error"
                onClick={() =>
                  set(
                    'recipientIds',
                    recipients.filter((_, i) => i !== index),
                  )
                }
              >
                {t('removeRecipientValue', { value: index + 1 })}
              </button>
            </div>
          ))}
          <button
            type="button"
            className="text-sm font-medium text-primary"
            disabled={recipients.length >= 100}
            onClick={() => set('recipientIds', [...recipients, ''])}
          >
            {t('addRecipient')}
          </button>
        </>
      );
    }
    case 'escalate':
      return (
        
        <label className={labelClass}>
          {t('escalationLevelOptional')}
          <input
            type="number"
            step="1"
            min="1"
            max="2147483647"
            className={control}
            value={p.escalationLevel === undefined ? '' : String(p.escalationLevel)}
            onChange={(event) =>
              onChange(event.target.value ? { escalationLevel: Number(event.target.value) } : {})
            }
          />
        </label>
      );
    default:
      return null;
  }
}

export function completeAction(action: DraftAction, fields: FieldMeta[], entity: WorkflowEntityType) {
  const p = action.parameters;
  const present = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
  const reason = (status: unknown) => !requiresReason(entity, status) || present(p.reason);
  const validValue = (field: FieldMeta | undefined, value: unknown): boolean => {
    if (!field) return false;
    if (value === null) return !!field.nullable;
    if (typeof value !== 'string' || !value.trim()) return false;
    const choices = field.destinations ?? field.options;
    if (choices) return choices.includes(value);
    return !['uuid', 'user', 'group'].includes(field.type) || uuid.test(value);
  };
  switch (action.action_type) {
    case 'change_priority':
      return validValue(
        fields.find((f) => f.field === 'priority'),
        p.priority,
      );
    case 'change_status':
      return (
        validValue(
          fields.find((f) => f.field === 'status'),
          p.status,
        ) && reason(p.status)
      );
    case 'set_field': {
      const field = editableField(fields, p.field);
      return validValue(field, p.value) && (field?.field !== 'status' || reason(p.value));
    }
    case 'assign_to_user':
      return uuid.test(String(p.userId));
    case 'assign_to_group':
      return uuid.test(String(p.groupId));
    case 'send_notification':
      return (
        present(p.message) &&
        Array.isArray(p.recipientIds) &&
        p.recipientIds.length > 0 &&
        p.recipientIds.every((id) => uuid.test(String(id))) &&
        new Set(p.recipientIds).size === p.recipientIds.length
      );
    case 'add_comment':
      return present(p.content);
    case 'escalate':
      return (
        p.escalationLevel === undefined ||
        (Number.isInteger(p.escalationLevel) &&
          Number(p.escalationLevel) > 0 &&
          Number(p.escalationLevel) <= 2147483647)
      );
    default:
      return false;
  }
}
