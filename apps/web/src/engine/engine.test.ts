import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { matchesDifficultyFilter, slopeDegToHex, slopeDegToRgb255 } from './colors';
import { pickFeatureAtScreenPoint } from './PickingService';
import { latLonToLocalScene, latLonToUtm } from './projection';
import type { ResortData, SkiRun } from '../types/resort';

describe('UTM 50N projection', () => {
  it('maps Wanlong center WGS-84 coordinates into Zone 50N meters consistently', () => {
    const { easting, northing } = latLonToUtm(40.962873, 115.394638, 50);
    expect(easting).toBeGreaterThan(360_000);
    expect(easting).toBeLessThan(370_000);
    expect(northing).toBeGreaterThan(4_530_000);
    expect(northing).toBeLessThan(4_540_000);

    const [x, y, z] = latLonToLocalScene(40.962873, 115.394638, 1800, {
      utmZone: 50,
      originE: easting,
      originN: northing,
      baseElevM: 1500,
      verticalExaggeration: 1.2,
      centerLat: 40.962873,
      centerLng: 115.394638,
    });
    expect(x).toBeCloseTo(0, 4);
    expect(z).toBeCloseTo(0, 4);
    expect(y).toBeCloseTo(360, 4);
  });
});

describe('slope heatmap & filters', () => {
  it('clamps extreme slopes and produces valid hex colors', () => {
    expect(slopeDegToRgb255(-10)).toEqual(slopeDegToRgb255(0));
    expect(slopeDegToRgb255(80)).toEqual(slopeDegToRgb255(45));
    expect(slopeDegToHex(18)).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('filters runs by beginner, intermediate, advanced, and night skiing', () => {
    const run = { difficulty: 'advanced', isLit: true } as SkiRun;
    expect(matchesDifficultyFilter(run, 'all')).toBe(true);
    expect(matchesDifficultyFilter(run, 'advanced')).toBe(true);
    expect(matchesDifficultyFilter(run, 'beginner')).toBe(false);
    expect(matchesDifficultyFilter(run, 'lit')).toBe(true);
  });
});

describe('wide-tolerance touch picking', () => {
  it('picks a run within 24px touch tolerance and misses far taps', () => {
    const camera = new THREE.PerspectiveCamera(45, 1, 1, 5000);
    camera.position.set(0, 0, 500);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();

    const mockResort = {
      lifts: [],
      runs: [
        {
          id: 'test-run-1',
          difficulty: 'intermediate',
          isLit: false,
          segments: [
            {
              difficulty: 'intermediate',
              points: [
                [-50, 0, 0, 1800, 15, 0],
                [50, 0, 0, 1750, 15, 100],
              ],
            },
          ],
        },
      ],
    } as unknown as ResortData;

    const rect = { left: 0, top: 0, width: 400, height: 400 } as DOMRect;
    const hit = pickFeatureAtScreenPoint(200, 210, rect, camera, mockResort, 'all', 24);
    expect(hit?.kind).toBe('run');
    expect(hit?.id).toBe('test-run-1');

    const miss = pickFeatureAtScreenPoint(20, 20, rect, camera, mockResort, 'all', 24);
    expect(miss).toBeNull();
  });
});
