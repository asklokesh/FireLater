'use client';

import { activeTranslator } from '@/i18n/active';

import { useLocale, useTranslations } from 'next-intl';

import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Paperclip, Upload } from 'lucide-react';
import { api } from '@/lib/api';
import { usePermission } from '@/stores/auth';
import { getErrorMessage } from '@/lib/errorMessages';

interface Attachment {
  id: string;
  original_filename: string;
  file_size: number | string;
  metadata?: {legacyImport?: {source:string;sourceRecordId:string;sourceId:string;author:string;occurredAt:string;internal:boolean;restricted?:boolean}};
}
const modules = {issue:'issues',request:'requests',change:'changes'} as const;
export function RecordAttachments({entityType, id}: {entityType:keyof typeof modules;id:string}) {
  const locale = useLocale();
  const t = useTranslations('shared.recordAttachments');
  const canUpdate = usePermission(modules[entityType] + ':update');
  const canReply = usePermission(modules[entityType] + ':comment');
  const canUpload = canUpdate || canReply;
  const path = '/v1/attachments/' + entityType + '/' + id;
  const client = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const key = ['record-attachments', entityType,id];
  const files = useQuery({
    queryKey: key,
    queryFn: async () =>
      (await api.get<{ attachments: Attachment[] }>(path)).data.attachments,
  });
  const upload = useMutation({
    mutationFn: async (file: File) => {
      if (file.size > 50 * 1024 * 1024) throw new Error(activeTranslator('shared.recordAttachments')('chooseAFileSmallerThan50'));
      const data = new FormData();
      data.append('file', file);
      await api.post(path, data, { headers: { 'Content-Type': undefined } });
    },
    onSuccess: () => client.invalidateQueries({ queryKey: key }),
    onError: (e) => setError(getErrorMessage(e)),
  });
  async function download(file: Attachment) {
    setError('');
    try {
      const response = await api.get('/v1/attachments/file/' + file.id + '/download', {
        responseType: 'blob',
      });
      const url = URL.createObjectURL(response.data);
      const link = document.createElement('a');
      link.href = url;
      link.download = file.original_filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError(getErrorMessage(e));
    }
  }

  return (
    
    <section data-assistant-private="" aria-label={entityType[0].toUpperCase()+entityType.slice(1)+t('attachments')} className="rounded-xl border border-border bg-surface p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <Paperclip size={16} />
          {t('attachments2')}
        </h2>
        {canUpload &&  <><button
          type="button"
          className="flex items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm"
          disabled={upload.isPending}
          onClick={() => input.current?.click()}
        >
          <Upload size={14} />
          {upload.isPending ? t('uploading') : t('addFile')}
        </button>
        <input
          ref={input}
          aria-label={t('attachFile')}
          type="file"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            setError('');
            if (file) upload.mutate(file);
          }}
        /></>}
      </div>
      {files.isPending && (
        
        <p role="status" className="mt-3 text-sm text-secondary">
          {t('loadingFiles')}
        </p>
      )}
      {!files.isPending && !files.isError && !files.data?.length && (
        
        <p className="mt-3 text-sm text-secondary">{t('noFilesAttached')}</p>
      )}
      {files.data?.map((file) => (
        
        <button
          type="button"
          key={file.id}
          onClick={() => download(file)}
          className="mt-2 flex w-full items-center gap-2 rounded-md border border-border p-2 text-start text-sm hover:bg-surface-hover"
        >
          <span className="flex-1 break-all">
            {file.original_filename}
            {file.metadata?.legacyImport &&  <span className="mt-1 block text-xs text-secondary">
              {file.metadata.legacyImport.author} · <time dateTime={file.metadata.legacyImport.occurredAt}>{new Date(file.metadata.legacyImport.occurredAt).toLocaleString(locale)}</time>
              {' · '}{file.metadata.legacyImport.source} {file.metadata.legacyImport.sourceId}
              {file.metadata.legacyImport.restricted ? t('administrators') : file.metadata.legacyImport.internal ? t('internal') : ''}
            </span>}
          </span>
          <span className="text-xs text-secondary">{t('valueKb', { value: Math.ceil(Number(file.file_size) / 1024) })}</span>
          <Download size={15} />
        </button>
      ))}
      {(files.isError || error) && (
        
        <p role="alert" className="mt-3 text-sm text-error">
          {error || getErrorMessage(files.error)}
        </p>
      )}
    </section>
  );
}
