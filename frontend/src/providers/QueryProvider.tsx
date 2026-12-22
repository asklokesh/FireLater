'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { useAuthStore } from '@/stores/auth';

function ScopedQueryProvider({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient({
    defaultOptions: { queries: { staleTime: 60_000, refetchOnWindowFocus: false, retry: 1 } },
  }));
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

export function QueryProvider({ children }: { children: ReactNode }) {
  const scope = useAuthStore(state => JSON.stringify([state.tenantSlug, state.user?.id]));
  useEffect(() => {
    const expireSession = () => useAuthStore.setState({
      user: null, tenantSlug: null, isAuthenticated: false, isLoading: false,
    });
    window.addEventListener('firelater:session-expired', expireSession);
    return () => window.removeEventListener('firelater:session-expired', expireSession);
  }, []);
  return <ScopedQueryProvider key={scope}>{children}</ScopedQueryProvider>;
}
