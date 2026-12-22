'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { rememberCabInvitation } from '@/lib/cab-invitation-return';
import WorkspaceAssistant from '@/components/assistant/workspace-assistant';
import { Sidebar } from '@/components/layout/sidebar';
import { WorkspaceBreadcrumbProvider } from '@/components/layout/workspace-breadcrumbs';
import { Header } from '@/components/layout/header';
import { useAuthStore } from '@/stores/auth';

const emptySubscribe = () => () => {};
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const { isAuthenticated, isLoading, checkAuth, _hasHydrated } = useAuthStore();
  const isClient = useSyncExternalStore(emptySubscribe, getClientSnapshot, getServerSnapshot);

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

  if (!isClient || !_hasHydrated || isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-4">
          <div className="animate-spin rounded-full h-9 w-9 border-2 border-border border-t-primary"></div>
          <p className="text-sm text-muted">Loading...</p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return null;
  }

  return (
    <div className="workspace">
      <a href="#workspace-main" className="skip-workspace">Skip to content</a>
      <Sidebar />
      <div className="workspace-body">
        <WorkspaceBreadcrumbProvider>
        <Header />
        <main id="workspace-main" tabIndex={-1} className="workspace-main">
          {children}
        </main>
        </WorkspaceBreadcrumbProvider>
        <WorkspaceAssistant />
      </div>
    </div>
  );
}
