import { Temporal } from '@js-temporal/polyfill';
import { parse } from 'csv-parse/sync';
import type { SourceSystem } from '../types.js';

type Vendor = Extract<SourceSystem, 'jira' | 'bmc_remedy'>;
type Entity = 'incident' | 'request' | 'change';
type Data = Record<string, unknown>;

const isObject = (value: unknown): value is Data =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const lower = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value).trim().toLowerCase() : '';
const email = (value: unknown) =>
  typeof value === 'string' && /^[^\s@]+@[^\s@]+$/.test(value.trim()) ? value.trim() : '';

function jiraDescription(value: unknown, depth = 0): string {
  if (typeof value === 'string') return value;
  if (value == null) return '';
  if (depth > 48 || !isObject(value)) throw new Error('Invalid Jira description.');
  if (value.type === 'text') return typeof value.text === 'string' ? value.text : '';
  if (value.type === 'hardBreak') return '\n';
  if (value.type === 'mention' && isObject(value.attrs)) return String(value.attrs.text ?? '');
  if (!Array.isArray(value.content)) return '';
  return (
    value.content.map((child) => jiraDescription(child, depth + 1)).join('') +
    (['paragraph', 'heading', 'codeBlock', 'listItem', 'tableRow'].includes(String(value.type)) ? '\n' : '')
  );
}

function normalizedJiraRecord(record: unknown): Data {
  if (!isObject(record)) return {};
  const fields = isObject(record.fields) ? record.fields : record;
  const status = fields.status,
    priority = fields.priority;
  const assignee = fields.assignee,
    reporter = fields.reporter;
  const description = jiraDescription(fields.description).trimEnd();
  return {
    ...fields,
    ...record,
    summary: fields.summary,
    description,
    'fields.description': description,
    status: isObject(status) ? status.name : status,
    priority: isObject(priority) ? (priority.name ?? priority.id) : priority,
    created: fields.created,
    'reporter email': isObject(reporter) ? reporter.emailAddress : email(reporter),
    'assignee email': isObject(assignee) ? assignee.emailAddress : email(assignee),
    'fields.summary': fields.summary,
    'fields.priority.id': isObject(priority) ? priority.id : undefined,
    'fields.status.name': isObject(status) ? status.name : undefined,
    'fields.assignee.emailAddress': isObject(assignee) ? assignee.emailAddress : undefined,
    'fields.reporter.emailAddress': isObject(reporter) ? reporter.emailAddress : undefined,
    'fields.created': fields.created,
  };
}

export function vendorRecords(file: Buffer, source: Vendor): unknown[] {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(file);
  const first = text.trimStart()[0];
  if (source === 'jira' && (first === '[' || first === '{')) {
    const payload: unknown = JSON.parse(text);
    if (Array.isArray(payload)) return payload;
    if (isObject(payload)) {
      if (Array.isArray(payload.issues)) return payload.issues;
      if (isObject(payload.fields)) return [payload];
    }
    throw new Error('Expected a Jira issue or issue collection.');
  }
  return parse(text, { bom: true, columns: true, skip_empty_lines: true, trim: true });
}

const jiraPriority: Record<string, string> = {
  highest: 'critical',
  blocker: 'critical',
  major: 'high',
  minor: 'low',
  lowest: 'low',
  trivial: 'low',
  normal: 'medium',
};
const issueStates: Record<string, string> = {
  open: 'new',
  to_do: 'new',
  backlog: 'new',
  reopened: 'new',
  waiting_for_support: 'new',
  working: 'in_progress',
  in_review: 'in_progress',
  investigating: 'in_progress',
  work_in_progress: 'in_progress',
  blocked: 'pending',
  on_hold: 'pending',
  waiting_for_customer: 'pending',
  waiting_for_information: 'pending',
  done: 'resolved',
  completed: 'resolved',
  fulfilled: 'resolved',
  canceled: 'cancelled',
};
const requestStates: Record<string, string> = {
  new: 'submitted',
  open: 'submitted',
  to_do: 'submitted',
  backlog: 'submitted',
  requested: 'submitted',
  draft: 'submitted',
  assigned: 'in_progress',
  in_review: 'in_progress',
  planning: 'in_progress',
  scheduled: 'in_progress',
  waiting_for_customer: 'in_progress',
  waiting_for_support: 'submitted',
  pending: 'in_progress',
  on_hold: 'in_progress',
  work_in_progress: 'in_progress',
  fulfillment: 'in_progress',
  in_fulfillment: 'in_progress',
  working: 'in_progress',
  closed: 'completed',
  resolved: 'completed',
  done: 'completed',
  fulfilled: 'completed',
  canceled: 'cancelled',
  declined: 'rejected',
};

function timestamp(value: unknown): unknown {
  if (!value || typeof value !== 'string') return value;
  const raw = value.trim();
  try {
    return Temporal.Instant.from(raw).toString();
  } catch {
    /* May be a local export time. */
  }
  try {
    return Temporal.PlainDateTime.from(raw).toZonedDateTime('UTC').toInstant().toString();
  } catch {
    /* Try vendor display formats. */
  }
  const legacy =
    /^(\d{1,2})[/-]([A-Za-z]{3}|\d{1,2})[/-](\d{2}|\d{4})(?:[, ]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?\s*(am|pm)?$/i.exec(
      raw,
    );
  if (!legacy) throw new Error('Invalid creation timestamp. Use ISO 8601 with an offset.');
  const [, first, middle, yy, hh = '0', mm = '0', ss = '0', period] = legacy;
  const namedMonth = /^[a-z]+$/i.test(middle);
  const month = namedMonth
    ? ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(
        middle.toLowerCase(),
      ) + 1
    : Number(first);
  const day = Number(namedMonth ? first : middle);
  const year = yy.length === 2 ? Number(yy) + (Number(yy) < 70 ? 2000 : 1900) : Number(yy);
  if (period && (Number(hh) < 1 || Number(hh) > 12)) throw new Error('Invalid creation time.');
  const hour = period ? (Number(hh) % 12) + (period.toLowerCase() === 'pm' ? 12 : 0) : Number(hh);
  try {
    return Temporal.PlainDateTime.from(
      { year, month, day, hour, minute: Number(mm), second: Number(ss) },
      { overflow: 'reject' },
    )
      .toZonedDateTime('UTC')
      .toInstant()
      .toString();
  } catch {
    throw new Error('Invalid creation timestamp.');
  }
}

// Keep source columns available for administrator mappings. Canonical defaults prefer stable ticket numbers.
export function vendorFields(raw: unknown, source: Vendor, entity: Entity) {
  if (!isObject(raw)) throw new Error('Expected a record with fields.');
  const flat = source === 'jira' && isObject(raw.fields) ? normalizedJiraRecord(raw) : raw;
  const input = new Map(Object.entries(flat).map(([key, value]) => [key.toLowerCase().trim(), value]));
  const get = (...keys: string[]) => keys.map((k) => input.get(k)).find((v) => v != null && v !== '') ?? '';
  const jira = source === 'jira';
  const externalId = jira
    ? get('issue key', 'work item key', 'key', 'external_id', 'issue id', 'work item id', 'id')
    : get(
        ...(entity === 'incident'
          ? ['incident number', 'incident id']
          : entity === 'change' ? ['infrastructure change id','change id','change number'] : ['request number', 'service request number', 'service request id', 'request id']),
        'request id',
        'entry id',
        'external_id',
        'id',
      );
  const requester =
    get(
      'requester_email',
      'reporter email',
      'reporter email address',
      'customer email',
      'customer internet e-mail',
      'internet e-mail',
      'requested for email',
      'requested by email',
    ) || email(get('reporter', 'requested by', 'customer'));
  const assignee =
    get(
      'assigned_to_email',
      'assignee email',
      'assignee email address',
      'assigned to email',
      'assigned to email address',
    ) || email(get('assignee', 'assigned to'));
  const defaults = {
    ...flat,
    external_id: externalId,
    title: jira
      ? get('summary', 'title')
      : get('summary', 'request summary', 'service request title', 'title', 'description'),
    description: jira
      ? get('description')
      : get('detailed description', 'detailed decription', 'notes', 'description'),
    created_at: get(
      'created_at',
      ...(jira
        ? ['created', 'created date']
        : ['submit date', 'create date', 'submitted date', 'date submitted']),
    ),
    requester_email: requester,
    assigned_to_email: assignee,
  };
  return { original: flat, defaults };
}

export function vendorValues(values: Record<string, string>, source: Vendor, entity: Entity) {
  const priority = lower(values.priority);
  if (source === 'jira' && Object.hasOwn(jiraPriority, priority)) values.priority = jiraPriority[priority];
  if (source === 'bmc_remedy') {
    const qualified = /^[1-4]\s*[-:]\s*(critical|high|medium|low)$/.exec(priority);
    if (qualified) values.priority = qualified[1];
  }
  const state = lower(values.status).replace(/[-\s]+/g, '_');
  const states:Record<string,string> = entity === 'incident' ? issueStates : entity === 'request' ? requestStates : {
    open:'draft',new:'draft',to_do:'draft',request_for_authorization:'review',planning_in_progress:'review',in_review:'review',
    scheduled_for_approval:'review',implementation_in_progress:'implementing',in_progress:'implementing',done:'completed',canceled:'cancelled',
  };
  values.status = Object.hasOwn(states, state) ? states[state] : state;
  if (values.created_at) values.created_at = String(timestamp(values.created_at));
}
