'use client';

import { useTranslations } from 'next-intl';

import { useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import WorkspaceAssistant from '@/components/assistant/workspace-assistant';
import { Sidebar } from '@/components/layout/sidebar';
import { WorkspaceBreadcrumbProvider } from '@/components/layout/workspace-breadcrumbs';
import { Header } from '@/components/layout/header';
import { useRequireSession } from '@/hooks/useRequireSession';
import { isPortalUser } from '@/lib/portal';


export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const t = useTranslations('layout.view');
  const router = useRouter();
  const pathname = usePathname();
  const { ready, isAuthenticated, user } = useRequireSession();
  const portalOnly = isPortalUser(user);
  // A CAB invitation is addressed to one person, so it opens for anyone, without the workspace around it.
  const invitation = !!pathname?.startsWith('/my-work/cab/');

  useEffect(() => {
    if (ready && portalOnly && !invitation) router.replace('/portal');
  }, [ready, portalOnly, invitation, router]);

  if (!ready) {
    return (
      
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-4">
          <div className="animate-spin rounded-full h-9 w-9 border-2 border-border border-t-primary"></div>
          <p className="text-sm text-muted">{t('loading')}</p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated || (portalOnly && !invitation)) {
    return null;
  }

  if (portalOnly) {
    return (
      
      <main className="mx-auto max-w-3xl space-y-4 p-4">
        <Link href="/portal" className="text-sm text-primary underline">{t('backToTheHelpCentre')}</Link>
        {children}
      </main>
    );
  }

  return (
    
    <div className="workspace">
      <a href="#workspace-main" className="skip-workspace">{t('skipToContent')}</a>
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
