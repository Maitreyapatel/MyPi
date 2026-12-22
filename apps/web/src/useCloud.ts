// What syncs (0.20), as the pages and the rail read it. Apart from today/cloud.tsx, so what builds the
// shell's data needs no page.
import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import { onEvent } from './store.js';
import type { CloudStatus } from './sync.js';

/** What syncs (0.20), read again when the sync changes something. */
export function useCloud() {
  const [cloud, setCloud] = useState<CloudStatus | null>(null);
  const load = useCallback(
    () => void api<CloudStatus>('cloud/status').then(setCloud, () => {}),
    [],
  );
  useEffect(() => {
    load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onEvent((e) => {
      if (e.type !== 'team.changed') return;
      clearTimeout(timer);
      timer = setTimeout(load, 500);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [load]);
  return { cloud, setCloud, load };
}
