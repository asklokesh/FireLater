import { useTranslations } from 'next-intl';
import type { Translator } from '@/i18n/types';
import { Input } from '@/components/ui/input';

export const makeProviders = (t: Translator) => ({
  aws: { label: t('amazonWebServices'), account: t('awsAccountId') },
  azure: { label: t('microsoftAzure'), account: t('subscriptionId') },
  gcp: { label: t('googleCloud'), account: t('projectId') },
});
export type Provider = keyof ReturnType<typeof makeProviders>;

export function credentialFields(provider: Provider, form: FormData, accountId: string) {
  const field = (name: string) => String(form.get(name) || '').trim();
  if (provider === 'aws') return { accessKeyId: field('accessKeyId'), secretAccessKey: field('secretAccessKey'), region: field('region') };
  if (provider === 'azure') return { subscriptionId: accountId, tenantId: field('tenantId'), clientId: field('clientId'), clientSecret: field('clientSecret') };
  return { projectId: accountId, clientEmail: field('clientEmail'), privateKey: field('privateKey') };
}

export function CloudCredentials({ provider }: { provider: Provider }) {
  const t = useTranslations('cloud.accountsCloudCredentials');
  return  <>
        {provider === 'aws' ?  <>
          <Input name="accessKeyId" label={t('accessKeyId')} required autoComplete="off" />
          <Input name="secretAccessKey" label={t('secretAccessKey')} type="password" required autoComplete="new-password" />
          <Input name="region" label={t('awsRegion')} required defaultValue="us-east-1" />
        </> : provider === 'azure' ?  <>
          <Input name="tenantId" label={t('directoryTenantId')} required />
          <Input name="clientId" label={t('applicationClientId')} required />
          <Input name="clientSecret" label={t('clientSecret')} type="password" required autoComplete="new-password" />
        </> :  <>
          <Input name="clientEmail" label={t('serviceAccountEmail')} type="email" required />
          <label className="block text-sm font-medium text-secondary">{t('serviceAccountPrivateKey')}
            <textarea name="privateKey" required rows={3} spellCheck={false} autoComplete="off"
              className="mt-1.5 block w-full rounded-lg border border-border-strong bg-surface p-2 font-mono text-xs" /></label>
        </>}
  </>;
}
