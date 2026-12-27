import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { OfficePresenceSnapshot } from '../../../core/src/officePresence.js';
import { attentionItems } from '../attention.js';

const SEEN_KEY = 'office-attention-seen';
const NOTIFY_KEY = 'office-attention-notify';
const SEEN_LIMIT = 200;

function stored<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T) ?? fallback;
  } catch {
    return fallback;
  }
}

function store(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private windows may refuse storage; the choice then lasts until the page closes.
  }
}

/** Pending items plus desktop notifications, which start only when the person turns them on. */
export function useAttention(presence: OfficePresenceSnapshot | null, onOpen: () => void) {
  const [seen, setSeen] = useState(() => stored<string[]>(SEEN_KEY, []));
  const [notify, setNotify] = useState(() => stored(NOTIFY_KEY, false));
  const supported = typeof Notification !== 'undefined';
  const permitted = supported && Notification.permission === 'granted';
  const items = useMemo(() => attentionItems(presence, new Set(seen)), [presence, seen]);

  const dismiss = useCallback((key: string) => {
    setSeen((previous) => {
      const next = [...previous, key].slice(-SEEN_LIMIT);
      store(SEEN_KEY, next);
      return next;
    });
  }, []);

  const toggleNotify = useCallback(async () => {
    const next = !(notify && permitted);
    if (next && (await Notification.requestPermission()) !== 'granted') {
      setNotify(false);
      return false;
    }
    store(NOTIFY_KEY, next);
    setNotify(next);
    return true;
  }, [notify, permitted]);

  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!presence) return;
    const previous = known.current;
    known.current = new Set(items.map((item) => item.key));
    // What was already there when the page opened is visible on screen: do not announce it.
    if (!previous || !notify || !permitted || document.hasFocus()) return;
    for (const item of items) {
      if (previous.has(item.key)) continue;
      const notification = new Notification(`${item.project}: ${item.label.toLowerCase()}`, {
        // The command stays in the office: notifications can show on a locked screen.
        body: item.who,
        tag: item.key,
      });
      notification.onclick = () => {
        window.focus();
        onOpen();
        notification.close();
      };
    }
  }, [items, notify, onOpen, permitted, presence]);

  useEffect(() => {
    if (!presence) return;
    const title = document.title.replace(/^\(\d+\) /, '');
    document.title = items.length ? `(${items.length}) ${title}` : title;
  }, [items.length, presence]);

  return { items, dismiss, supported, notifying: notify && permitted, toggleNotify };
}
