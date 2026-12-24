'use client';

import { useValueLabel } from '@/i18n/values';
import { useLocale, useTranslations } from 'next-intl';

import { RecordBreadcrumb } from '@/components/layout/workspace-breadcrumbs';

import { useState, type FormEvent } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, KeyRound, Radio } from 'lucide-react';
import { useCloudAccount, useTestCloudAccountConnection, useUpdateCloudAccount } from '@/hooks/useApi';
import { cloudApi, getErrorMessage } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CloudCredentials, credentialFields, makeProviders, type Provider } from '../cloud-credentials';

interface Account {
  id: string; name: string; account_id: string; provider: Provider; status: string;
  has_credentials: boolean; sync_enabled: boolean; sync_interval: number; last_sync_at?: string;
}

export default function CloudAccountPage() {
  const t = useTranslations('cloud.accountsDetail');
  const { id } = useParams<{ id: string }>();
  const account = useCloudAccount(id);
  const record: Account | undefined = account.data?.account;
  if (account.isLoading) return <p role="status">{t('loadingCloudAccount')}</p>;
  if (!record || account.isError) return <div role="alert" className="space-y-3">
    <p>{account.error ? getErrorMessage(account.error) : t('cloudAccountUnavailable')}</p>
    <Link href="/cloud" className="text-primary underline">{t('backToCloudManagement')}</Link>
  </div>;
  return <AccountDetails key={id} account={record} />;
}

function AccountDetails({ account }: { account: Account }) {
  const locale = useLocale();
  const t = useTranslations('cloud.accountsDetail');
  const valueLabel = useValueLabel();
  const providerNames = useTranslations('cloud.accountsCloudCredentials');
  const providers = makeProviders(providerNames);
  const client = useQueryClient();
  const test = useTestCloudAccountConnection();
  const update = useUpdateCloudAccount();
  const [editKey, setEditKey] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const provider = providers[account.provider];

  async function saveKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingKey) return;
    const credentials = credentialFields(account.provider, new FormData(event.currentTarget), account.account_id);
    setError('');
    setNotice('');
    setSavingKey(true);
    try {
      await cloudApi.updateAccount(account.id, { credentials, credentialType: account.provider === 'aws' ? 'access_key' : 'service_account' });
      await client.invalidateQueries({ queryKey: ['cloud', 'accounts'] });
      setEditKey(false);
      setNotice(t('credentialsSaved'));
      test.reset();
    } catch (e) { setError(getErrorMessage(e)); }
    finally { setSavingKey(false); }
  }

  async function saveSync(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setNotice('');
    setError('');
    try {
      await update.mutateAsync({ id: account.id, data: {
        syncEnabled: account.has_credentials && form.has('syncEnabled'), syncInterval: Number(form.get('minutes')) * 60,
      } });
      setNotice(t('syncSettingsSaved'));
    } catch (e) { setError(getErrorMessage(e)); }
  }

  return <div data-assistant-private className="mx-auto max-w-3xl space-y-5">
    <Link href="/cloud" className="inline-flex items-center gap-2 text-sm font-medium text-primary"><ArrowLeft size={16} />{' '}{t('cloudManagement')}</Link>
    <header><h1 className="text-3xl font-semibold tracking-tight"><RecordBreadcrumb name={account.name} />{account.name}</h1>
      <p className="mt-2 text-secondary">{provider?.label || account.provider} · {account.account_id}</p></header>
    <section className="space-y-4 rounded-xl border border-border bg-surface p-5 sm:p-7">
      <h2 className="text-lg font-semibold">{t('connection')}</h2>
      <dl className="grid grid-cols-2 gap-4 text-sm">
        <div><dt className="text-muted">{t('accountStatus')}</dt><dd className="mt-1 capitalize">{valueLabel(account.status)}</dd></div>
        <div><dt className="text-muted">{t('credentials')}</dt><dd className="mt-1">{account.has_credentials ? t('configured') : t('awaitingCredentials')}</dd></div>
      </dl>
      {!editKey && <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => { setEditKey(true); setError(''); }}><KeyRound size={15} /> {account.has_credentials ? t('replaceCredentials') : t('addCredentials')}</Button>
        <Button variant="outline" disabled={!account.has_credentials} isLoading={test.isPending} onClick={() => test.mutate(account.id)}>
          <Radio size={15} />{' '}{t('testConnection')}
        </Button>
      </div>}
      {test.data && <p role="status" className={test.data.success ? 'text-success' : 'text-error'}>{test.data.message}</p>}
      {test.error && <p role="alert" className="text-error">{getErrorMessage(test.error)}</p>}
      {editKey && <form onSubmit={saveKey} className="space-y-4 border-t border-border pt-4">
        <CloudCredentials provider={account.provider} />
        <div className="flex gap-2"><Button type="submit" isLoading={savingKey}>{t('saveCredentials')}</Button>
          <Button type="button" variant="ghost" disabled={savingKey} onClick={() => setEditKey(false)}>{t('cancel')}</Button></div>
      </form>}
    </section>
    <form onSubmit={saveSync} className="space-y-4 rounded-xl border border-border bg-surface p-5 sm:p-7">
      <h2 className="text-lg font-semibold">{t('syncSettings')}</h2>
      <p className="text-sm text-secondary">{t('lastSynced')}{' '}{account.last_sync_at ? new Date(account.last_sync_at).toLocaleString(locale) : '—'}</p>
      <label className="flex items-center gap-2 text-sm"><input name="syncEnabled" type="checkbox" defaultChecked={account.sync_enabled} disabled={!account.has_credentials} />{' '}{t('enableScheduledSync')}</label>
      <Input label={t('syncIntervalMinutes')} name="minutes" type="number" min={5} max={525600} required defaultValue={Math.max(5, Math.round(account.sync_interval / 60))} />
      <Button type="submit" variant="outline" isLoading={update.isPending}>{t('saveSyncSettings')}</Button>
    </form>
    {notice && <p role="status" className="text-sm text-success">{notice}</p>}
    {error && <p role="alert" className="text-sm text-error">{error}</p>}
  </div>;
}
