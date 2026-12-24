'use client';

import { useTranslations } from 'next-intl';

import { useEffect, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { watchApi, type WatchState } from '@/lib/api';

/** Watch or unwatch a ticket. Watchers are notified of public comments and status changes. */
export function WatchButton({ resource, id }: { resource: 'issues' | 'requests'; id: string }) {
  const t = useTranslations('shared.watchButton');
  const [state, setState] = useState<WatchState | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;
    const load = async () => {
      try {
        const loaded = await watchApi.get(resource, id);
        if (current) setState(loaded);
      } catch {
        // Without the current state there is nothing safe to offer.
        if (current) setState(null);
      }
    };
    void load();
    return () => {
      current = false;
    };
  }, [resource, id]);

  if (!state) return null;

  const toggle = async () => {
    setSaving(true);
    setFailed(false);
    try {
      setState(await watchApi.set(resource, id, !state.watching));
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  const Icon = state.watching ? EyeOff : Eye;

  return (
    
    <div className="flex items-center space-x-2">
      {failed && (
        
        <span role="alert" className="text-sm text-error">
          {t('couldNotUpdate')}
        </span>
      )}
      <Button variant="outline" onClick={toggle} disabled={saving} aria-pressed={state.watching}>
        <Icon className="h-4 w-4 me-2" />
        {state.watching ? t('unwatch') : t('watch')} ({state.watcherCount})
      </Button>
    </div>
  );
}
