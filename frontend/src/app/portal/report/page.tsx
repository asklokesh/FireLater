'use client';

import { useTranslations } from 'next-intl';

import { FormEvent, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, getErrorMessage } from '@/lib/api';
import { uploadFiles } from '@/lib/portal';

const control = 'w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm text-foreground';

export default function ReportIssuePage() {
  const t = useTranslations('portal.report');
  const router = useRouter();
  const client = useQueryClient();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (title.trim().length < 5) {
      setError(t('describeTheProblemInAtLeast'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      let id = createdId;
      if (!id) {
        const response = await api.post<{ id: string }>('/v1/issues', {
          title: title.trim(),
          description: description.trim() || undefined,
        });
        id = response.data.id;
        setCreatedId(id);
      }
      const failed = await uploadFiles('issue', id, files);
      await client.invalidateQueries({ queryKey: ['portal'] });
      if (failed.length) {
        setFiles(failed);
        setError(t('yourIssueWasReportedButValue', { value: failed.map((f) => f.name).join(', ') }));
        return;
      }
      router.push('/portal/items/issue/' + id);
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    
    <>
      <h1 className="text-2xl font-semibold">{t('reportAnIssue')}</h1>
      <form onSubmit={submit} noValidate className="space-y-4 rounded-xl border border-border bg-surface p-4 sm:p-6">
        {error &&  <p role="alert" className="rounded-lg bg-error-subtle p-3 text-sm text-error">{error}</p>}
        <Input
          id="title"
          label={t('whatIsWrong')}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={500}
          required
          disabled={!!createdId}
        />
        <div>
          <label htmlFor="description" className="mb-1 block text-sm font-medium text-secondary">
            {t('detailsOptional')}
          </label>
          <textarea
            id="description"
            rows={5}
            maxLength={10000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            disabled={!!createdId}
            className={control}
          />
        </div>
        <div>
          <label htmlFor="files" className="mb-1 block text-sm font-medium text-secondary">
            {t('screenshotsOrFilesOptional')}
          </label>
          <input
            id="files"
            type="file"
            multiple
            onChange={(e) => setFiles(Array.from(e.target.files ?? []))}
            className="w-full text-sm"
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" isLoading={busy}>{createdId ? t('retryUpload') : t('submit')}</Button>
          {createdId && (
            
            <Button type="button" variant="outline" onClick={() => router.push('/portal/items/issue/' + createdId)}>
              {t('continueWithoutTheFile')}
            </Button>
          )}
        </div>
      </form>
    </>
  );
}
