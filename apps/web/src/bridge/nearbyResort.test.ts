import { describe, expect, it } from 'vitest';
import manifest from '../../public/resorts/manifest.json';
import type { ManifestResortEntry, ResortId } from '../types/resort';
import { distanceToFootprintM, findResortForPosition, NEARBY_RESORT_DISTANCE_M } from './nearbyResort';

const resorts = manifest.resorts as unknown as ManifestResortEntry[];
const METERS_PER_DEGREE_LAT = (Math.PI / 180) * 6371008.8;

// Map centres from each resort.json projection
const WANLONG = [40.958366, 115.38855] as const;
const GENTING = [40.949329, 115.417987] as const;
const WHISTLER = [50.080743, -122.926184] as const;
const BEIJING = [39.9042, 116.4074] as const;

function southOf(id: ResortId, meters: number): [number, number] {
  // Directly south of the southernmost footprint vertex, the nearest footprint point is that vertex
  const footprint = resorts.find((r) => r.id === id)!.footprint!;
  const [lat, lng] = footprint.reduce((a, b) => (b[0] < a[0] ? b : a));
  return [lat - meters / METERS_PER_DEGREE_LAT, lng];
}

describe('resort footprints in manifest.json', () => {
  it('lists a footprint for every resort that contains its own map centre', () => {
    expect(resorts).toHaveLength(18);
    for (const resort of resorts) {
      expect(resort.footprint?.length ?? 0, resort.id).toBeGreaterThanOrEqual(3);
    }
    expect(distanceToFootprintM(...WANLONG, resorts.find((r) => r.id === 'wanlong')!.footprint!)).toBe(0);
    expect(distanceToFootprintM(...GENTING, resorts.find((r) => r.id === 'genting')!.footprint!)).toBe(0);
  });
});

describe('picking the resort for a GPS position', () => {
  it('switches to the resort the user is at, also between neighbours Wanlong and Genting', () => {
    expect(findResortForPosition(...GENTING, resorts, 'wanlong')).toBe('genting');
    expect(findResortForPosition(...WANLONG, resorts, 'genting')).toBe('wanlong');
    expect(findResortForPosition(...WHISTLER, resorts, 'wanlong')).toBe('whistler-blackcomb');
  });

  it('keeps the current resort when the user is there', () => {
    expect(findResortForPosition(...WANLONG, resorts, 'wanlong')).toBe('wanlong');
  });

  it(`counts up to ${NEARBY_RESORT_DISTANCE_M / 1000} km from the runs and lifts as near`, () => {
    expect(findResortForPosition(...southOf('whistler-blackcomb', 1500), resorts, 'wanlong')).toBe('whistler-blackcomb');
    expect(findResortForPosition(...southOf('whistler-blackcomb', 2500), resorts, 'wanlong')).toBeNull();
    expect(findResortForPosition(...BEIJING, resorts, 'wanlong')).toBeNull();
  });

  it('keeps the current resort where two footprints overlap, and otherwise picks the nearest', () => {
    const square = (lat: number, lng: number, half: number): [number, number][] => [
      [lat - half, lng - half],
      [lat - half, lng + half],
      [lat + half, lng + half],
      [lat + half, lng - half],
    ];
    const pair = [
      { id: 'wanlong', footprint: square(41, 115, 0.01) },
      { id: 'genting', footprint: square(41, 115.015, 0.01) },
    ] as unknown as ManifestResortEntry[];
    expect(findResortForPosition(41, 115.0075, pair, 'wanlong')).toBe('wanlong');
    expect(findResortForPosition(41, 115.0075, pair, 'genting')).toBe('genting');
    expect(findResortForPosition(41, 115.022, pair, 'wanlong')).toBe('genting');
  });

  it('does nothing with a manifest from before footprints existed', () => {
    const old = resorts.map(({ footprint: _footprint, ...rest }) => rest) as ManifestResortEntry[];
    expect(findResortForPosition(...GENTING, old, 'wanlong')).toBeNull();
  });
});
