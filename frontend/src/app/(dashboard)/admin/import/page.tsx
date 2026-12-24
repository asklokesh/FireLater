'use client';

import { useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';

import Link from 'next/link';
import { useMemo, useState, type FormEvent } from 'react';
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
const makeFormats = (t: Translator): Record<string, { label: string; accept: string }> => ({
  generic_csv: { label: t('csvFile'), accept: '.csv' },
  servicenow: { label: t('servicenowJsonOrXml'), accept: '.xml,.json' },
  jira: { label: t('jiraJsonOrCsv'), accept: '.json,.csv' },
  bmc_remedy: { label: t('bmcRemedyCsv'), accept: '.csv' },
});
const fieldClass = 'mt-1 w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm';
export default function ImportPage() {
  const t = useTranslations('admin.import');
  const formats = useMemo(() => makeFormats(t), [t]);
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
      setError(t('chooseAFileUpToLimit', { limit }));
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
    return  <p role="alert">{t('workspaceAdministrationAccessIsRequiredTo')}</p>;
  return (
    
    <div className="mx-auto max-w-5xl space-y-6">
      <header>
        <h1 className="text-3xl font-semibold">{t('importRecords')}</h1>
        <p className="mt-1 text-sm text-secondary">
          {t('previewIssuesChangesAndServiceRequests')}
        </p>
      </header>
      <form onSubmit={upload} className="space-y-4 rounded-xl border border-border bg-surface p-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="text-sm font-medium">
            {t('source')}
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
            {t('recordType')}
            <select className={fieldClass} value={entity} onChange={(e) => setEntity(e.target.value)}>
              <option value="incident">{t('issues')}</option>
              <option value="request">{t('serviceRequests')}</option>
              <option value="change">{t('changes')}</option>
            </select>
          </label>
        </div>
        <label className="block text-sm font-medium">
          {t('sourceFile')}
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
          {t('uploadUpTo5000Records')}{' '}
          {(source === 'jira' || source === 'bmc_remedy') && t('datesWithoutATimeZoneUse')}
        </p>
        <Button type="submit" disabled={busy || !file}>
          <ArrowUpFromLine size={16} />
          {t('previewFile')}
        </Button>
      </form>
      {error && (
        
        <p role="alert" className="rounded-lg bg-error-subtle p-3 text-error">
          {error}
        </p>
      )}
      {detail.isError &&  <p role="alert">{t('unableToLoadThisImport')}</p>}
      {job && (
        
        <section className="space-y-4 rounded-xl border border-border bg-surface p-5">
          <h2 className="text-xl font-medium">
            {job.status === 'completed' ? t('importResults') : t('preview')} · {job.fileName}
          </h2>
          {job.status === 'completed' ? (
            
            <p role="status">
              {t('successfulrecordsImportedSkippedrecordsAlreadyImportedFailedrecords', { successfulRecords: job.successfulRecords, skippedRecords: job.skippedRecords, failedRecords: job.failedRecords })}
            </p>
          ) : (
            
            <p>
              {t('validrecordsValidOfTotalrecordsRecords', { validRecords: preview?.validRecords ?? 0, totalRecords: job.totalRecords })}
            </p>
          )}
          {(preview?.historyCount !== undefined || job.summary?.historyImported !== undefined) && (
            
            <p className="text-sm text-secondary">
              {t('importCounts', { eventCount, fileCount })}
            </p>
          )}
          {!!preview?.sampleRecords.length && (
            
            <div className="overflow-auto">
              <table className="w-full text-start text-sm">
                <thead>
                  <tr>
                    {[t('row'), t('externalId'), t('title'), t('priority'), t('status')].map((h) => (
                      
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
                          {i===2 && recordLinks.has(r.externalId) ?  <Link href={recordLinks.get(r.externalId)!} className="font-medium text-primary underline">{v}</Link> : v}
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
              <summary className="text-sm font-semibold">{t('countRowErrors', { count: problems.length })}</summary>
              <ul className="mt-2 max-h-56 overflow-auto text-sm text-error">
                {problems.map((e) => (
                  
                  <li key={e.row}>
                    {t('rowRowMessage', { row: e.row, message: e.message })}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {job.status === 'preview' && (
            
            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={partial} onChange={(e) => setPartial(e.target.checked)} />
                {t('importValidRowsIfOtherRows')}
              </label>
              <Button
                disabled={busy || !preview?.validRecords || (!partial && !!problems.length)}
                onClick={execute}
              >
                {t('importRecords')}
              </Button>
            </div>
          )}
        </section>
      )}
      <section>
        <h2 className="mb-3 text-xl font-medium">{t('importHistory')}</h2>
        {history.isPending &&  <p>{t('loadingHistory')}</p>}
        {history.isError &&  <p role="alert">{t('unableToLoadImportHistory')}</p>}
        {history.data?.length === 0 &&  <p className="text-sm text-muted">{t('noFilesHaveBeenUploaded')}</p>}
        {history.data?.map((j) => (
          
          <button
            key={j.id}
            onClick={() => {
              setId(j.id);
              setPartial(false);
              setError('');
            }}
            className="flex w-full items-center gap-3 border-b border-border p-3 text-start hover:bg-surface-hover"
          >
            <FileSpreadsheet size={18} />
            <span className="flex-1 font-medium">{j.fileName}</span>
            <span className="text-sm text-muted">
              {t('totalrecordsRowsStatus', { totalRecords: j.totalRecords, status: j.status })}
            </span>
          </button>
        ))}
      </section>
    </div>
  );
}
