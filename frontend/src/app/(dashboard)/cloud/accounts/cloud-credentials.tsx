import { Input } from '@/components/ui/input';

export const providers = {
  aws: { label: 'Amazon Web Services', account: 'AWS account ID' },
  azure: { label: 'Microsoft Azure', account: 'Subscription ID' },
  gcp: { label: 'Google Cloud', account: 'Project ID' },
};
export type Provider = keyof typeof providers;

export function credentialFields(provider: Provider, form: FormData, accountId: string) {
  const field = (name: string) => String(form.get(name) || '').trim();
  if (provider === 'aws') return { accessKeyId: field('accessKeyId'), secretAccessKey: field('secretAccessKey'), region: field('region') };
  if (provider === 'azure') return { subscriptionId: accountId, tenantId: field('tenantId'), clientId: field('clientId'), clientSecret: field('clientSecret') };
  return { projectId: accountId, clientEmail: field('clientEmail'), privateKey: field('privateKey') };
}

export function CloudCredentials({ provider }: { provider: Provider }) {
  return <>
        {provider === 'aws' ? <>
          <Input name="accessKeyId" label="Access key ID" required autoComplete="off" />
          <Input name="secretAccessKey" label="Secret access key" type="password" required autoComplete="new-password" />
          <Input name="region" label="AWS region" required defaultValue="us-east-1" />
        </> : provider === 'azure' ? <>
          <Input name="tenantId" label="Directory (tenant) ID" required />
          <Input name="clientId" label="Application (client) ID" required />
          <Input name="clientSecret" label="Client secret" type="password" required autoComplete="new-password" />
        </> : <>
          <Input name="clientEmail" label="Service account email" type="email" required />
          <label className="block text-sm font-medium text-secondary">Service account private key
            <textarea name="privateKey" required rows={3} spellCheck={false} autoComplete="off"
              className="mt-1.5 block w-full rounded-lg border border-border-strong bg-surface p-2 font-mono text-xs" /></label>
        </>}
  </>;
}
