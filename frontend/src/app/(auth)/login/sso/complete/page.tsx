'use client';

import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { destinationAfterSignIn } from '@/lib/cab-invitation-return';
import { homeFor } from '@/lib/portal';
import { useAuthStore } from '@/stores/auth';
import { AuthShell } from '@/components/auth/AuthShell';
import { finishEnterpriseSignIn } from '@/lib/sso';

function Complete() {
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
        <h1>Enterprise sign-in</h1>
      </header>
      {failed || error ? (
        <div className="space-y-4">
          <p role="alert">The sign-in session expired or your identity provider declined it.</p>
          <Link href="/login" className="text-primary underline">
            Return to sign in
          </Link>
        </div>
      ) : (
        <p role="status">Opening your workspace…</p>
      )}
    </AuthShell>
  );
}
export default function SignInCompletePage() {
  return (
    <Suspense
      fallback={
        <AuthShell>
          <p role="status">Opening your workspace…</p>
        </AuthShell>
      }
    >
      <Complete />
    </Suspense>
  );
}
