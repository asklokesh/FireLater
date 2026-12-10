/**
 * Business calendars and their holidays. Edits affect new issues only: each
 * issue carries a copy of the calendar it was raised under (see sla-clock.ts).
 */
import { pool } from '../config/database.js';
import { tenantService } from './tenant.js';
import { logger } from '../utils/logger.js';
import { ConflictError, NotFoundError } from '../utils/errors.js';
import type { WorkingWindow } from '../utils/businessTime.js';

export interface SlaCalendarHoliday {
  id: string;
  calendar_id: string;
  /** YYYY-MM-DD */
  date: string;
  name: string;
}

export interface SlaCalendar {
  id: string;
  name: string;
  timezone: string;
  working_windows: WorkingWindow[];
  is_default: boolean;
  created_at: string;
  updated_at: string;
  holidays: SlaCalendarHoliday[];
}

export interface SlaCalendarInput {
  name: string;
  timezone: string;
  workingWindows: WorkingWindow[];
  isDefault?: boolean;
}

// A DATE read as a JS Date would shift with the server's time zone.
const HOLIDAY_COLUMNS = `id, calendar_id, to_char(date, 'YYYY-MM-DD') AS date, name`;

async function listCalendars(tenantSlug: string): Promise<SlaCalendar[]> {
  const schema = tenantService.getSchemaName(tenantSlug);
  const calendars = await pool.query(`SELECT * FROM ${schema}.sla_calendars ORDER BY name, created_at`);
  const holidays = await pool.query(
    `SELECT ${HOLIDAY_COLUMNS} FROM ${schema}.sla_calendar_holidays ORDER BY sla_calendar_holidays.date`
  );
  return calendars.rows.map((c) => ({
    ...c,
    holidays: holidays.rows.filter((h) => h.calendar_id === c.id),
  }));
}

async function getCalendar(tenantSlug: string, id: string): Promise<SlaCalendar> {
  const schema = tenantService.getSchemaName(tenantSlug);
  const calendar = await pool.query(`SELECT * FROM ${schema}.sla_calendars WHERE id = $1`, [id]);
  if (!calendar.rows[0]) throw new NotFoundError('SLA calendar', id);
  const holidays = await pool.query(
    `SELECT ${HOLIDAY_COLUMNS} FROM ${schema}.sla_calendar_holidays
     WHERE calendar_id = $1 ORDER BY sla_calendar_holidays.date`,
    [id]
  );
  return { ...calendar.rows[0], holidays: holidays.rows };
}

/** Insert or update; keeps at most one default calendar. */
async function saveCalendar(
  tenantSlug: string,
  id: string | null,
  data: Partial<SlaCalendarInput>
): Promise<SlaCalendar> {
  const schema = tenantService.getSchemaName(tenantSlug);
  const columns: Array<[string, unknown]> = [];
  if (data.name !== undefined) columns.push(['name', data.name]);
  if (data.timezone !== undefined) columns.push(['timezone', data.timezone]);
  if (data.workingWindows !== undefined) columns.push(['working_windows', JSON.stringify(data.workingWindows)]);
  if (data.isDefault !== undefined) columns.push(['is_default', data.isDefault]);

  const client = await pool.connect();
  let savedId: string;
  try {
    await client.query('BEGIN');
    if (data.isDefault) {
      await client.query(`UPDATE ${schema}.sla_calendars SET is_default = false WHERE is_default`);
    }

    const values = columns.map(([, value]) => value);
    const result = id === null
      ? await client.query(
          `INSERT INTO ${schema}.sla_calendars (${columns.map(([c]) => c).join(', ')})
           VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
          values
        )
      : await client.query(
          `UPDATE ${schema}.sla_calendars
           SET ${[...columns.map(([c], i) => `${c} = $${i + 1}`), 'updated_at = NOW()'].join(', ')}
           WHERE id = $${columns.length + 1} RETURNING id`,
          [...values, id]
        );
    if (!result.rows[0]) throw new NotFoundError('SLA calendar', id ?? undefined);
    savedId = result.rows[0].id;
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  logger.info({ tenantSlug, calendarId: savedId }, 'SLA calendar saved');
  return getCalendar(tenantSlug, savedId);
}

async function deleteCalendar(tenantSlug: string, id: string): Promise<void> {
  const schema = tenantService.getSchemaName(tenantSlug);

  // Removing it from a policy silently would turn that policy into 24x7.
  const used = await pool.query(`SELECT name FROM ${schema}.sla_policies WHERE calendar_id = $1`, [id]);
  if (used.rows.length > 0) {
    throw new ConflictError(
      `Calendar is used by SLA policies: ${used.rows.map((r) => r.name).join(', ')}`
    );
  }

  const result = await pool.query(`DELETE FROM ${schema}.sla_calendars WHERE id = $1`, [id]);
  if (!result.rowCount) throw new NotFoundError('SLA calendar', id);
  await pool.query(`DELETE FROM ${schema}.sla_calendar_holidays WHERE calendar_id = $1`, [id]);
  logger.info({ tenantSlug, calendarId: id }, 'SLA calendar deleted');
}

function rejectDuplicateDate(error: unknown): never {
  if ((error as { code?: string }).code === '23505') {
    throw new ConflictError('The calendar already has a holiday on that date');
  }
  throw error;
}

async function addHoliday(
  tenantSlug: string,
  calendarId: string,
  data: { date: string; name: string }
): Promise<SlaCalendarHoliday> {
  const schema = tenantService.getSchemaName(tenantSlug);
  await getCalendar(tenantSlug, calendarId);
  try {
    const result = await pool.query(
      `INSERT INTO ${schema}.sla_calendar_holidays (calendar_id, date, name)
       VALUES ($1, $2, $3) RETURNING ${HOLIDAY_COLUMNS}`,
      [calendarId, data.date, data.name]
    );
    return result.rows[0];
  } catch (error) {
    return rejectDuplicateDate(error);
  }
}

async function updateHoliday(
  tenantSlug: string,
  calendarId: string,
  holidayId: string,
  data: { date?: string; name?: string }
): Promise<SlaCalendarHoliday> {
  const schema = tenantService.getSchemaName(tenantSlug);
  try {
    const result = await pool.query(
      `UPDATE ${schema}.sla_calendar_holidays
       SET date = COALESCE($3, date), name = COALESCE($4, name)
       WHERE id = $1 AND calendar_id = $2 RETURNING ${HOLIDAY_COLUMNS}`,
      [holidayId, calendarId, data.date ?? null, data.name ?? null]
    );
    if (!result.rows[0]) throw new NotFoundError('Holiday', holidayId);
    return result.rows[0];
  } catch (error) {
    return rejectDuplicateDate(error);
  }
}

async function deleteHoliday(tenantSlug: string, calendarId: string, holidayId: string): Promise<void> {
  const schema = tenantService.getSchemaName(tenantSlug);
  const result = await pool.query(
    `DELETE FROM ${schema}.sla_calendar_holidays WHERE id = $1 AND calendar_id = $2`,
    [holidayId, calendarId]
  );
  if (!result.rowCount) throw new NotFoundError('Holiday', holidayId);
}

export const slaCalendarService = {
  listCalendars,
  getCalendar,
  createCalendar: (tenantSlug: string, data: SlaCalendarInput) => saveCalendar(tenantSlug, null, data),
  updateCalendar: (tenantSlug: string, id: string, data: Partial<SlaCalendarInput>) =>
    saveCalendar(tenantSlug, id, data),
  deleteCalendar,
  addHoliday,
  updateHoliday,
  deleteHoliday,
};
