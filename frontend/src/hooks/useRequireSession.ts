'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { useAuthStore } from '@/stores/auth';
import { rememberCabInvitation } from '@/lib/cab-invitation-return';

const emptySubscribe = () => () => {};

/** Checks the session and sends a signed-out visitor to sign in. */
export function useRequireSession() {
  const router = useRouter();
  const { user, isAuthenticated, isLoading, checkAuth, _hasHydrated } = useAuthStore();
  const isClient = useSyncExternalStore(emptySubscribe, () => true, () => false);

  useEffect(() => {
    if (_hasHydrated) {
      checkAuth();
    }
  }, [checkAuth, _hasHydrated]);

  useEffect(() => {
    if (_hasHydrated && !isLoading && !isAuthenticated) {
      rememberCabInvitation(window.location.pathname);
      router.replace('/login');
    }
  }, [isAuthenticated, isLoading, router, _hasHydrated]);

  return { user, isAuthenticated, ready: isClient && _hasHydrated && !isLoading };
}
