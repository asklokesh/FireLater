'use client';

import { useCallback, useEffect, useEffectEvent, useMemo, useState } from 'react';

/** Keep results and errors tied to the active filters, tab and refresh. */
export function useAdminLoad<T>(
  fetchData: () => Promise<T>,
  onData: (result: T) => void,
  onError: (error: unknown) => void,
  enabled = true,
) {
  const [revision, setRevision] = useState(0);
  const request = useMemo(() => ({ fetchData, enabled, revision }), [fetchData, enabled, revision]);
  const [settled, setSettled] = useState<typeof request | null>(null);
  const receive = useEffectEvent(onData);
  const fail = useEffectEvent(onError);

  useEffect(() => {
    if (!request.enabled) return;
    let current = true;
    async function load() {
      try {
        const data = await request.fetchData();
        if (current) receive(data);
      } catch (error) {
        if (current) fail(error);
      } finally {
        if (current) setSettled(request);
      }
    }
    void load();
    return () => { current = false; };
  }, [request]);

  const reload = useCallback(() => setRevision(value => value + 1), []);
  return { loading: enabled && settled !== request, reload };
}
