import type { Issue } from '@/hooks/useApi';

function formatDue(iso: string, timeZone: string | null): string {
  return new Intl.DateTimeFormat('en-US', {
    // Without a calendar the viewer's own time zone is used.
    timeZone: timeZone ?? undefined,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(iso));
}

function formatRemaining(minutes: number, businessHours: boolean): string {
  const total = Math.abs(minutes);
  const hours = Math.floor(total / 60);
  const amount = hours > 0 ? `${hours}h ${total % 60}m` : `${total}m`;
  const unit = businessHours ? 'business time' : 'time';
  return minutes < 0 ? `Overdue by ${amount} of ${unit}` : `${amount} of ${unit} left`;
}

/** Response and resolution due times, in the time zone of the SLA calendar. */
export function SlaDueDates({ issue }: { issue: Issue }) {
  const { sla } = issue;
  const targets = [
    {
      label: 'Response Due',
      due: issue.response_due_at,
      remaining: sla?.responseRemainingMinutes,
      businessHours: sla?.responseBusinessHours ?? false,
    },
    {
      label: 'Resolution Due',
      due: issue.resolution_due_at,
      remaining: sla?.resolutionRemainingMinutes,
      businessHours: sla?.resolutionBusinessHours ?? false,
    },
  ];

  return (
    <>
      {targets.map(({ label, due, remaining, businessHours }) =>
        due ? (
          <div key={label}>
            <dt className="text-sm font-medium text-muted">
              {label}
              {businessHours && ' (business hours)'}
            </dt>
            <dd className="mt-1 text-sm text-foreground">
              {formatDue(due, businessHours ? (sla?.timezone ?? null) : null)}
            </dd>
            {remaining !== undefined && remaining !== null && (
              <dd className={`text-xs ${remaining < 0 ? 'text-red-600' : 'text-muted'}`}>
                {formatRemaining(remaining, businessHours)}
                {sla?.paused && ' (clock paused)'}
              </dd>
            )}
          </div>
        ) : null
      )}
    </>
  );
}
