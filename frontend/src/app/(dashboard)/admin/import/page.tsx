'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpFromLine, FileSpreadsheet } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { getErrorMessage } from '@/lib/errorMessages';

type Issue = { row: number; message: string };
type Preview = {
  totalRecords: number;
  validRecords: number;
  historyCount?: number;
  attachmentCount?: number;
  sampleRecords: Array<{ row: number; externalId: string; title: string; priority: string; status: string }>;
  errors: Issue[];
};
type Job = {
  id: string;
  fileName: string;
  entityType: string;
  status: string;
  totalRecords: number;
  successfulRecords: number;
  skippedRecords: number;
  failedRecords: number;
  createdAt: string;
  preview?: Preview;
  summary?: { historyImported?: number; attachmentsImported?: number };
  errors?: Issue[];
  recordLinks?:Array<{externalId:string;href:string}>;
};
const formats: Record<string, { label: string; accept: string }> = {
  generic_csv: { label: 'CSV file', accept: '.csv' },
  servicenow: { label: 'ServiceNow JSON or XML', accept: '.xml,.json' },
  jira: { label: 'Jira JSON or CSV', accept: '.json,.csv' },
  bmc_remedy: { label: 'BMC Remedy CSV', accept: '.csv' },
};
const fieldClass = 'mt-1 w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm';
export default function ImportPage() {
  const client = useQueryClient();
  const [source, setSource] = useState('generic_csv'),
    [entity, setEntity] = useState('incident');
  const [file, setFile] = useState<File | null>(null),
    [id, setId] = useState('');
  const [partial, setPartial] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const history = useQuery({
    queryKey: ['workspace-imports'],
    queryFn: async () => (await api.get<Job[]>('/v1/migration')).data,
  });
  const detail = useQuery({
    queryKey: ['workspace-import', id],
    queryFn: async () => (await api.get<Job>('/v1/migration/' + id)).data,
    enabled: !!id,
  });
  async function upload(event: FormEvent) {
    event.preventDefault();
    if (!file) return;
    setError('');
    const limit = /\.zip$/i.test(file.name) ? 64 : 2;
    if (file.size > limit * 1024 * 1024) {
      setError('Choose a file up to ' + limit + ' MiB.');
      return;
    }
    setBusy(true);
    try {
      const body = new FormData();
      body.append('sourceSystem', source);
      body.append('entityType', entity);
      body.append('file', file);
      const { data } = await api.post<{ job: Job }>('/v1/migration/upload', body, {
        headers: { 'Content-Type': undefined },
      });
      client.setQueryData(['workspace-import', data.job.id], data.job);
      setId(data.job.id);
      setPartial(false);
      await client.invalidateQueries({ queryKey: ['workspace-imports'] });
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  async function execute() {
    setBusy(true);
    setError('');
    try {
      const { data } = await api.post<Job>('/v1/migration/' + id + '/execute', { continueOnError: partial });
      client.setQueryData(['workspace-import', id], data);
      await client.invalidateQueries({ queryKey: ['workspace-imports'] });
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  const job = detail.data,
    preview = job?.preview;
  const recordLinks=new Map(job?.recordLinks?.map(row=>[row.externalId,row.href]));
  const eventCount = job?.status === 'completed' ? job.summary?.historyImported ?? 0 : preview?.historyCount ?? 0;
  const fileCount = job?.status === 'completed' ? job.summary?.attachmentsImported ?? 0 : preview?.attachmentCount ?? 0;
  const problems = (job?.status === 'completed' ? job.errors : preview?.errors) || [];
  if (history.isError && (history.error as { response?: { status: number } }).response?.status === 403)
    return <p role="alert">Workspace administration access is required to import records.</p>;
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header>
        <h1 className="text-3xl font-semibold">Import records</h1>
        <p className="mt-1 text-sm text-secondary">
          Preview issues, changes and service requests before adding them to your workspace.
        </p>
      </header>
      <form onSubmit={upload} className="space-y-4 rounded-xl border border-border bg-surface p-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="text-sm font-medium">
            Source
            <select
              className={fieldClass}
              value={source}
              onChange={(e) => {
                setSource(e.target.value);
                setFile(null);
                setError('');
              }}
            >
              {Object.entries(formats).map(([value, format]) => (
                <option key={value} value={value}>
                  {format.label}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm font-medium">
            Record type
            <select className={fieldClass} value={entity} onChange={(e) => setEntity(e.target.value)}>
              <option value="incident">Issues</option>
              <option value="request">Service requests</option>
              <option value="change">Changes</option>
            </select>
          </label>
        </div>
        <label className="block text-sm font-medium">
          Source file
          <input
            className={fieldClass}
            type="file"
            required
            key={source}
            accept={formats[source].accept + ',.zip'}
            onChange={(e) => setFile(e.target.files?.[0] || null)}
          />
        </label>
        <p className="text-sm text-muted">
          Upload up to 5,000 records in a 2 MiB export, or a ZIP archive up to 64 MiB containing the export, history manifest and attachments. Include an external ID and title for each record.{' '}
          {(source === 'jira' || source === 'bmc_remedy') && 'Dates without a time zone use UTC.'}
        </p>
        <Button type="submit" disabled={busy || !file}>
          <ArrowUpFromLine size={16} />
          Preview file
        </Button>
      </form>
      {error && (
        <p role="alert" className="rounded-lg bg-error-subtle p-3 text-error">
          {error}
        </p>
      )}
      {detail.isError && <p role="alert">Unable to load this import.</p>}
      {job && (
        <section className="space-y-4 rounded-xl border border-border bg-surface p-5">
          <h2 className="text-xl font-medium">
            {job.status === 'completed' ? 'Import results' : 'Preview'} · {job.fileName}
          </h2>
          {job.status === 'completed' ? (
            <p role="status">
              {job.successfulRecords} imported · {job.skippedRecords} already imported · {job.failedRecords}{' '}
              failed
            </p>
          ) : (
            <p>
              {preview?.validRecords ?? 0} valid of {job.totalRecords} records
            </p>
          )}
          {(preview?.historyCount !== undefined || job.summary?.historyImported !== undefined) && (
            <p className="text-sm text-secondary">
              {eventCount} history {eventCount===1?'event':'events'} · {fileCount} {fileCount===1?'attachment':'attachments'}
            </p>
          )}
          {!!preview?.sampleRecords.length && (
            <div className="overflow-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr>
                    {['Row', 'External ID', 'Title', 'Priority', 'Status'].map((h) => (
                      <th className="border-b border-border p-2" key={h}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {preview.sampleRecords.map((r) => (
                    <tr key={r.row}>
                      {[r.row, r.externalId, r.title, r.priority, r.status].map((v, i) => (
                        <td key={i} className="border-b border-border p-2">
                          {i===2 && recordLinks.has(r.externalId) ? <Link href={recordLinks.get(r.externalId)!} className="font-medium text-primary underline">{v}</Link> : v}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {!!problems.length && (
            <details open>
              <summary className="text-sm font-semibold">{problems.length} row errors</summary>
              <ul className="mt-2 max-h-56 overflow-auto text-sm text-error">
                {problems.map((e) => (
                  <li key={e.row}>
                    Row {e.row} · {e.message}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {job.status === 'preview' && (
            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={partial} onChange={(e) => setPartial(e.target.checked)} />
                Import valid rows if other rows fail
              </label>
              <Button
                disabled={busy || !preview?.validRecords || (!partial && !!problems.length)}
                onClick={execute}
              >
                Import records
              </Button>
            </div>
          )}
        </section>
      )}
      <section>
        <h2 className="mb-3 text-xl font-medium">Import history</h2>
        {history.isPending && <p>Loading history…</p>}
        {history.isError && <p role="alert">Unable to load import history.</p>}
        {history.data?.length === 0 && <p className="text-sm text-muted">No files have been uploaded.</p>}
        {history.data?.map((j) => (
          <button
            key={j.id}
            onClick={() => {
              setId(j.id);
              setPartial(false);
              setError('');
            }}
            className="flex w-full items-center gap-3 border-b border-border p-3 text-left hover:bg-surface-hover"
          >
            <FileSpreadsheet size={18} />
            <span className="flex-1 font-medium">{j.fileName}</span>
            <span className="text-sm text-muted">
              {j.totalRecords} rows · {j.status}
            </span>
          </button>
        ))}
      </section>
    </div>
  );
}
