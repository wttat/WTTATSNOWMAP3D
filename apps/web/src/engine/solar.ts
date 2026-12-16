import type { SkiRun } from '../types/resort';
import type { TerrainHeightSampler } from './TrailLayer';

export type SunPhase = 'night' | 'dawn' | 'day' | 'golden' | 'dusk';
export type RunSunExposure = 'sunny' | 'partial' | 'shaded' | 'night';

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
 * Pure NOAA/Meeus solar position ephemeris (< 0.5° error across China ski latitudes).
 * Accepts dateIso ("YYYY-MM-DD") and Beijing Time (UTC+8) fractional hour [0, 24].
 */
export function computeSolarPosition(
  latDeg: number,
  lonDeg: number,
  dateIso: string,
  beijingHour: number
): SolarPosition {
  const [yr, mo, dy] = dateIso.split('-').map(Number);
  const utcMs = Date.UTC(yr || 2026, (mo || 12) - 1, dy || 16, 0, 0, 0) + (beijingHour - 8) * 3600 * 1000;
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
  dateIso: string
): DaySunSchedule {
  let sunriseHour = 7.5;
  let sunsetHour = 17.0;
  let solarNoonHour = 12.2;
  let maxAlt = -90;
  let prevAlt = -90;
  let foundRise = false;

  // Scan every 6 minutes across 04:00..22:00 Beijing Time
  for (let m = 4 * 60; m <= 22 * 60; m += 6) {
    const h = m / 60;
    const pos = computeSolarPosition(latDeg, lonDeg, dateIso, h);
    if (pos.altitudeDeg > maxAlt) {
      maxAlt = pos.altitudeDeg;
      solarNoonHour = h;
    }
    if (!foundRise && prevAlt <= -0.5 && pos.altitudeDeg > -0.5) {
      const frac = (-0.5 - prevAlt) / Math.max(0.001, pos.altitudeDeg - prevAlt);
      sunriseHour = (m - 6 + frac * 6) / 60;
      foundRise = true;
    }
    if (foundRise && prevAlt > -0.5 && pos.altitudeDeg <= -0.5) {
      const frac = (prevAlt + 0.5) / Math.max(0.001, prevAlt - pos.altitudeDeg);
      sunsetHour = (m - 6 + frac * 6) / 60;
    }
    prevAlt = pos.altitudeDeg;
  }

  // Sample 36 arc directions from sunrise to sunset for the 3D sky trajectory line
  const arcDirs: [number, number, number][] = [];
  const steps = 36;
  for (let i = 0; i <= steps; i++) {
    const h = sunriseHour + ((sunsetHour - sunriseHour) * i) / steps;
    arcDirs.push(computeSolarPosition(latDeg, lonDeg, dateIso, h).sunDir);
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
 * Evaluate whether a ski run is currently sunlit, partially shaded, or in ridge shadow
 * using real terrain heightfield normal + 8-step ridge occlusion raymarch.
 */
export function computeRunSunExposure(
  run: SkiRun,
  sun: SolarPosition,
  sampleHeight: TerrainHeightSampler
): { status: RunSunExposure; label: string; sunlitRatio: number } {
  if (!sun.isDaylight || sun.altitudeDeg <= 1) {
    return { status: 'night', label: '日落后', sunlitRatio: 0 };
  }

  const pts = run.segments.flatMap((s) => s.points);
  if (pts.length === 0) {
    return { status: 'partial', label: '半阴半阳', sunlitRatio: 0.5 };
  }

  const [sx, sy, sz] = sun.sunDir;
  const horizSun = Math.max(0.001, Math.hypot(sx, sz));
  const stepDx = sx / horizSun;
  const stepDz = sz / horizSun;
  const tanAlt = sy / horizSun;

  const sampleCount = Math.min(7, pts.length);
  let litCount = 0;

  for (let s = 0; s < sampleCount; s++) {
    const idx = Math.floor((s / Math.max(1, sampleCount - 1)) * (pts.length - 1));
    const p = pts[idx];
    const x = p[0];
    const z = p[2];
    const y0 = sampleHeight(x, z, p[1]);

    // 1. Local terrain normal facing check (central difference at ±14m)
    const eps = 14;
    const hE = sampleHeight(x + eps, z, y0);
    const hW = sampleHeight(x - eps, z, y0);
    const hS = sampleHeight(x, z + eps, y0);
    const hN = sampleHeight(x, z - eps, y0);
    const nx = -(hE - hW) / (2 * eps);
    const ny = 1;
    const nz = -(hS - hN) / (2 * eps);
    const nLen = Math.hypot(nx, ny, nz) || 1;
    const dot = (nx * sx + ny * sy + nz * sz) / nLen;
    if (dot <= 0.1) continue;

    // 2. Ridge occlusion raymarch toward the sun (60m .. 1200m)
    let occluded = false;
    for (const dist of [60, 140, 260, 420, 650, 920, 1200]) {
      const rx = x + stepDx * dist;
      const rz = z + stepDz * dist;
      const rayY = y0 + tanAlt * dist;
      const terrainY = sampleHeight(rx, rz, -1e6);
      if (terrainY > rayY + 4) {
        occluded = true;
        break;
      }
    }
    if (!occluded) litCount++;
  }

  const ratio = litCount / sampleCount;
  if (ratio >= 0.65) {
    return { status: 'sunny', label: '向阳直晒', sunlitRatio: ratio };
  }
  if (ratio >= 0.25) {
    return { status: 'partial', label: '半阴半阳', sunlitRatio: ratio };
  }
  return { status: 'shaded', label: '山脊背阴', sunlitRatio: ratio };
}
