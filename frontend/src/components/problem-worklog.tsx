'use client';

import { useState, type FormEvent } from 'react';
import { useAddProblemWorklog, useProblemWorklogs } from '@/hooks/useApi';
import { getErrorMessage } from '@/lib/errorMessages';
import { plainField } from '@/lib/rich-text';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

const workTypes = ['Analysis', 'Investigation', 'Documentation', 'Testing', 'Implementation', 'Other'];

interface WorkEntry {
  id: string;
  time_spent: number;
  work_type: string;
  user_name: string | null;
  description: string | null;
  created_at: string;
}

export function ProblemWorklog({problemId, canWrite}: { problemId: string; canWrite: boolean }) {
  const query = useProblemWorklogs(problemId);
  const save = useAddProblemWorklog();
  const [minutes, setMinutes] = useState('');
  const [workType, setWorkType] = useState('analysis');
  const [description, setDescription] = useState('');
  const [notice, setNotice] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    const timeSpent = Number(minutes);
    if (!canWrite || save.isPending || !Number.isInteger(timeSpent) || timeSpent < 1 || timeSpent > 1440 || !description.trim()) return;
    setNotice('');
    try {
      await save.mutateAsync({id: problemId, timeSpent, workType, description: description.trim()});
      setMinutes('');
      setDescription('');
      setNotice('Work entry saved.');
    } catch {
      // The mutation exposes the error below the form and retains the draft.
    }
  }

  const entries: WorkEntry[] = query.data ?? [];
  return (
    <section aria-label="Problem work log" className="space-y-5">
      {canWrite && (
        <form onSubmit={submit} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Input label="Time spent (minutes)" type="number" step="1" min="1" max="1440" required
              value={minutes} onChange={event => setMinutes(event.target.value)} />
            <label className="text-sm font-medium text-foreground">
              Work type
              <select value={workType} onChange={event => setWorkType(event.target.value)}
                className="mt-1 block w-full rounded-lg border border-border-strong bg-surface p-2 text-sm text-foreground">
                {workTypes.map(type => <option key={type} value={type.toLowerCase()}>{type}</option>)}
              </select>
            </label>
          </div>
          <label className="block text-sm font-medium text-foreground">
            Work performed
            <textarea required maxLength={1000} rows={3} value={description}
              onChange={event => setDescription(event.target.value)}
              className="mt-1 block w-full rounded-lg border border-border-strong bg-surface p-2 text-sm text-foreground" />
          </label>
          <Button type="submit" size="sm" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Log work'}</Button>
          {save.error && <p role="alert" className="text-sm text-error">{getErrorMessage(save.error)}</p>}
          {notice && <p role="status" className="text-sm text-success">{notice}</p>}
        </form>
      )}
      {query.isLoading && <p role="status" className="text-sm text-muted">Loading work entries…</p>}
      {query.isError && (
        <div role="alert" className="flex items-center gap-3 text-sm text-error">
          {getErrorMessage(query.error)}
          <Button size="sm" variant="outline" onClick={() => query.refetch()}>Retry</Button>
        </div>
      )}
      {query.isSuccess && (entries.length === 0 ? (
        <p className="text-sm text-muted">No time logged yet.</p>
      ) : (
        <div>
          <h3 className="text-sm font-semibold text-foreground">
            {entries.reduce((total, entry) => total + entry.time_spent, 0)} minutes logged
          </h3>
          <ol aria-label="Work entries" className="divide-y divide-border">
            {entries.map(entry => (
              <li key={entry.id} className="py-3">
                <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
                  <strong>{entry.time_spent} min</strong>
                  <span className="capitalize">{entry.work_type}</span>
                  <span className="text-muted">{entry.user_name || 'Workspace member'}</span>
                  <time className="text-xs text-muted" dateTime={entry.created_at}>{new Date(entry.created_at).toLocaleString()}</time>
                </div>
                <p className="mt-1 whitespace-pre-wrap break-words text-sm text-secondary">
                  {plainField(entry.description?.replace(/<br\s*\/?\s*>/gi, '\n'))}
                </p>
              </li>
            ))}
          </ol>
        </div>
      ))}
    </section>
  );
}
