import type { MutableRefObject, RefObject } from 'react';
import { useCallback, useEffect, useRef } from 'react';

import { AUTO_FIT_TOOLBAR_PX } from '../constants.js';
import { fitZoom } from '../office/toolUtils.js';
import type { OfficeLayout } from '../office/types.js';

/** Keeps the whole office in view until the person zooms or edits. Returns the manual zoom. */
export function useAutoFit(options: {
  enabled: boolean;
  isEditing: boolean;
  containerRef: RefObject<HTMLDivElement | null>;
  /** Changes when the layout is replaced. */
  layout: OfficeLayout;
  setZoom: (zoom: number) => void;
  panRef: MutableRefObject<{ x: number; y: number }>;
}): (zoom: number) => void {
  const { enabled, isEditing, containerRef, layout, setZoom, panRef } = options;
  const manual = useRef(false);

  useEffect(() => {
    const container = containerRef.current;
    if (!enabled || isEditing || !container) return;
    const fit = () => {
      if (manual.current) return;
      const dpr = window.devicePixelRatio || 1;
      const bar = AUTO_FIT_TOOLBAR_PX * dpr;
      const { width, height } = container.getBoundingClientRect();
      if (!width || !height) return;
      setZoom(fitZoom(layout, width * dpr, height * dpr - bar));
      // Center in the space above the toolbar.
      panRef.current = { x: 0, y: -bar / 2 };
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(container);
    return () => observer.disconnect();
  }, [containerRef, enabled, isEditing, layout, panRef, setZoom]);

  return useCallback(
    (zoom: number) => {
      manual.current = true;
      setZoom(zoom);
    },
    [setZoom],
  );
}
