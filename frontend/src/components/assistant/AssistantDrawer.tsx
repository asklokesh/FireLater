'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { Sparkles, X } from 'lucide-react';
import { useAssistantStore } from '@/stores/assistant';
import { AssistantChat } from './AssistantChat';

/** Floating button and slide-in panel, available on every dashboard page (⌘J / Ctrl+J). */
export function AssistantDrawer() {
  const pathname = usePathname();
  const open = useAssistantStore((state) => state.open);
  const setOpen = useAssistantStore((state) => state.setOpen);
  const onAssistantPage = pathname === '/assistant';

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setOpen(!useAssistantStore.getState().open);
      } else if (e.key === 'Escape') {
        setOpen(false);
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [setOpen]);

  if (onAssistantPage) return null;

  if (!open) {
    return (
      <button
        type="button"
        aria-label="Open assistant"
        title="Assistant (⌘J)"
        onClick={() => setOpen(true)}
        className="assistant-orb fixed bottom-5 right-5 z-40 h-14 w-14 rounded-full flex items-center justify-center text-white"
      >
        <Sparkles className="h-6 w-6" />
      </button>
    );
  }

  return (
    <aside
      aria-label="Assistant"
      className="glass glass-panel assistant-drawer fixed inset-y-3 right-3 z-50 w-[420px] max-w-[calc(100vw-1.5rem)] rounded-3xl overflow-hidden"
    >
      <AssistantChat
        actions={
          <button
            type="button"
            aria-label="Close assistant"
            onClick={() => setOpen(false)}
            className="p-2 rounded-full text-muted hover:text-foreground hover:bg-surface-hover"
          >
            <X className="h-4 w-4" />
          </button>
        }
      />
    </aside>
  );
}
