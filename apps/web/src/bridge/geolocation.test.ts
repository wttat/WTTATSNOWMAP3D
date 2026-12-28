import { describe, expect, it } from 'vitest';
import { matchTrailOrLift } from './geolocation';
import type { ResortData } from '../types/resort';

const mockResort = {
  id: 'wanlong',
  runs: [
    {
      id: 'run-gold',
      code: '7',
      nameZh: '7 金龙道',
      nameEn: 'Golden Dragon',
      segments: [
        {
          difficulty: 'advanced',
          points: [
            [0, 300, 0, 2000, 18.0, 0],
            [0, 240, 100, 1950, 22.0, 112],
          ],
        },
      ],
    },
  ],
  lifts: [
    {
      id: 'lift-1',
      nameZh: '一索（金龙箱式）',
      cableUp: [
        [15, 245, 100],
        [15, 315, 0],
      ],
    },
  ],
} as unknown as ResortData;

describe('trail-level GPS spatial matcher', () => {
  it('matches skier directly on a run segment and interpolates local slope', () => {
    const m = matchTrailOrLift(4, 50, mockResort, -3.0);
    expect(m.kind).toBe('run');
    expect(m.id).toBe('run-gold');
    expect(m.name).toBe('金龙道');
    expect(m.slopeDeg).toBe(20.0);
    expect(m.distanceM).toBe(4);
  });

  it('disambiguates riding a lift when ascending near a lift cable overlapping a run', () => {
    const m = matchTrailOrLift(12, 50, mockResort, +4.2);
    expect(m.kind).toBe('lift');
    expect(m.id).toBe('lift-1');
    expect(m.name).toBe('一索');
  });

  it('never reports riding a lift that is only proposed', () => {
    const planned = {
      ...mockResort,
      lifts: mockResort.lifts.map((lift) => ({ ...lift, status: 'proposed' as const })),
    } as ResortData;
    const m = matchTrailOrLift(12, 50, planned, +4.2);
    expect(m.kind).toBe('run');
    expect(m.id).toBe('run-gold');
  });

  it('reports nearby when 40-120m away and off_piste beyond 120m', () => {
    const near = matchTrailOrLift(80, 50, mockResort, 0);
    expect(near.kind).toBe('nearby');
    expect(near.name).toBe('金龙道');

    const far = matchTrailOrLift(300, 50, mockResort, 0);
    expect(far.kind).toBe('off_piste');
  });
});
