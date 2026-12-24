'use client';

import { FormEvent, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowLeft, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { catalogApi, getErrorMessage, groupsApi, usersApi, type CatalogPlan } from '@/lib/api';

type Operator = 'equals' | 'not_equals' | 'contains' | 'greater_than' | 'greater_or_equal' | 'less_than' | 'less_or_equal';
interface StepForm {
  uid: string; name: string; approverType: 'user' | 'group' | 'manager'; approverUserId: string; approverGroupId: string;
  mode: 'any' | 'all'; when: '' | 'field' | 'cost'; field: string; operator: Operator; value: string;
}
interface TaskForm {
  key: string; name: string; description: string; groupId: string; dueOffsetDays: string; required: boolean; dependsOn: string[];
}
interface Option { id: string; name: string }

const operators: Record<Operator, string> = {
  equals: 'is', not_equals: 'is not', contains: 'contains', greater_than: 'is more than',
  greater_or_equal: 'is at least', less_than: 'is less than', less_or_equal: 'is at most',
};
const numeric: Operator[] = ['greater_than', 'greater_or_equal', 'less_than', 'less_or_equal'];
const select = 'mt-1.5 block w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm text-foreground';
const labelClass = 'block text-sm font-medium text-secondary';
const newKey = () => Math.random().toString(36).slice(2, 10);

const emptyStep = (): StepForm => ({ uid: newKey(), name: '', approverType: 'manager', approverUserId: '', approverGroupId: '',
  mode: 'any', when: '', field: '', operator: 'equals', value: '' });

function stepsOf(item: CatalogPlan): StepForm[] {
  if (!item.approval_required) return [];
  if (!item.approval_steps?.length) {
    return item.approval_group_id
      ? [{ ...emptyStep(), name: 'Approval', approverType: 'group', approverGroupId: item.approval_group_id }] : [];
  }
  return item.approval_steps.map((step) => ({
    ...emptyStep(), name: step.name, approverType: step.approver_type, approverUserId: step.approver_user_id ?? '',
    approverGroupId: step.approver_group_id ?? '', mode: step.mode, when: step.condition?.source ?? '',
    field: step.condition?.field ?? '', operator: (step.condition?.operator as Operator) ?? 'equals',
    value: step.condition ? String(step.condition.value) : '',
  }));
}

function toPayload(steps: StepForm[], tasks: TaskForm[], fallbackGroupId: string) {
  return {
    approvalRequired: steps.length > 0,
    fallbackGroupId: fallbackGroupId || null,
    approvalSteps: steps.map((step) => ({
      name: step.name.trim(), approverType: step.approverType, mode: step.mode,
      approverUserId: step.approverType === 'user' ? step.approverUserId || null : null,
      approverGroupId: step.approverType === 'group' ? step.approverGroupId || null : null,
      condition: step.when ? {
        source: step.when, ...(step.when === 'field' ? { field: step.field } : {}), operator: step.operator,
        value: step.when === 'cost' || numeric.includes(step.operator) ? Number(step.value) : step.value,
      } : null,
    })),
    tasks: tasks.map((task) => ({
      key: task.key, name: task.name.trim(), description: task.description || null, groupId: task.groupId,
      dueOffsetDays: task.dueOffsetDays === '' ? null : Number(task.dueOffsetDays), required: task.required,
      dependsOn: task.dependsOn.filter((key) => tasks.some((t) => t.key === key)),
    })),
  };
}

function Builder({ item, groups, users }: { item: CatalogPlan; groups: Option[]; users: Option[] }) {
  const client = useQueryClient();
  const [steps, setSteps] = useState<StepForm[]>(() => stepsOf(item));
  const [tasks, setTasks] = useState<TaskForm[]>(() => (item.tasks ?? []).map((task) => ({
    key: task.task_key, name: task.name, description: task.description ?? '', groupId: task.group_id ?? '',
    dueOffsetDays: task.due_offset_days == null ? '' : String(task.due_offset_days), required: task.required,
    dependsOn: task.depends_on ?? [],
  })));
  const [fallback, setFallback] = useState(item.fallback_group_id ?? '');
  const [status, setStatus] = useState<{ error?: string; saved?: boolean; busy?: boolean }>({});
  const fields = item.form_schema?.fields ?? [];

  const editStep = (uid: string, change: Partial<StepForm>) => {
    setStatus({});
    setSteps((all) => all.map((step) => (step.uid === uid ? { ...step, ...change } : step)));
  };
  const editTask = (key: string, change: Partial<TaskForm>) => {
    setStatus({});
    setTasks((all) => all.map((task) => (task.key === key ? { ...task, ...change } : task)));
  };
  const move = (index: number, by: number) => setSteps((all) => {
    const next = [...all];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    return next;
  });

  async function save(event: FormEvent) {
    event.preventDefault();
    setStatus({ busy: true });
    try {
      await catalogApi.savePlan(item.id, toPayload(steps, tasks, fallback));
      await client.invalidateQueries({ queryKey: ['catalog'] });
      setStatus({ saved: true });
    } catch (error) {
      setStatus({ error: getErrorMessage(error) });
    }
  }

  const options = (list: Option[]) => list.map((o) => <option key={o.id} value={o.id}>{o.name}</option>);

  return (
    <form onSubmit={save} className="space-y-6">
      <section aria-labelledby="steps-heading" className="space-y-4 rounded-lg bg-surface p-6 shadow">
        <div>
          <h2 id="steps-heading" className="text-lg font-semibold text-foreground">Approval steps</h2>
          <p className="text-sm text-muted">Steps run in order. Without any step the item needs no approval.</p>
        </div>
        {steps.map((step, index) => (
          <fieldset key={step.uid} className="space-y-3 rounded-lg border border-border p-4">
            <legend className="px-1 text-sm font-medium text-foreground">Step {index + 1}</legend>
            <div className="grid gap-3 md:grid-cols-2">
              <Input label="Step name" required maxLength={255} value={step.name}
                onChange={(e) => editStep(step.uid, { name: e.target.value })} />
              <label className={labelClass}>Approver
                <select className={select} value={step.approverType}
                  onChange={(e) => editStep(step.uid, { approverType: e.target.value as StepForm['approverType'] })}>
                  <option value="manager">Requester&apos;s manager</option>
                  <option value="user">A person</option>
                  <option value="group">A group</option>
                </select>
              </label>
              {step.approverType === 'user' && (
                <label className={labelClass}>Person
                  <select className={select} required value={step.approverUserId}
                    onChange={(e) => editStep(step.uid, { approverUserId: e.target.value })}>
                    <option value="">Choose a person</option>{options(users)}
                  </select>
                </label>
              )}
              {step.approverType === 'group' && (
                <>
                  <label className={labelClass}>Group
                    <select className={select} required value={step.approverGroupId}
                      onChange={(e) => editStep(step.uid, { approverGroupId: e.target.value })}>
                      <option value="">Choose a group</option>{options(groups)}
                    </select>
                  </label>
                  <label className={labelClass}>Approvals needed
                    <select className={select} value={step.mode}
                      onChange={(e) => editStep(step.uid, { mode: e.target.value as StepForm['mode'] })}>
                      <option value="any">Any one member</option>
                      <option value="all">All members</option>
                    </select>
                  </label>
                </>
              )}
              <label className={labelClass}>Ask only when
                <select className={select} value={step.when}
                  onChange={(e) => editStep(step.uid, { when: e.target.value as StepForm['when'] })}>
                  <option value="">Always</option>
                  <option value="cost">The item cost</option>
                  <option value="field" disabled={!fields.length}>A form answer</option>
                </select>
              </label>
              {step.when === 'field' && (
                <label className={labelClass}>Form field
                  <select className={select} required value={step.field}
                    onChange={(e) => editStep(step.uid, { field: e.target.value })}>
                    <option value="">Choose a field</option>
                    {fields.map((f) => <option key={f.name} value={f.name}>{f.label}</option>)}
                  </select>
                </label>
              )}
              {step.when && (
                <>
                  <label className={labelClass}>Comparison
                    <select className={select} value={step.operator}
                      onChange={(e) => editStep(step.uid, { operator: e.target.value as Operator })}>
                      {(Object.keys(operators) as Operator[]).map((op) => <option key={op} value={op}>{operators[op]}</option>)}
                    </select>
                  </label>
                  <Input label="Value" required value={step.value}
                    type={step.when === 'cost' || numeric.includes(step.operator) ? 'number' : 'text'} step="any"
                    onChange={(e) => editStep(step.uid, { value: e.target.value })} />
                </>
              )}
            </div>
            <div className="flex gap-2">
              <Button type="button" size="sm" variant="ghost" disabled={index === 0} aria-label={`Move step ${index + 1} up`}
                onClick={() => move(index, -1)}><ArrowUp size={16} /></Button>
              <Button type="button" size="sm" variant="ghost" disabled={index === steps.length - 1}
                aria-label={`Move step ${index + 1} down`} onClick={() => move(index, 1)}><ArrowDown size={16} /></Button>
              <Button type="button" size="sm" variant="ghost" aria-label={`Remove step ${index + 1}`}
                onClick={() => setSteps((all) => all.filter((s) => s.uid !== step.uid))}><Trash2 size={16} /></Button>
            </div>
          </fieldset>
        ))}
        <Button type="button" variant="outline" onClick={() => setSteps((all) => [...all, emptyStep()])}>
          <Plus size={16} /> Add approval step
        </Button>
        <label className={labelClass}>Fallback group when an approver cannot be found
          <select className={select} value={fallback} onChange={(e) => setFallback(e.target.value)}>
            <option value="">Use the workspace setting</option>{options(groups)}
          </select>
        </label>
      </section>

      <section aria-labelledby="tasks-heading" className="space-y-4 rounded-lg bg-surface p-6 shadow">
        <div>
          <h2 id="tasks-heading" className="text-lg font-semibold text-foreground">Fulfillment tasks</h2>
          <p className="text-sm text-muted">
            Tasks are created after the last approval. Tasks that do not wait for each other run in parallel.
          </p>
        </div>
        {tasks.map((task, index) => (
          <fieldset key={task.key} className="space-y-3 rounded-lg border border-border p-4">
            <legend className="px-1 text-sm font-medium text-foreground">Task {index + 1}</legend>
            <div className="grid gap-3 md:grid-cols-3">
              <Input label="Task name" required maxLength={255} value={task.name}
                onChange={(e) => editTask(task.key, { name: e.target.value })} />
              <label className={labelClass}>Task group
                <select className={select} required value={task.groupId}
                  onChange={(e) => editTask(task.key, { groupId: e.target.value })}>
                  <option value="">Choose a group</option>{options(groups)}
                </select>
              </label>
              <Input label="Due after (days)" type="number" min={0} max={365} value={task.dueOffsetDays}
                onChange={(e) => editTask(task.key, { dueOffsetDays: e.target.value })} />
            </div>
            {tasks.length > 1 && (
              <div className="flex flex-wrap items-center gap-3 text-sm text-secondary">
                <span>Waits for:</span>
                {tasks.filter((t) => t.key !== task.key).map((other) => (
                  <label key={other.key} className="flex items-center gap-1">
                    <input type="checkbox" checked={task.dependsOn.includes(other.key)}
                      onChange={(e) => editTask(task.key, { dependsOn: e.target.checked
                        ? [...task.dependsOn, other.key] : task.dependsOn.filter((k) => k !== other.key) })} />
                    {other.name || `Task ${tasks.indexOf(other) + 1}`}
                  </label>
                ))}
              </div>
            )}
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-2 text-sm text-secondary">
                <input type="checkbox" checked={task.required}
                  onChange={(e) => editTask(task.key, { required: e.target.checked })} />
                Required to complete the request
              </label>
              <Button type="button" size="sm" variant="ghost" aria-label={`Remove task ${index + 1}`}
                onClick={() => setTasks((all) => all.filter((t) => t.key !== task.key))}><Trash2 size={16} /></Button>
            </div>
          </fieldset>
        ))}
        <Button type="button" variant="outline" onClick={() => setTasks((all) => [...all,
          { key: newKey(), name: '', description: '', groupId: '', dueOffsetDays: '', required: true, dependsOn: [] }])}>
          <Plus size={16} /> Add task
        </Button>
      </section>

      {status.error && <p role="alert" className="text-sm text-error">{status.error}</p>}
      {status.saved && <p role="status" className="text-sm text-success">Saved. Requests already submitted keep their old plan.</p>}
      <Button type="submit" isLoading={status.busy}>Save approvals and tasks</Button>
    </form>
  );
}

export default function CatalogBuilderPage() {
  const id = String(useParams().id);
  const item = useQuery({ queryKey: ['catalog', 'plan', id], queryFn: () => catalogApi.getPlan(id), gcTime: 0 });
  const groups = useQuery({ queryKey: ['groups', 'builder'], queryFn: () => groupsApi.list({ limit: 100 }) });
  const users = useQuery({ queryKey: ['users', 'builder'], queryFn: () => usersApi.list({ limit: 100 }) });
  const error = item.error || groups.error || users.error;

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <Link href={`/catalog/${id}`} className="inline-flex items-center gap-2 text-sm font-medium text-primary">
        <ArrowLeft size={16} /> Back to item
      </Link>
      <h1 className="text-2xl font-bold text-foreground">
        {item.data ? `Approvals and tasks: ${item.data.name}` : 'Approvals and tasks'}
      </h1>
      {error ? <p role="alert" className="text-error">{getErrorMessage(error)}</p>
        : item.data && groups.data && users.data
          ? <Builder item={item.data} groups={groups.data.data ?? []} users={users.data.data ?? []} />
          : <p>Loading…</p>}
    </div>
  );
}
