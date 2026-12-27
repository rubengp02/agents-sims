import { type ReactNode, useEffect, useRef } from 'react';

import { Button } from './ui/Button.js';

export function OfficeDialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    return () => previous?.focus();
  }, []);
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
      onClick={onClose}
    >
      <section
        ref={panel}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="pixel-panel bg-bg text-text p-12"
        style={{ width: 'min(640px, 95vw)', maxHeight: '85vh', overflowY: 'auto' }}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose();
          if (event.key !== 'Tab') return;
          const items = [
            ...(panel.current?.querySelectorAll<HTMLElement>(
              'button:not(:disabled), input:not(:disabled), summary',
            ) ?? []),
          ].filter((item) => item.offsetParent !== null);
          const index = items.indexOf(document.activeElement as HTMLElement);
          const leaving = event.shiftKey ? index <= 0 : index === items.length - 1;
          if (!leaving || !items.length) return;
          event.preventDefault();
          items[event.shiftKey ? items.length - 1 : 0].focus();
        }}
      >
        <h2>{title}</h2>
        {children}
        <Button onClick={onClose}>Volver a la oficina</Button>
      </section>
    </div>
  );
}
