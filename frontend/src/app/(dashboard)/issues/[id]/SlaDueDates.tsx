import { useLocale, useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';
import type { Issue } from '@/hooks/useApi';

function formatDue(iso: string, timeZone: string | null, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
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

function formatRemaining(minutes: number, businessHours: boolean, t: Translator): string {
  const total = Math.abs(minutes);
  const hours = Math.floor(total / 60);
  const amount = hours > 0 ? `${hours}h ${total % 60}m` : `${total}m`;
  const kind = businessHours ? 'business' : 'other';
  return minutes < 0 ? t('overdueBy', { amount, kind }) : t('timeLeft', { amount, kind });
}

/** Response and resolution due times, in the time zone of the SLA calendar. */
export function SlaDueDates({ issue }: { issue: Issue }) {
  const t = useTranslations('issues.detailSlaDueDates');
  const locale = useLocale();
  const { sla } = issue;
  const targets = [
    {
      label: t('responseDue'),
      due: issue.response_due_at,
      remaining: sla?.responseRemainingMinutes,
      businessHours: sla?.responseBusinessHours ?? false,
    },
    {
      label: t('resolutionDue'),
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
              {businessHours && t('businessHours')}
            </dt>
            <dd className="mt-1 text-sm text-foreground">
              {formatDue(due, businessHours ? (sla?.timezone ?? null) : null, locale)}
            </dd>
            {remaining !== undefined && remaining !== null && (
              
              <dd className={`text-xs ${remaining < 0 ? 'text-error' : 'text-muted'}`}>
                {formatRemaining(remaining, businessHours, t)}
                {sla?.paused && t('clockPaused')}
              </dd>
            )}
          </div>
        ) : null
      )}
    </>
  );
}
