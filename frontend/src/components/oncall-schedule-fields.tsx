'use client';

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
export const rotationLabels: Record<Rotation, string> = {
  daily: 'Daily',
  weekly: 'Weekly',
  bi_weekly: 'Every two weeks',
  custom: 'Custom',
};
export const scheduleField =
  'mt-1 w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm';
const zones = Intl.supportedValuesOf('timeZone');
const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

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
          Repeat rotation automatically
          <small className="mt-1 block font-normal text-muted">
            After the first booked primary shift, coverage passes to the next rotation member at each handoff.
          </small>
        </span>
      </label>
      <label className="text-sm font-medium">
        Timezone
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
        Rotation Type
        <select
          className={scheduleField}
          value={value.rotation_type}
          onChange={(e) => change({ rotation_type: e.target.value as Rotation })}
        >
          {Object.entries(rotationLabels).map(([type, label]) => (
            <option value={type} key={type}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="text-sm font-medium">
        Rotation length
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
            ? 'Weeks per member'
            : value.rotation_type === 'bi_weekly'
              ? 'Two-week periods per member'
              : 'Days per member'}
        </small>
      </label>
      <label className="text-sm font-medium">
        Handoff Time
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
          Handoff Day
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
