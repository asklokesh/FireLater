import { isArchive, unpackImport, type Supplemental } from './archive.js';
import { BadRequestError } from '../../utils/errors.js';
import { genericCSVParser } from './parsers/generic-csv.js';
import { serviceNowParser } from './parsers/servicenow.js';
import { sanitizeMarkdown } from '../../utils/contentSanitization.js';
import type { FieldMapping, SourceSystem } from './types.js';
import { vendorRecords, vendorFields, vendorValues } from './parsers/vendor-export.js';

export type ImportSource = SourceSystem;
export type ImportEntity = 'incident' | 'request' | 'change';
export const nativeType = { incident: 'issue', request: 'request', change: 'change' } as const;
export const nativeTable = {
  incident: 'issues',
  request: 'service_requests',
  change: 'change_requests',
} as const;
export const nativeModule = { incident: 'issues', request: 'requests', change: 'changes' } as const;
export interface ImportRow {
  row: number;
  externalId: string;
  title: string;
  description: string;
  priority: string;
  status: string;
  createdAt: string | null;
  requester: string;
  assignee: string;
  change?: {
    type: string;
    risk: string;
    implementation: string;
    rollback: string;
    start: string | null;
    end: string | null;
  };
}
export type RowError = { row: number; message: string };
const columns = {
  external_id: ['external_id', 'id', 'number', 'sys_id', 'ticket_number'],
  title: ['title', 'short_description', 'summary'],
  description: ['description', 'notes'],
  priority: ['priority'],
  status: ['status', 'state'],
  created_at: ['created_at', 'opened_at', 'sys_created_on'],
  requester_email: ['requester_email', 'requested_for_email', 'reporter_email'],
  assigned_to_email: ['assigned_to_email'],
  change_type: ['change_type', 'type', 'change class'],
  risk_level: ['risk_level', 'risk', 'risk level'],
  implementation_plan: ['implementation_plan', 'implementation plan'],
  rollback_plan: ['rollback_plan', 'backout_plan', 'backout plan'],
  planned_start: ['planned_start', 'start_date', 'scheduled start date'],
  planned_end: ['planned_end', 'end_date', 'scheduled end date'],
} as const;
const priorities: Record<string, string> = {
  '1': 'critical',
  '2': 'high',
  '3': 'medium',
  '4': 'low',
  '5': 'low',
  critical: 'critical',
  high: 'high',
  medium: 'medium',
  low: 'low',
};
const statuses = {
  change: [
    'draft',
    'submitted',
    'review',
    'approved',
    'rejected',
    'scheduled',
    'implementing',
    'completed',
    'failed',
    'rolled_back',
    'closed',
    'cancelled',
  ],
  incident: ['new', 'assigned', 'in_progress', 'pending', 'resolved', 'closed', 'cancelled'],
  request: ['submitted', 'approved', 'rejected', 'in_progress', 'completed', 'cancelled'],
};
const externalStates: Record<ImportEntity, Record<string, string>> = {
  change: {
    '-5': 'draft',
    '-4': 'review',
    '-3': 'review',
    '-2': 'scheduled',
    '-1': 'implementing',
    '0': 'review',
    '3': 'closed',
    '4': 'cancelled',
  },
  incident: {
    '1': 'new',
    '2': 'in_progress',
    '3': 'pending',
    '6': 'resolved',
    '7': 'closed',
    '8': 'cancelled',
  },
  request: { '1': 'submitted', '2': 'in_progress', '3': 'completed', '4': 'cancelled', '7': 'cancelled' },
};

function cell(value: unknown): string {
  if (value != null && typeof value === 'object' && 'value' in value) return cell(value.value);
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
}
export async function prepareImport(
  file: Buffer,
  source: ImportSource,
  entity: ImportEntity,
  mappings: FieldMapping[],
) {
  const archive = isArchive(file) ? await unpackImport(file, source, entity) : undefined;
  file = archive?.records ?? file;
  if (!file.length || file.length > 2 * 1024 * 1024)
    throw new BadRequestError('Upload a nonempty file of up to 2 MiB.');
  let records: unknown[];
  const vendor = source === 'jira' || source === 'bmc_remedy' ? source : undefined;
  try {
    if (vendor) records = vendorRecords(file, vendor);
    else {
      const parsed =
        source === 'servicenow'
          ? await serviceNowParser.parse(file, entity)
          : await genericCSVParser.parseCSV(file, entity);
      if (parsed.errors.length) throw new Error('Invalid export');
      records = parsed.records.map((record) => record.data);
    }
  } catch {
    throw new BadRequestError('The file could not be read. Check its format and encoding.');
  }
  if (!records.length || records.length > 5000)
    throw new BadRequestError('Use a well-formed file containing between 1 and 5,000 records.');
  const errors: RowError[] = [];
  const rows: ImportRow[] = [];
  const used = new Set<string>();
  const recordIds = new Set<string>();
  records.forEach((record, index) => {
    const row = index + 1;
    try {
      const native = vendor ? vendorFields(record, vendor, entity) : undefined;
      const raw = native?.original ?? (record as Record<string, unknown>);
      const read = (object: Record<string, unknown>) =>
        new Map(Object.entries(object).map(([k, v]) => [k.toLowerCase(), cell(v)]));
      const data = read(native?.defaults ?? raw);
      const sourceValues = native && mappings.length ? read(raw) : data;
      const values = Object.fromEntries(
        Object.entries(columns).map(([target, aliases]) => [
          target,
          aliases.map((a) => data.get(a)).find(Boolean) || '',
        ]),
      );
      for (const m of mappings) {
        const field = m.sourceField.toLowerCase();
        const value = sourceValues.get(field) ?? data.get(field) ?? '';
        if (m.required && !value) throw Error('Missing required field ' + m.sourceField);
        values[m.targetField] =
          m.transformation === 'uppercase'
            ? value.toUpperCase()
            : m.transformation === 'lowercase'
              ? value.toLowerCase()
              : value;
      }
      if (vendor) vendorValues(values, vendor, entity);
      const externalId = values.external_id,
        title = values.title;
      if (!externalId || externalId.length > 255)
        throw Error('An external ID of 1–255 characters is required.');
      recordIds.add(externalId);
      if (!title || title.length > 500) throw Error('A title of 1–500 characters is required.');
      if (used.has(externalId)) throw Error('Duplicate external ID in this file.');
      const supplements = archive?.supplements.get(externalId);
      if (supplements?.errors.length) throw Error(supplements.errors.join(' · '));
      const priorityName = values.priority.toLowerCase() || 'medium';
      if (!Object.hasOwn(priorities, priorityName)) throw Error('Unknown priority.');
      const priority = priorities[priorityName];
      const state = values.status.toLowerCase().replaceAll(' ', '_');
      const status = state
        ? source === 'servicenow'
          ? externalStates[entity][state] || state
          : state
        : statuses[entity][0];
      if (!statuses[entity].includes(status)) throw Error('Unsupported status: ' + state);
      const created = values.created_at ? new Date(values.created_at) : null;
      if (created && Number.isNaN(created.getTime())) throw Error('Invalid creation timestamp.');
      let change: ImportRow['change'];
      if (entity === 'change') {
        const type = values.change_type.toLowerCase() || 'normal';
        const risk = values.risk_level.toLowerCase() || 'medium';
        if (!['standard', 'normal', 'emergency'].includes(type)) throw Error('Unsupported change type.');
        if (!['low', 'medium', 'high', 'critical'].includes(risk))
          throw Error('Use a risk level of low, medium, high, or critical.');
        const dates = [values.planned_start, values.planned_end].map((v) => {
          if (!v) return null;
          const d = new Date(v);
          if (!Number.isFinite(d.getTime())) throw Error('Invalid change schedule timestamp.');
          return d.toISOString();
        });
        if (dates[0] && dates[1] && dates[1] < dates[0])
          throw Error('The planned end precedes the planned start.');
        change = {
          type,
          risk,
          implementation: values.implementation_plan,
          rollback: values.rollback_plan,
          start: dates[0],
          end: dates[1],
        };
      }
      used.add(externalId);
      rows.push({
        row,
        ...(change && { change }),
        externalId,
        title,
        description: sanitizeMarkdown(values.description),
        priority,
        status,
        createdAt: created?.toISOString() || null,
        requester: values.requester_email,
        assignee: values.assigned_to_email,
      });
    } catch (error) {
      errors.push({ row, message: error instanceof Error ? error.message : 'Invalid row.' });
    }
  });
  for (const externalId of archive?.supplements.keys() ?? []) {
    if (!recordIds.has(externalId))
      throw new BadRequestError('Package references an unknown source record: ' + externalId);
  }
  return {
    totalRecords: records.length,
    rows,
    errors,
    supplements: archive?.supplements ?? new Map<string, Supplemental>(),
  };
}
