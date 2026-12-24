import type { RequestProgress, ProgressState } from '@/lib/api';

const stateStyles: Record<ProgressState, { dot: string; label: string }> = {
  completed: { dot: 'bg-success', label: 'Completed' },
  current: { dot: 'bg-primary', label: 'Current' },
  upcoming: { dot: 'bg-border-strong', label: 'Upcoming' },
  skipped: { dot: 'bg-border-strong', label: 'Skipped' },
  rejected: { dot: 'bg-error', label: 'Rejected' },
  cancelled: { dot: 'bg-error', label: 'Cancelled' },
};

function Entry({ state, title, children }: { state: ProgressState; title: string; children?: React.ReactNode }) {
  const style = stateStyles[state];
  return (
    <li className="flex gap-3" aria-current={state === 'current' ? 'step' : undefined}>
      <span aria-hidden="true" className={`mt-1.5 h-3 w-3 flex-shrink-0 rounded-full ${style.dot}`} />
      <div className="min-w-0 flex-1">
        <p className={`text-sm ${state === 'current' ? 'font-medium text-primary' : 'text-foreground'}`}>
          {title} <span className="text-xs text-muted">· {style.label}</span>
        </p>
        {children}
      </div>
    </li>
  );
}

/** Completed, current and upcoming approval steps, then the fulfillment tasks. */
export function RequestProgressTimeline({ progress }: { progress: RequestProgress }) {
  return (
    <div className="space-y-4">
      {progress.steps.length > 0 && (
        <ol aria-label="Approval steps" className="space-y-3">
          {progress.steps.map((step) => (
            <Entry key={step.stepNumber} state={step.state} title={`${step.stepNumber}. ${step.name}`}>
              <p className="text-xs text-muted">
                {[step.approver, step.mode === 'all' && 'everyone must approve', step.fallback && 'sent to the fallback group']
                  .filter(Boolean).join(' · ')}
              </p>
              {step.skipReason && <p className="text-xs text-muted">{step.skipReason}</p>}
              {step.approvals.map((approval, index) => (
                <p key={index} className="text-xs text-secondary">
                  {approval.approver_name || approval.approver_group_name}
                  {': '}
                  {approval.status === 'delegated' ? `delegated to ${approval.delegated_to_name}` : approval.status}
                </p>
              ))}
            </Entry>
          ))}
        </ol>
      )}
      {progress.tasks.length > 0 && (
        <div>
          <h4 className="mb-2 text-sm font-medium text-foreground">Fulfillment tasks</h4>
          <ol aria-label="Fulfillment tasks" className="space-y-3">
            {progress.tasks.map((task) => (
              <Entry key={task.task_key} state={task.state} title={task.name}>
                <p className="text-xs text-muted">
                  {[task.group_name, task.assigned_to_name, task.due_date && `due ${new Date(task.due_date).toLocaleDateString()}`,
                    !task.required && 'optional'].filter(Boolean).join(' · ')}
                </p>
              </Entry>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
