import { useEffect, useState } from 'react';

import type { OfficePresenceSnapshot } from '../../../core/src/officePresence.js';
import { isBrowserRuntime } from '../runtime.js';
import { transport } from '../transport/index.js';

const REFRESH_MS = 2000;
const SETTLE_MS = 250;

export function useOfficePresence() {
  const [presence, setPresence] = useState<OfficePresenceSnapshot | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!isBrowserRuntime || import.meta.env.DEV) return;
    const controller = new AbortController();
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const response = await fetch('/api/office/presence', { signal: controller.signal });
        if (response.status === 404) return;
        if (!response.ok) throw new Error();
        const next: OfficePresenceSnapshot = await response.json();
        if (!controller.signal.aborted) {
          setPresence(next);
          setError('');
        }
      } catch {
        if (!controller.signal.aborted)
          setError('No se puede actualizar el estado de las sesiones.');
      } finally {
        pending = false;
      }
    };
    void refresh();
    const interval = setInterval(() => void refresh(), REFRESH_MS);
    // Browsers slow timers down in background tabs, exactly when a notification matters.
    let soon: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = transport.onMessage((message) => {
      if (message.type !== 'agentToolPermission' && message.type !== 'agentStatus') return;
      clearTimeout(soon);
      soon = setTimeout(() => void refresh(), SETTLE_MS);
    });
    return () => {
      unsubscribe();
      clearTimeout(soon);
      clearInterval(interval);
      controller.abort();
    };
  }, []);
  return { presence, error };
}
