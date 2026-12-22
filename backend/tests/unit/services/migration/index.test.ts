import { describe, expect, it } from 'vitest';
import { prepareImport } from '../../../../src/services/migration/import-data.js';

describe('current import contract', () => {
  it('maps quoted CSV data and reports errors with original row numbers', async () => {
    const result = await prepareImport(
      Buffer.from('external_id,title,priority\na,"Time, out",2\na,Repeated,high\nc,,low\n'),
      'generic_csv',
      'incident',
      [],
    );
    expect(result.rows).toEqual([
      expect.objectContaining({
        row: 1,
        externalId: 'a',
        title: 'Time, out',
        priority: 'high',
        status: 'new',
      }),
    ]);
    expect(result.errors.map((r) => r.row)).toEqual([2, 3]);
  });
  it('maps ServiceNow JSON and XML records into native request states', async () => {
    const data = { number: 'REQ002', short_description: 'Provision account', state: '3' };
    for (const content of [
      JSON.stringify({ result: [data] }),
      '<xml><sc_request><number>REQ002</number><short_description>Provision account</short_description><state>3</state></sc_request></xml>',
    ]) {
      const result = await prepareImport(Buffer.from(content), 'servicenow', 'request', []);
      expect(result.rows[0]).toMatchObject({
        externalId: 'REQ002',
        title: 'Provision account',
        status: 'completed',
      });
    }
  });
  it('honors configured mapping fields and normalizes date, text and priority values', async () => {
    const result = await prepareImport(
      Buffer.from('case,subject,created_at,priority\nExt-A,Case work,2025-01-01T00:00:00Z,4\n'),
      'generic_csv',
      'incident',
      [
        { sourceField: 'case', targetField: 'external_id', required: true },
        { sourceField: 'subject', targetField: 'title', required: true, transformation: 'uppercase' },
      ],
    );
    expect(result.rows[0]).toMatchObject({
      externalId: 'Ext-A',
      title: 'CASE WORK',
      priority: 'low',
      createdAt: '2025-01-01T00:00:00.000Z',
    });
  });
  it('rejects invalid priority and unsupported pending request status', async () => {
    const result = await prepareImport(
      Buffer.from('id,title,status,priority\na,Approval,pending_approval,high\nb,Priority,submitted,super\n'),
      'generic_csv',
      'request',
      [],
    );
    expect(result.errors).toHaveLength(2);
  });
  it('reads a Jira search page, single issue and issue array with rich text and private user profiles', async () => {
    const issue = {
      key: 'OPS-7',
      id: '10007',
      fields: {
        summary: 'Restore build service',
        status: { name: 'To Do' },
        priority: { name: 'Highest' },
        created: '2026-11-12T08:30:00.000-0500',
        reporter: { accountId: 'private' },
        assignee: { emailAddress: 'agent@example.test' },
        description: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [
                { type: 'text', text: 'Builds failed.' },
                { type: 'hardBreak' },
                { type: 'text', text: 'Retry.' },
              ],
            },
          ],
        },
      },
    };
    for (const data of [issue, [issue], { issues: [issue] }]) {
      const result = await prepareImport(Buffer.from(JSON.stringify(data)), 'jira', 'incident', []);
      expect(result.errors).toEqual([]);
      expect(result.rows[0]).toMatchObject({
        externalId: 'OPS-7',
        priority: 'critical',
        status: 'new',
        description: expect.stringMatching(/Builds failed\.<br \/>Retry\./),
        requester: '',
        assignee: 'agent@example.test',
        createdAt: '2026-11-12T13:30:00.000Z',
      });
    }
  });
  it('maps a Jira CSV, including quoted fields, display dates, account privacy and unrecognized workflow states', async () => {
    const result = await prepareImport(
      Buffer.from(
        '\uFEFFIssue key,Issue id,Summary,Description,Priority,Status,Assignee,Created\r\nOPS-1,1001,"Laptop, please",New starter,Lowest,Done,Display Name,05/Dec/26 2:30 PM\r\nOPS-2,1002,Waiting,,Medium,Awaiting security review,,\r\n',
      ),
      'jira',
      'request',
      [],
    );
    expect(result.rows[0]).toMatchObject({
      externalId: 'OPS-1',
      title: 'Laptop, please',
      assignee: '',
      priority: 'low',
      status: 'completed',
      createdAt: '2026-12-05T14:30:00.000Z',
    });
    expect(result.errors).toEqual([{ row: 2, message: 'Unsupported status: awaiting_security_review' }]);
  });
  it('maps Remedy incident and request fields with stable IDs, priority labels and submitted dates', async () => {
    const issue = await prepareImport(
      Buffer.from(
        'Incident Number,Request ID,Description,Detailed Decription,Priority,Status,Submit Date,Assigned To\nINC00001,000001,VPN fault,Remote users affected,2-High,Assigned,12/04/2026 3:15:10 PM,agent@example.test',
      ),
      'bmc_remedy',
      'incident',
      [],
    );
    expect(issue.errors).toEqual([]);
    expect(issue.rows[0]).toMatchObject({
      externalId: 'INC00001',
      title: 'VPN fault',
      description: expect.stringContaining('Remote users affected'),
      priority: 'high',
      status: 'assigned',
      createdAt: '2026-12-04T15:15:10.000Z',
      assignee: 'agent@example.test',
    });
    const request = await prepareImport(
      Buffer.from(
        'Request Number,Summary,Notes,Status,Priority,Customer Email\nREQ00001,New phone,Mobile,In Fulfillment,Medium,requester@example.test',
      ),
      'bmc_remedy',
      'request',
      [],
    );
    expect(request.rows[0]).toMatchObject({
      externalId: 'REQ00001',
      title: 'New phone',
      description: expect.stringContaining('Mobile'),
      status: 'in_progress',
      requester: 'requester@example.test',
    });
  });
  it('rejects invalid vendor dates, portal approval states, unsupported wrappers and malformed UTF-8', async () => {
    const result = await prepareImport(
      Buffer.from(
        'Issue key,Summary,Created,Status\nOPS-1,Bad date,31/Feb/26,Submitted\nOPS-2,Approve,,Pending approval',
      ),
      'jira',
      'request',
      [],
    );
    expect(result.errors.map((row) => row.row)).toEqual([1, 2]);
    for (const file of [
      Buffer.from('{"projects":[]}'),
      Buffer.from('{"issues": "invalid"}'),
      Buffer.from([0xff, 0xfe]),
    ]) {
      await expect(prepareImport(file, 'jira', 'incident', [])).rejects.toThrow('file could not be read');
    }
  });
  it('enforces file limits and valid record limits', async () => {
    for (const data of [
      Buffer.alloc(0),
      Buffer.alloc(2097153),
      Buffer.from('id,title\n' + Array.from({ length: 5001 }, (_, i) => i + ',Item').join('\n')),
    ])
      await expect(prepareImport(data, 'generic_csv', 'incident', [])).rejects.toThrow();
  });
});
