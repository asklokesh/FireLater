'use client';

import { useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';
import { useMemo } from 'react';

export type Rotation = 'daily' | 'weekly' | 'bi_weekly' | 'custom';
export type RotationSettings = {
  timezone: string;
  rotation_type: Rotation;
  rotation_length: number;
  rotation_enabled: boolean;
  handoff_time: string;
  handoff_day: number;
};
export const defaultRotation: RotationSettings = {
  timezone: 'UTC',
  rotation_type: 'weekly',
  rotation_length: 1,
  rotation_enabled: true,
  handoff_time: '09:00',
  handoff_day: 1,
};
export const makeRotationLabels = (t: Translator): Record<Rotation, string> => ({
  daily: t('daily'),
  weekly: t('weekly'),
  bi_weekly: t('everyTwoWeeks'),
  custom: t('custom'),
});
export const scheduleField =
  'mt-1 w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm';
const zones = Intl.supportedValuesOf('timeZone');
const makeDays = (t: Translator) => [t('sunday'), t('monday'), t('tuesday'), t('wednesday'), t('thursday'), t('friday'), t('saturday')];

export function rotationPayload(fields: RotationSettings) {
  return {
    timezone: fields.timezone,
    rotationType: fields.rotation_type,
    rotationLength: fields.rotation_length,
    rotationEnabled: fields.rotation_enabled,
    handoffTime: fields.handoff_time,
    handoffDay: fields.handoff_day,
  };
}

export function RotationFields({
  value,
  change,
}: {
  value: RotationSettings;
  change: (patch: Partial<RotationSettings>) => void;
}) {
  const t = useTranslations('shared.oncallScheduleFields');
  const days = useMemo(() => makeDays(t), [t]);
  const zoneOptions = [...new Set(['UTC', value.timezone, ...zones])];
  return (
    
    <>
      <label className="col-span-full flex items-start gap-2 text-sm font-medium">
        <input
          className="mt-1"
          type="checkbox"
          checked={value.rotation_enabled}
          onChange={(e) => change({ rotation_enabled: e.target.checked })}
        />
        <span>
          {t('repeatRotationAutomatically')}
          <small className="mt-1 block font-normal text-muted">
            {t('afterTheFirstBookedPrimaryShift')}
          </small>
        </span>
      </label>
      <label className="text-sm font-medium">
        {t('timezone')}
        <select
          className={scheduleField}
          value={value.timezone}
          onChange={(e) => change({ timezone: e.target.value })}
        >
          {zoneOptions.map((zone) => (
            
            <option key={zone}>{zone}</option>
          ))}
        </select>
      </label>
      <label className="text-sm font-medium">
        {t('rotationType')}
        <select
          className={scheduleField}
          value={value.rotation_type}
          onChange={(e) => change({ rotation_type: e.target.value as Rotation })}
        >
          {Object.entries(makeRotationLabels(t)).map(([type, label]) => (
            
            <option value={type} key={type}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="text-sm font-medium">
        {t('rotationLength')}
        <input
          className={scheduleField}
          type="number"
          required
          min={1}
          max={52}
          value={value.rotation_length || ''}
          onChange={(e) => change({ rotation_length: Number(e.target.value) })}
        />
        <small className="block mt-1 text-muted">
          {value.rotation_type === 'weekly'
            ? t('weeksPerMember')
            : value.rotation_type === 'bi_weekly'
              ? t('twoWeekPeriodsPerMember')
              : t('daysPerMember')}
        </small>
      </label>
      <label className="text-sm font-medium">
        {t('handoffTime')}
        <input
          className={scheduleField}
          type="time"
          required
          value={value.handoff_time}
          onChange={(e) => change({ handoff_time: e.target.value })}
        />
      </label>
      {['weekly', 'bi_weekly'].includes(value.rotation_type) && (
        
        <label className="text-sm font-medium">
          {t('handoffDay')}
          <select
            className={scheduleField}
            value={value.handoff_day}
            onChange={(e) => change({ handoff_day: Number(e.target.value) })}
          >
            {days.map((day, i) => (
              
              <option key={day} value={i}>
                {day}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}
