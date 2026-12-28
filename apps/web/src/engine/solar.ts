import { resortLocalTimeToUtcMs } from '../resortTime';
import type { SkiRun } from '../types/resort';
import type { TerrainHeightGrid } from './terrainDrape';

export type SunPhase = 'night' | 'dawn' | 'day' | 'golden' | 'dusk';
export type RunSunExposure = 'sunny' | 'glancing' | 'partial' | 'shaded' | 'night';

export interface SolarPosition {
  altitudeDeg: number;
  azimuthDeg: number; // Clockwise from True North: 0=N, 90=E, 180=S, 270=W
  /** Unit vector in Three.js UTM frame (+X East, +Y Up, -Z North) */
  sunDir: [number, number, number];
  isDaylight: boolean;
  phase: SunPhase;
}

export interface DaySunSchedule {
  sunriseHour: number;
  solarNoonHour: number;
  sunsetHour: number;
  maxAltitudeDeg: number;
  arcDirs: [number, number, number][];
}

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

/**
 * NOAA/Meeus solar ephemeris for a date and fractional hour in the resort's time zone.
 */
export function computeSolarPosition(
  latDeg: number,
  lonDeg: number,
  dateIso: string,
  hour: number,
  timeZone?: string
): SolarPosition {
  const utcMs = resortLocalTimeToUtcMs(dateIso, hour, timeZone);
  // Julian Day & Julian Centuries since J2000.0
  const jd = utcMs / 86400000 + 2440587.5;
  const n = jd - 2451545.0;

  // Mean longitude & mean anomaly (degrees)
  const L = ((280.460 + 0.9856474 * n) % 360 + 360) % 360;
  const g = (((357.528 + 0.9856003 * n) % 360) + 360) % 360;
  const gRad = g * DEG2RAD;

  // Ecliptic longitude & obliquity
  const lambda = L + 1.915 * Math.sin(gRad) + 0.020 * Math.sin(2 * gRad);
  const lambdaRad = lambda * DEG2RAD;
  const epsRad = (23.439 - 0.0000004 * n) * DEG2RAD;

  // Solar declination & right ascension
  const sinDec = Math.sin(epsRad) * Math.sin(lambdaRad);
  const decRad = Math.asin(Math.max(-1, Math.min(1, sinDec)));
  const raRad = Math.atan2(Math.cos(epsRad) * Math.sin(lambdaRad), Math.cos(lambdaRad));

  // Greenwich Mean Sidereal Time (degrees)
  const gmstDeg = (((280.46061837 + 360.98564736629 * n) % 360) + 360) % 360;
  const lmstRad = (((gmstDeg + lonDeg) % 360 + 360) % 360) * DEG2RAD;
  const hourAngleRad = lmstRad - raRad;

  const latRad = latDeg * DEG2RAD;
  const sinAlt =
    Math.sin(latRad) * Math.sin(decRad) +
    Math.cos(latRad) * Math.cos(decRad) * Math.cos(hourAngleRad);
  const altRad = Math.asin(Math.max(-1, Math.min(1, sinAlt)));

  // Azimuth clockwise from True North (0=N, 90=E, 180=S, 270=W)
  const azRad = Math.atan2(
    -Math.sin(hourAngleRad),
    Math.tan(decRad) * Math.cos(latRad) - Math.sin(latRad) * Math.cos(hourAngleRad)
  );
  const azimuthDeg = ((azRad * RAD2DEG) % 360 + 360) % 360;
  const altitudeDeg = altRad * RAD2DEG;

  const cosAlt = Math.cos(altRad);
  const azFromNorthRad = azimuthDeg * DEG2RAD;
  const sunX = cosAlt * Math.sin(azFromNorthRad);
  const sunY = Math.sin(altRad);
  const sunZ = -cosAlt * Math.cos(azFromNorthRad);

  let phase: SunPhase = 'day';
  if (altitudeDeg < -4) phase = 'night';
  else if (altitudeDeg < 2) phase = azimuthDeg < 180 ? 'dawn' : 'dusk';
  else if (altitudeDeg < 13) phase = 'golden';

  return {
    altitudeDeg: Number(altitudeDeg.toFixed(1)),
    azimuthDeg: Number(azimuthDeg.toFixed(1)),
    sunDir: [sunX, sunY, sunZ],
    isDaylight: altitudeDeg > -0.5,
    phase,
  };
}

export function computeDaySunSchedule(
  latDeg: number,
  lonDeg: number,
  dateIso: string,
  timeZone?: string
): DaySunSchedule {
  let sunriseHour = 7.5;
  let sunsetHour = 17.0;
  let solarNoonHour = 12.2;
  let maxAlt = -90;
  let prevAlt = -90;
  let foundRise = false;

  // Scan every 6 minutes across 04:00..22:00 local time. Uses the unrounded altitude: altitudeDeg is
  // rounded to 0.1°, which stays flat for half an hour around noon and made noon read early.
  for (let m = 4 * 60; m <= 22 * 60; m += 6) {
    const h = m / 60;
    const pos = computeSolarPosition(latDeg, lonDeg, dateIso, h, timeZone);
    const alt = Math.asin(Math.max(-1, Math.min(1, pos.sunDir[1]))) * RAD2DEG;
    if (alt > maxAlt) {
      maxAlt = alt;
      solarNoonHour = h;
    }
    if (!foundRise && prevAlt <= -0.5 && alt > -0.5) {
      const frac = (-0.5 - prevAlt) / Math.max(0.001, alt - prevAlt);
      sunriseHour = (m - 6 + frac * 6) / 60;
      foundRise = true;
    }
    if (foundRise && prevAlt > -0.5 && alt <= -0.5) {
      const frac = (prevAlt + 0.5) / Math.max(0.001, prevAlt - alt);
      sunsetHour = (m - 6 + frac * 6) / 60;
    }
    prevAlt = alt;
  }

  // Sample 36 arc directions from sunrise to sunset for the 3D sky trajectory line
  const arcDirs: [number, number, number][] = [];
  const steps = 36;
  for (let i = 0; i <= steps; i++) {
    const h = sunriseHour + ((sunsetHour - sunriseHour) * i) / steps;
    arcDirs.push(computeSolarPosition(latDeg, lonDeg, dateIso, h, timeZone).sunDir);
  }

  return {
    sunriseHour,
    solarNoonHour,
    sunsetHour,
    maxAltitudeDeg: Number(maxAlt.toFixed(1)),
    arcDirs,
  };
}

export function formatHourHHMM(hourFloat: number): string {
  const clamped = ((hourFloat % 24) + 24) % 24;
  let hh = Math.floor(clamped);
  let mm = Math.round((clamped - hh) * 60);
  if (mm === 60) {
    hh = (hh + 1) % 24;
    mm = 0;
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function getSolarSkiAdvice(params: {
  altitudeDeg: number;
  cloudCoverPct?: number | null;
  tempC?: number | null;
  uvIndex?: number | null;
  hour: number;
}): { tone: 'sun' | 'warn' | 'night' | 'info'; text: string } {
  const { altitudeDeg, cloudCoverPct, tempC, uvIndex, hour } = params;
  if (altitudeDeg <= -1) {
    return { tone: 'night', text: '太阳已落山 · 夜场灯光与星空氛围' };
  }
  if (typeof uvIndex === 'number' && uvIndex >= 6) {
    return {
      tone: 'warn',
      text: `紫外线强（UV ${uvIndex.toFixed(1)}）叠加雪面反光 · 建议墨片雪镜与高倍防晒`,
    };
  }
  if (typeof cloudCoverPct === 'number' && cloudCoverPct >= 75) {
    return {
      tone: 'warn',
      text: `云量 ${Math.round(cloudCoverPct)}% · 易出现平光，建议换增光/高透光雪镜`,
    };
  }
  if (
    typeof tempC === 'number' &&
    tempC >= -3 &&
    hour >= 12 &&
    (cloudCoverPct === null || cloudCoverPct === undefined || cloudCoverPct < 45)
  ) {
    return { tone: 'warn', text: '午后强日照升温 · 阳坡雪面易变软，优先滑阴坡' };
  }
  if (typeof cloudCoverPct === 'number' && cloudCoverPct < 35) {
    const uvNote = typeof uvIndex === 'number' && uvIndex >= 2 ? ` · UV ${uvIndex.toFixed(1)}` : '';
    return {
      tone: 'sun',
      text: `晴空直射（云量 ${Math.round(cloudCoverPct)}%${uvNote}）· 阳坡暖和、注意防晒护目`,
    };
  }
  if (typeof cloudCoverPct === 'number') {
    return { tone: 'info', text: `多云间晴（云量 ${Math.round(cloudCoverPct)}%）· 光影柔和舒适` };
  }
  return { tone: 'sun', text: '天文日照模拟 · 拖动查看一天阴阳坡变化' };
}

/**
 * Turns a direction measured from true north (computeSolarPosition's sunDir) into the scene frame,
 * whose -Z axis is UTM grid north. gridBearingDeg comes from trueNorthGridBearingDeg.
 */
export function rotateToGridNorth(
  [x, y, z]: readonly [number, number, number],
  gridBearingDeg: number
): [number, number, number] {
  const t = gridBearingDeg * DEG2RAD;
  const c = Math.cos(t);
  const s = Math.sin(t);
  return [x * c - z * s, y, z * c + x * s];
}

/**
 * Direction for the scene's sun light. The terrain is drawn with heights multiplied by the vertical
 * exaggeration; scaling the light's vertical component by the same factor makes the exaggerated
 * terrain lit and shadowed exactly where the real terrain is.
 */
export function sceneSunLightDir(
  sunDir: readonly [number, number, number],
  gridBearingDeg: number,
  verticalExaggeration: number
): [number, number, number] {
  const [x, y, z] = rotateToGridNorth(sunDir, gridBearingDeg);
  const ys = y * verticalExaggeration;
  const len = Math.hypot(x, ys, z) || 1;
  return [x / len, ys / len, z / len];
}

/** Terrain heights in real metres for the run sun check, read from the drawn terrain grid. */
export interface SunTerrain {
  /** Real height in metres above the resort base, or NaN outside the terrain. */
  heightAt(x: number, z: number): number;
  /** Highest terrain point in real metres: a ray above it can no longer be blocked. */
  readonly maxHeightM: number;
  /** trueNorthGridBearingDeg at the resort centre. */
  readonly gridBearingDeg: number;
}

const terrainMaxY = new WeakMap<TerrainHeightGrid, number>();

/** Wraps the drawn terrain grid (scene heights = metres × exaggeration) as real-metre terrain. */
export function createSunTerrain(
  grid: TerrainHeightGrid,
  verticalExaggeration: number,
  gridBearingDeg: number
): SunTerrain {
  let maxY = terrainMaxY.get(grid);
  if (maxY === undefined) {
    maxY = -Infinity;
    for (let i = 0; i < grid.ys.length; i++) if (grid.ys[i] > maxY) maxY = grid.ys[i];
    terrainMaxY.set(grid, maxY);
  }
  const vex = verticalExaggeration > 0 ? verticalExaggeration : 1;
  const { size, minX, minZ, ys } = grid;
  const ku = (size - 1) / (grid.maxX - minX);
  const kv = (size - 1) / (grid.maxZ - minZ);
  return {
    maxHeightM: maxY / vex,
    gridBearingDeg,
    heightAt(x: number, z: number): number {
      const u = (x - minX) * ku;
      const v = (z - minZ) * kv;
      if (!(u >= 0 && v >= 0 && u <= size - 1 && v <= size - 1)) return NaN;
      const i0 = Math.min(size - 2, Math.floor(u));
      const j0 = Math.min(size - 2, Math.floor(v));
      const fu = u - i0;
      const fv = v - j0;
      const r0 = j0 * size + i0;
      const r1 = r0 + size;
      const top = ys[r0] + (ys[r0 + 1] - ys[r0]) * fu;
      const bottom = ys[r1] + (ys[r1 + 1] - ys[r1]) * fu;
      return (top + (bottom - top) * fv) / vex;
    },
  };
}

/** The sun is "on" a slope once it is more than ~5.7° above it, and shines directly above ~11.5°. */
const SUN_LIT_MIN_SIN = 0.1;
const SUN_DIRECT_MIN_SIN = 0.2;
const SUN_NORMAL_EPS_M = 14;
const SUN_RAY_STEP_M = 10;
const SUN_RIDGE_TOLERANCE_M = 4;

export interface RunSunExposureResult {
  status: RunSunExposure;
  label: string;
  /** Share of the run's points the sun reaches (more than ~5.7° above the slope, not behind terrain). */
  sunlitRatio: number;
  /** Share of the run's points where the sun is also more than ~11.5° above the slope. */
  directRatio: number;
}

/**
 * Whether the sun reaches a run, checked at every point of the run on real (not exaggerated)
 * terrain heights. At each point the slope must face the sun, and a ray toward the sun must clear
 * the terrain all the way to the edge of the map. Checked against USGS lidar at four Washington
 * resorts (411 runs, 4932 cases), this labels 94.4% of cases like the lidar does; the previous
 * check (7 points, exaggerated heights, rays to 1.2 km) labelled 89.4%.
 *
 * Mostly lit runs are "向阳直晒" when at least half of the lit points get the sun more than
 * ~11.5° above the slope, otherwise "斜照" (the sun only grazes them).
 */
export function computeRunSunExposure(
  run: SkiRun,
  sun: SolarPosition,
  terrain: SunTerrain
): RunSunExposureResult {
  if (!sun.isDaylight || sun.altitudeDeg <= 1) {
    return { status: 'night', label: '日落后', sunlitRatio: 0, directRatio: 0 };
  }

  const [sx, sy, sz] = rotateToGridNorth(sun.sunDir, terrain.gridBearingDeg);
  const horizSun = Math.max(0.001, Math.hypot(sx, sz));
  const stepDx = sx / horizSun;
  const stepDz = sz / horizSun;
  const tanAlt = sy / horizSun;
  const eps = SUN_NORMAL_EPS_M;

  let total = 0;
  let litCount = 0;
  let directCount = 0;
  for (const segment of run.segments) {
    for (const p of segment.points) {
      const x = p[0];
      const z = p[2];
      const h0 = terrain.heightAt(x, z);
      if (Number.isNaN(h0)) continue;
      total++;

      // 1. The slope must face the sun (central difference at ±14 m, off-map neighbours flat).
      const at = (px: number, pz: number) => {
        const h = terrain.heightAt(px, pz);
        return Number.isNaN(h) ? h0 : h;
      };
      const nx = -(at(x + eps, z) - at(x - eps, z)) / (2 * eps);
      const nz = -(at(x, z + eps) - at(x, z - eps)) / (2 * eps);
      const dot = (nx * sx + sy + nz * sz) / Math.hypot(nx, 1, nz);
      if (dot <= SUN_LIT_MIN_SIN) continue;

      // 2. Nothing may rise above the ray toward the sun before it leaves the map or clears every summit.
      let occluded = false;
      for (let d = SUN_RAY_STEP_M; ; d += SUN_RAY_STEP_M) {
        const rayH = h0 + tanAlt * d;
        if (rayH > terrain.maxHeightM + SUN_RIDGE_TOLERANCE_M) break;
        const h = terrain.heightAt(x + stepDx * d, z + stepDz * d);
        if (Number.isNaN(h)) break;
        if (h > rayH + SUN_RIDGE_TOLERANCE_M) {
          occluded = true;
          break;
        }
      }
      if (occluded) continue;
      litCount++;
      if (dot > SUN_DIRECT_MIN_SIN) directCount++;
    }
  }

  if (total === 0) {
    return { status: 'partial', label: '半阴半阳', sunlitRatio: 0.5, directRatio: 0 };
  }
  const sunlitRatio = litCount / total;
  const directRatio = directCount / total;
  if (sunlitRatio >= 0.65) {
    return directRatio * 2 >= sunlitRatio
      ? { status: 'sunny', label: '向阳直晒', sunlitRatio, directRatio }
      : { status: 'glancing', label: '斜照', sunlitRatio, directRatio };
  }
  if (sunlitRatio >= 0.25) {
    return { status: 'partial', label: '半阴半阳', sunlitRatio, directRatio };
  }
  return { status: 'shaded', label: '山脊背阴', sunlitRatio, directRatio };
}

/** Badge text: the label plus how much of the run the sun reaches. */
export function formatRunSunExposure(result: Pick<RunSunExposureResult, 'status' | 'label' | 'sunlitRatio'>): string {
  if (result.status === 'night') return result.label;
  return `${result.label} · ${Math.round(result.sunlitRatio * 100)}% 路段晒到`;
}
