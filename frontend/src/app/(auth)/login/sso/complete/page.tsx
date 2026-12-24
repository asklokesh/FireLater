'use client';

import { useTranslations } from 'next-intl';

import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { destinationAfterSignIn } from '@/lib/cab-invitation-return';
import { homeFor } from '@/lib/portal';
import { useAuthStore } from '@/stores/auth';
import { AuthShell } from '@/components/auth/AuthShell';
import { finishEnterpriseSignIn } from '@/lib/sso';

function Complete() {
  const t = useTranslations('auth.loginSsoComplete');
  const router = useRouter();
  const failed = useSearchParams().has('error');
  const [error, setError] = useState(false);
  useEffect(() => {
    if (failed) return;
    let active = true;
    finishEnterpriseSignIn()
      .then(() => {
        if (active) router.replace(destinationAfterSignIn(homeFor(useAuthStore.getState().user)));
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [failed, router]);
  return (
    
    <AuthShell>
      <header>
        <h1>{t('enterpriseSignIn')}</h1>
      </header>
      {failed || error ? (
        
        <div className="space-y-4">
          <p role="alert">{t('theSignInSessionExpiredOr')}</p>
          <Link href="/login" className="text-primary underline">
            {t('returnToSignIn')}
          </Link>
        </div>
      ) : (
        
        <p role="status">{t('openingYourWorkspace')}</p>
      )}
    </AuthShell>
  );
}
export default function SignInCompletePage() {
  const t = useTranslations('auth.loginSsoComplete');
  return (
    
    <Suspense
      fallback={
        
        <AuthShell>
          <p role="status">{t('openingYourWorkspace')}</p>
        </AuthShell>
      }
    >
      <Complete />
    </Suspense>
  );
}
