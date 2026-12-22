'use client';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { getSignInOptions, signInUrl, type Provider } from '@/lib/sso';

export function EnterpriseSignIn({ organization }: { organization: string }) {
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
      setResult({ slug, message: 'Enter your organization above to find its identity providers.' });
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
          : 'No enabled identity provider is available for this organization.',
      });
    } catch {
      setResult({
        slug,
        message: 'Could not retrieve sign-in options. Check the organization and try again.',
      });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mt-3 space-y-3">
      <Button type="button" variant="outline" className="w-full" isLoading={busy} onClick={lookup}>
        Enterprise sign-in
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
          Continue with {provider.name}
        </a>
      ))}
    </div>
  );
}
