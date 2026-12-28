import { describe, expect, it } from 'vitest';
import { getResortLocalTime, resortLocalTimeToUtcMs } from '../resortTime';
import {
  computeDaySunSchedule,
  computeRunSunExposure,
  computeSolarPosition,
  createSunTerrain,
  formatHourHHMM,
  formatRunSunExposure,
  getSolarSkiAdvice,
  rotateToGridNorth,
  sceneSunLightDir,
} from './solar';
import type { TerrainHeightGrid } from './terrainDrape';
import type { SkiRun } from '../types/resort';

/** Drawn terrain grid (scene heights = real metres × exaggeration) spanning ±halfM around the origin. */
function terrainGrid(halfM: number, size: number, heightM: (x: number, z: number) => number, vex: number): TerrainHeightGrid {
  const ys = new Float32Array(size * size);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = -halfM + (2 * halfM * i) / (size - 1);
      const z = -halfM + (2 * halfM * j) / (size - 1);
      ys[j * size + i] = heightM(x, z) * vex;
    }
  }
  return { size, minX: -halfM, maxX: halfM, minZ: -halfM, maxZ: halfM, ys };
}

/** A run straight down the fall line through the origin (north to south), one point every 12 m. */
function runAlongZ(fromZ: number, toZ: number): SkiRun {
  const points = [];
  for (let z = fromZ; z <= toZ; z += 12) points.push([0, 0, z, 0, 0, z - fromZ]);
  return { segments: [{ difficulty: 'intermediate', points }] } as unknown as SkiRun;
}

describe('astronomical solar ephemeris across China ski regions', () => {
  it('places winter solar noon due South (~180° azimuth) and reflects Jilin vs Xinjiang longitude offset', () => {
    const chongliNoon = computeSolarPosition(40.96, 115.39, '2026-12-16', 12.3);
    expect(chongliNoon.isDaylight).toBe(true);
    expect(chongliNoon.azimuthDeg).toBeGreaterThan(165);
    expect(chongliNoon.azimuthDeg).toBeLessThan(195);
    expect(chongliNoon.altitudeDeg).toBeGreaterThan(22);
    expect(chongliNoon.altitudeDeg).toBeLessThan(30);

    const beidahuSched = computeDaySunSchedule(43.41, 126.62, '2026-12-16');
    const jikepulinSched = computeDaySunSchedule(48.61, 87.55, '2026-12-16');

    // Jilin (126.6E) rises and sets ~2.5+ hours earlier in Beijing Time than Xinjiang Altay (87.5E)
    expect(beidahuSched.sunriseHour).toBeLessThan(7.5);
    expect(beidahuSched.sunsetHour).toBeLessThan(16.5);
    expect(jikepulinSched.sunriseHour).toBeGreaterThan(9.0);
    expect(jikepulinSched.sunsetHour).toBeGreaterThan(17.5);
    expect(beidahuSched.arcDirs.length).toBe(37);
  });

  describe('Washington resort local solar time', () => {
    const pacific = 'America/Los_Angeles';

    it('places Crystal Mountain winter sunrise and sunset in local time and shifts sunrise for daylight saving', () => {
      const lat = 46.933;
      const lon = -121.487;
      const winter = computeDaySunSchedule(lat, lon, '2026-12-21', pacific);
      expect(winter.sunriseHour).toBeGreaterThan(7);
      expect(winter.sunriseHour).toBeLessThan(8);
      expect(winter.sunsetHour).toBeGreaterThan(16);
      expect(winter.sunsetHour).toBeLessThan(17);
      expect(computeSolarPosition(lat, lon, '2026-12-21', 12, pacific).isDaylight).toBe(true);

      const march7 = computeDaySunSchedule(lat, lon, '2026-03-07', pacific);
      const march8 = computeDaySunSchedule(lat, lon, '2026-03-08', pacific);
      expect(march8.sunriseHour - march7.sunriseHour).toBeGreaterThan(0.9);
      expect(march8.sunriseHour - march7.sunriseHour).toBeLessThan(1.05);
    });

    it('uses the resort calendar date and resolves missing or repeated hours on DST changes', () => {
      expect(getResortLocalTime(new Date('2026-12-21T02:00:00Z'), pacific)).toEqual({
        dateIso: '2026-12-20',
        hour: 18,
      });
      expect(resortLocalTimeToUtcMs('2026-03-08', 2.5, pacific)).toBe(Date.parse('2026-03-08T10:30:00Z'));
      expect(resortLocalTimeToUtcMs('2026-11-01', 1.5, pacific)).toBe(Date.parse('2026-11-01T08:30:00Z'));
    });
  });

  it('formats fractional hours cleanly as HH:MM and generates flat-light warning under heavy clouds', () => {
    expect(formatHourHHMM(7.5)).toBe('07:30');
    expect(formatHourHHMM(16.999)).toBe('17:00');

    const flatLight = getSolarSkiAdvice({
      altitudeDeg: 22,
      cloudCoverPct: 86,
      tempC: -12,
      hour: 11,
    });
    expect(flatLight.tone).toBe('warn');
    expect(flatLight.text).toContain('平光');
  });

});

describe('solar noon', () => {
  it('finds the true noon instead of the first step of the rounded altitude plateau', () => {
    // Xinjiang and Jilin run on Beijing time far from 120°E; noon is not 12:30 there.
    const noon = (lat: number, lon: number) =>
      formatHourHHMM(computeDaySunSchedule(lat, lon, '2026-12-28', 'Asia/Shanghai').solarNoonHour);
    expect(noon(48.6, 87.55)).toBe('14:12'); // Jikepulin
    expect(noon(43.42, 126.62)).toBe('11:36'); // Beidahu
    expect(noon(40.96, 115.39)).toBe('12:18'); // Wanlong
  });
});

describe('run sun exposure on real terrain heights', () => {
  // Chongli winter noon: the sun stands ~26° high, due south (+Z in the scene).
  const noonSun = computeSolarPosition(40.96, 115.39, '2026-12-16', 12.3);
  const run = runAlongZ(-120, 120);

  it('labels an open run sunny and reports how much of it the sun reaches', () => {
    const flat = createSunTerrain(terrainGrid(2000, 161, () => 0, 1.2), 1.2, 0);
    const res = computeRunSunExposure(run, noonSun, flat);
    expect(res).toMatchObject({ status: 'sunny', label: '向阳直晒', sunlitRatio: 1, directRatio: 1 });
    expect(formatRunSunExposure(res)).toBe('向阳直晒 · 100% 路段晒到');
  });

  it('finds a ridge 3 km away, beyond the old 1.2 km search', () => {
    // A 2000 m wall 2.9-3.1 km south: the noon ray is only ~1.4 km up when it gets there.
    const wall = (_x: number, z: number) => (z > 2900 && z < 3100 ? 2000 : 0);
    const res = computeRunSunExposure(run, noonSun, createSunTerrain(terrainGrid(4000, 321, wall, 1.2), 1.2, 0));
    expect(res.status).toBe('shaded');
    expect(res.sunlitRatio).toBe(0);
  });

  it('judges slopes by real heights, not the exaggerated drawing', () => {
    // A 17° north-facing slope: the noon sun is ~9° above it in reality, a glancing light.
    const northFacing = (_x: number, z: number) => Math.tan((17 * Math.PI) / 180) * z;
    const grid = terrainGrid(2000, 201, northFacing, 1.25);
    expect(computeRunSunExposure(run, noonSun, createSunTerrain(grid, 1.25, 0)).status).toBe('glancing');
    // Read as if the drawn (1.25×) heights were real, the slope is ~21° and the sun only ~5° above it.
    expect(computeRunSunExposure(run, noonSun, createSunTerrain(grid, 1, 0)).status).toBe('shaded');

    const gentle = (_x: number, z: number) => Math.tan((8 * Math.PI) / 180) * z;
    const res = computeRunSunExposure(run, noonSun, createSunTerrain(terrainGrid(2000, 201, gentle, 1.25), 1.25, 0));
    expect(res.status).toBe('sunny');
  });

  it('calls a run glancing only when most of its lit stretch is grazed by the sun', () => {
    // North half of the run lies on a 17° north-facing slope, south half on flat ground.
    const mixed = (_x: number, z: number) => (z < 0 ? Math.tan((17 * Math.PI) / 180) * z : 0);
    const res = computeRunSunExposure(run, noonSun, createSunTerrain(terrainGrid(2000, 401, mixed, 1.2), 1.2, 0));
    expect(res.sunlitRatio).toBe(1);
    expect(res.directRatio).toBeGreaterThanOrEqual(0.5);
    expect(res.status).toBe('sunny');
  });

  it('turns true-north sun directions into the grid-north scene frame', () => {
    const [x, y, z] = rotateToGridNorth([0, 0, -1], 90);
    expect(x).toBeCloseTo(1);
    expect(y).toBe(0);
    expect(z).toBeCloseTo(0);

    // A wall to the south-west only blocks the sun once the azimuth is rotated toward it.
    const southWest = (x: number, z: number) => (x < -600 && x > -900 && z > 600 && z < 900 ? 1500 : 0);
    const terrain = (bearing: number) => createSunTerrain(terrainGrid(2000, 201, southWest, 1), 1, bearing);
    expect(computeRunSunExposure(run, noonSun, terrain(0)).status).toBe('sunny');
    expect(computeRunSunExposure(run, noonSun, terrain(45)).status).toBe('shaded');
  });

  it('steepens the scene light by the vertical exaggeration', () => {
    const [lx, ly, lz] = sceneSunLightDir(noonSun.sunDir, 0, 1.2);
    const [sx, sy, sz] = noonSun.sunDir;
    expect(Math.hypot(lx, ly, lz)).toBeCloseTo(1);
    expect(ly / Math.hypot(lx, lz)).toBeCloseTo((1.2 * sy) / Math.hypot(sx, sz));
  });

  it('reports night after sunset', () => {
    const night = computeSolarPosition(40.96, 115.39, '2026-12-16', 22);
    const flat = createSunTerrain(terrainGrid(2000, 41, () => 0, 1.2), 1.2, 0);
    const res = computeRunSunExposure(run, night, flat);
    expect(res.status).toBe('night');
    expect(formatRunSunExposure(res)).toBe('日落后');
  });
});
