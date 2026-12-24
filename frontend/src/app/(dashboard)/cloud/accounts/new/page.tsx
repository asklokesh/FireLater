'use client';

import { useTranslations } from 'next-intl';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Cloud } from 'lucide-react';
import { cloudApi, getErrorMessage } from '@/lib/api';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';

import { makeProviders, type Provider, CloudCredentials, credentialFields } from '../cloud-credentials';

export default function NewCloudAccountPage() {
  const t = useTranslations('cloud.accountsNew');
  const providerNames = useTranslations('cloud.accountsCloudCredentials');
  const providers = makeProviders(providerNames);
  const [provider, setProvider] = useState<Provider>('aws');
  const [withCredentials, setWithCredentials] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const router = useRouter();
  const client = useQueryClient();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const accountId = String(form.get('accountId')).trim();
    setError('');
    setBusy(true);
    try {
      const result = await cloudApi.createAccount({
        name: String(form.get('name')).trim(), provider, accountId, credentialType: provider === 'aws' ? 'access_key' : 'service_account',
        credentials: withCredentials ? credentialFields(provider, form, accountId) : undefined,
        syncEnabled: withCredentials && form.has('sync'),
      });
      await client.invalidateQueries({ queryKey: ['cloud', 'accounts'] });
      router.push('/cloud/accounts/' + result.account.id);
    } catch (e) { setError(getErrorMessage(e)); setBusy(false); }
  }

  return  <div className="mx-auto max-w-2xl space-y-5">
    <Link href="/cloud" className="inline-flex items-center gap-2 text-sm font-medium text-primary"><ArrowLeft size={16} />{' '}{t('cloudManagement')}</Link>
    <header><h1 className="text-3xl font-semibold tracking-tight">{t('addCloudAccount')}</h1>
      <p className="mt-2 text-secondary">{t('registerAnAccountInYourInventory')}</p></header>
    <form onSubmit={submit} data-assistant-private className="space-y-5 rounded-xl border border-border bg-surface p-5 sm:p-7">
      <label className="block text-sm font-medium text-secondary">{t('cloudProvider')}
        <select value={provider} onChange={e => setProvider(e.target.value as Provider)}
          className="mt-1.5 block w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-foreground">
          {Object.entries(providers).map(([value, p]) =>  <option value={value} key={value}>{p.label}</option>)}
        </select>
      </label>
      <Input name="name" label={t('displayName')} maxLength={255} required />
      <Input key={provider} name="accountId" label={providers[provider].account} required maxLength={255} spellCheck={false} />
      <label className="flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" checked={withCredentials} onChange={e => setWithCredentials(e.target.checked)} />{' '}{t('addConnectionCredentials')}
      </label>
      {withCredentials &&  <div key={provider} className="space-y-4 rounded-lg border border-border bg-background p-4">
        <CloudCredentials provider={provider} />
        <label className="flex items-center gap-2 text-sm"><input name="sync" type="checkbox" />{' '}{t('enableScheduledSync')}</label>
      </div>}
      {error &&  <p className="text-sm text-error" role="alert">{error}</p>}
      <div className="flex items-center justify-end gap-4 border-t border-border pt-5">
        <Link href="/cloud" className="text-sm font-medium text-secondary">{t('cancel')}</Link>
        <Button type="submit" isLoading={busy}><Cloud size={16} />{' '}{t('saveAccount')}</Button>
      </div>
    </form>
  </div>;
}
