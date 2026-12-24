'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { getSignInOptions, signInUrl, type Provider } from '@/lib/sso';

export function EnterpriseSignIn({ organization }: { organization: string }) {
  const t = useTranslations('auth.enterpriseSignIn');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{
    slug: string;
    message?: string;
    providers?: Pick<Provider, 'id' | 'name' | 'providerType'>[];
  }>();
  const slug = organization.trim().toLowerCase();
  const options = result?.slug === slug ? result : undefined;
  async function lookup() {
    if (!slug) {
      setResult({ slug, message: t('enterYourOrganizationAboveToFind') });
      return;
    }
    setBusy(true);
    try {
      const providers = await getSignInOptions(slug);
      setResult({
        slug,
        providers,
        message: providers.length
          ? undefined
          : t('noEnabledIdentityProviderIsAvailable'),
      });
    } catch {
      setResult({
        slug,
        message: t('couldNotRetrieveSignInOptions'),
      });
    } finally {
      setBusy(false);
    }
  }
  return (
    
    <div className="mt-3 space-y-3">
      <Button type="button" variant="outline" className="w-full" isLoading={busy} onClick={lookup}>
        {t('enterpriseSignIn')}
      </Button>
      {options?.message && (
        
        <p role="status" className="text-sm text-secondary">
          {options.message}
        </p>
      )}
      {options?.providers?.map((provider) => (
        
        <a
          className="block text-sm font-semibold text-primary underline"
          key={provider.id}
          href={signInUrl(slug, provider.id)}
        >
          {t('continueWithName', { name: provider.name })}
        </a>
      ))}
    </div>
  );
}
