'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { getErrorMessage, requestsApi, type MyTask } from '@/lib/api';
import { useAuthStore, usePermission } from '@/stores/auth';

function Assignee({ task, onAssign, busy }: { task: MyTask; onAssign: (userId: string) => void; busy: boolean }) {
  const [open, setOpen] = useState(false);
  const people = useQuery({
    queryKey: ['task-assignees', task.id],
    queryFn: () => requestsApi.taskAssignees(task.id),
    enabled: open,
  });
  if (!open) return <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Reassign</Button>;
  return (
    <select aria-label={`Assign ${task.name}`} value="" disabled={busy} onChange={(e) => onAssign(e.target.value)}
      className="rounded-lg border border-border-strong bg-surface px-2 py-1 text-sm">
      <option value="" disabled>{people.isLoading ? 'Loading…' : 'Choose a person'}</option>
      {(people.data?.data ?? []).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
    </select>
  );
}

export default function MyTasksPage() {
  const client = useQueryClient();
  const userId = useAuthStore((state) => state.user?.id);
  const canWork = usePermission('requests:update');
  const tasks = useQuery({ queryKey: ['requests', 'my-tasks', userId], queryFn: requestsApi.getMyTasks });
  const act = useMutation({
    mutationFn: (change: { id: string; action: 'start' | 'complete' | 'assign'; assignedTo?: string }) => {
      if (change.action === 'assign') return requestsApi.assignTask(change.id, change.assignedTo!);
      return change.action === 'start' ? requestsApi.startTask(change.id) : requestsApi.completeTask(change.id);
    },
    onSettled: () => client.invalidateQueries({ queryKey: ['requests'] }),
  });
  const rows = tasks.data?.data ?? [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">My tasks</h1>
        <p className="mt-1 text-sm text-muted">Fulfillment tasks assigned to you, or waiting in your groups.</p>
      </div>
      {act.isError && <p role="alert" className="text-sm text-error">{getErrorMessage(act.error)}</p>}
      {tasks.isLoading ? <p>Loading tasks…</p>
        : tasks.isError ? <p role="alert" className="text-error">{getErrorMessage(tasks.error)}</p>
          : rows.length === 0 ? <p className="rounded-lg bg-surface p-8 text-center text-muted shadow">No open tasks.</p>
            : (
              <ul className="divide-y divide-border rounded-lg bg-surface shadow">
                {rows.map((task) => (
                  <li key={task.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                    <div className="min-w-0">
                      <p className="font-medium text-foreground">{task.name}</p>
                      <p className="text-sm text-muted">
                        <Link href={`/requests/${task.request_id}`} className="text-primary">{task.request_number}</Link>
                        {[task.catalog_item_name, task.requested_for_name && `for ${task.requested_for_name}`, task.group_name]
                          .filter(Boolean).map((part) => ` · ${part}`)}
                      </p>
                      <p className="text-xs text-muted">
                        {task.status === 'in_progress' ? 'In progress' : 'Open'}
                        {` · ${task.assigned_to_name ?? 'Unassigned'}`}
                        {task.due_date && ` · due ${new Date(task.due_date).toLocaleDateString()}`}
                      </p>
                    </div>
                    {canWork && (
                      <div className="flex flex-wrap items-center gap-2">
                        {task.assigned_to !== userId && userId && (
                          <Button size="sm" variant="outline" disabled={act.isPending}
                            onClick={() => act.mutate({ id: task.id, action: 'assign', assignedTo: userId })}>Assign to me</Button>
                        )}
                        <Assignee task={task} busy={act.isPending}
                          onAssign={(assignedTo) => act.mutate({ id: task.id, action: 'assign', assignedTo })} />
                        {task.status === 'open' && (
                          <Button size="sm" variant="outline" disabled={act.isPending}
                            onClick={() => act.mutate({ id: task.id, action: 'start' })}>Start</Button>
                        )}
                        <Button size="sm" disabled={act.isPending}
                          onClick={() => act.mutate({ id: task.id, action: 'complete' })}>Complete</Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
    </div>
  );
}
