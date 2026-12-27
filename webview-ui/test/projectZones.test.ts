import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { automaticZone } from '../src/office/engine/seatPlacement.js';
import { fitZoom } from '../src/office/toolUtils.js';
import type { OfficeLayout } from '../src/office/types.js';

const zone = (freeSeats: number, ...folders: string[]) => ({
  freeSeats,
  folders: new Set(folders),
});

describe('project zones', () => {
  it('keeps a project together, then prefers an empty zone, then the least shared', () => {
    const zones = new Map([
      ['1', zone(2, 'shop', 'api')],
      ['2', zone(3, 'report')],
      ['3', zone(6)],
    ]);
    expect(automaticZone(zones, 'shop')).toBe('1');
    expect(automaticZone(zones, 'new')).toBe('3');
    zones.set('3', zone(0, 'other'));
    expect(automaticZone(zones, 'new')).toBe('2');
  });

  it('never picks a full zone', () => {
    expect(automaticZone(new Map([['1', zone(0, 'shop')]]), 'shop')).toBeNull();
    expect(automaticZone(new Map(), 'shop')).toBeNull();
  });
});

describe('default office', () => {
  const layout = JSON.parse(
    readFileSync(new URL('../public/assets/default-layout-1.json', import.meta.url), 'utf8'),
  ) as OfficeLayout;

  it('gives each of the three zones six desks', () => {
    const seats = layout.furniture.filter((item) => item.type === 'CUSHIONED_BENCH');
    const perZone = seats.map((item) => layout.areaTiles![item.row * layout.cols + item.col]);
    for (const area of layout.areas!)
      expect(perZone.filter((label) => label === area.label)).toHaveLength(6);
    expect(new Set(layout.furniture.map((item) => item.uid)).size).toBe(layout.furniture.length);
    expect(layout.tiles).toHaveLength(layout.cols * layout.rows);
  });

  it('is shown whole at the largest zoom that fits', () => {
    expect(fitZoom(layout, 1440, 820)).toBe(2);
    expect(fitZoom(layout, 300, 200)).toBe(1);
    expect(fitZoom(layout, 2520, 1400)).toBe(4);
  });
});
