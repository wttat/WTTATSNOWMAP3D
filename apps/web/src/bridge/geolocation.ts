import { latLonToLocalScene } from '../engine/projection';
import type { GpsPositionState, ResortData } from '../types/resort';

export interface SpatialMatch {
  kind: 'run' | 'lift' | 'nearby' | 'off_piste';
  id?: string;
  name?: string;
  slopeDeg?: number;
  distanceM: number;
  snappedY: number;
}

function projectPointToSegment2D(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): { distM: number; t: number } {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-4) {
    return { distM: Math.hypot(px - ax, pz - az), t: 0 };
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
  const cx = ax + t * dx;
  const cz = az + t * dz;
  return { distM: Math.hypot(px - cx, pz - cz), t };
}

/**
 * Trail-level spatial matcher using exact perpendicular distance to every run segment
 * and lift cable segment, with vertical movement direction disambiguation (ascending => lift).
 */
export function matchTrailOrLift(
  x: number,
  z: number,
  resort: ResortData,
  verticalTrendM = 0
): SpatialMatch {
  let bestRun: { id: string; name: string; distM: number; y: number; slopeDeg: number } | null = null;

  for (const run of resort.runs) {
    for (const seg of run.segments) {
      const pts = seg.points;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const { distM, t } = projectPointToSegment2D(x, z, a[0], a[2], b[0], b[2]);
        if (!bestRun || distM < bestRun.distM) {
          bestRun = {
            id: run.id,
            name: run.nameZh,
            distM,
            y: a[1] + (b[1] - a[1]) * t,
            slopeDeg: Number((a[4] + (b[4] - a[4]) * t).toFixed(1)),
          };
        }
      }
    }
  }

  let bestLift: { id: string; name: string; distM: number; y: number } | null = null;
  for (const lift of resort.lifts) {
    const pts = lift.cableUp;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const { distM, t } = projectPointToSegment2D(x, z, a[0], a[2], b[0], b[2]);
      if (!bestLift || distM < bestLift.distM) {
        bestLift = {
          id: lift.id,
          name: lift.nameZh.replace(/（.*）/, ''),
          distM,
          y: a[1] + (b[1] - a[1]) * t,
        };
      }
    }
  }

  const ascending = verticalTrendM >= 2.5;
  if (
    bestLift &&
    bestLift.distM <= 28 &&
    (ascending || !bestRun || bestLift.distM + 6 < bestRun.distM)
  ) {
    return {
      kind: 'lift',
      id: bestLift.id,
      name: bestLift.name,
      distanceM: Math.round(bestLift.distM),
      snappedY: bestLift.y,
    };
  }

  if (bestRun && bestRun.distM <= 38) {
    return {
      kind: 'run',
      id: bestRun.id,
      name: bestRun.name,
      slopeDeg: bestRun.slopeDeg,
      distanceM: Math.round(bestRun.distM),
      snappedY: bestRun.y,
    };
  }

  if (bestRun && bestRun.distM <= 120) {
    return {
      kind: 'nearby',
      id: bestRun.id,
      name: bestRun.name,
      slopeDeg: bestRun.slopeDeg,
      distanceM: Math.round(bestRun.distM),
      snappedY: bestRun.y,
    };
  }

  return {
    kind: 'off_piste',
    distanceM: bestRun ? Math.round(bestRun.distM) : 999,
    snappedY: bestRun ? bestRun.y : 0,
  };
}

interface DeviceOrientationEventiOS extends DeviceOrientationEvent {
  webkitCompassHeading?: number;
}

/**
 * Must be called directly inside a user tap gesture on iOS Safari to unlock compass heading.
 */
export async function requestCompassPermissionIfSupported(): Promise<boolean> {
  if (typeof window === 'undefined' || typeof DeviceOrientationEvent === 'undefined') return false;
  const ctor = DeviceOrientationEvent as unknown as {
    requestPermission?: () => Promise<'granted' | 'denied'>;
  };
  if (typeof ctor.requestPermission === 'function') {
    try {
      const res = await ctor.requestPermission();
      return res === 'granted';
    } catch {
      return false;
    }
  }
  return true;
}

export function startBrowserGeolocation(
  resort: ResortData,
  onUpdate: (state: GpsPositionState) => void
): () => void {
  if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
    onUpdate({ status: 'error', message: '当前浏览器不支持定位服务' });
    return () => {};
  }

  onUpdate({ status: 'locating', message: '正在获取雪道级高精度 GPS…' });

  let latestHeadingDeg: number | null = null;
  let lastElevM: number | null = null;
  let hasCentered = false;
  let latestState: GpsPositionState | null = null;

  const handleOrientation = (ev: DeviceOrientationEvent) => {
    const iosEv = ev as DeviceOrientationEventiOS;
    let deg: number | null = null;
    if (typeof iosEv.webkitCompassHeading === 'number' && Number.isFinite(iosEv.webkitCompassHeading)) {
      deg = iosEv.webkitCompassHeading;
    } else if (typeof ev.alpha === 'number' && Number.isFinite(ev.alpha)) {
      deg = (360 - ev.alpha) % 360;
    }
    if (deg !== null) {
      latestHeadingDeg = Math.round(deg);
      if (latestState && latestState.status === 'active') {
        latestState = { ...latestState, headingDeg: latestHeadingDeg };
        onUpdate(latestState);
      }
    }
  };

  window.addEventListener('deviceorientation', handleOrientation, true);

  const watchId = navigator.geolocation.watchPosition(
    (pos) => {
      const { latitude, longitude, altitude, accuracy, heading } = pos.coords;
      const fallbackElev = (resort.bounds.minElevM + resort.bounds.maxElevM) / 2;
      const approxElev = altitude ?? fallbackElev;
      const [lx, ly, lz] = latLonToLocalScene(latitude, longitude, approxElev, resort.projection);

      const halfW = resort.bounds.widthM / 2;
      const halfD = resort.bounds.depthM / 2;
      const inBounds = Math.abs(lx) <= halfW && Math.abs(lz) <= halfD;

      if (!inBounds) {
        latestState = {
          status: 'out_of_bounds',
          lat: latitude,
          lng: longitude,
          altitude,
          accuracy,
          message: `当前位置不在${resort.nameZh}范围内（精度 ±${Math.round(accuracy)}m）`,
        };
        onUpdate(latestState);
        return;
      }

      const verticalTrend =
        altitude !== null && lastElevM !== null ? altitude - lastElevM : 0;
      if (altitude !== null) lastElevM = altitude;

      const match = matchTrailOrLift(lx, lz, resort, verticalTrend);
      const effectiveHeading =
        latestHeadingDeg ??
        (typeof heading === 'number' && Number.isFinite(heading) ? Math.round(heading) : null);

      const accText = accuracy <= 35 ? `±${Math.round(accuracy)}m` : `弱信号 ±${Math.round(accuracy)}m`;
      let message = `已定位至${resort.nameZh}（${accText}）`;
      if (match.kind === 'run' && match.name) {
        message = `正在滑 · ${match.name}${match.slopeDeg !== undefined ? `（坡度 ${match.slopeDeg}°）` : ''} · ${accText}`;
      } else if (match.kind === 'lift' && match.name) {
        message = `正在乘坐 · ${match.name} · ${accText}`;
      } else if (match.kind === 'nearby' && match.name) {
        message = `靠近 ${match.name}（约 ${match.distanceM}m）· ${accText}`;
      }

      const centerNonce = hasCentered ? 0 : 1;
      hasCentered = true;

      latestState = {
        status: 'active',
        lat: latitude,
        lng: longitude,
        altitude,
        accuracy,
        headingDeg: effectiveHeading,
        localPos: [lx, match.kind === 'off_piste' ? ly : match.snappedY, lz],
        matchedKind: match.kind,
        matchedId: match.id,
        matchedName: match.name,
        matchedSlopeDeg: match.slopeDeg,
        distanceM: match.distanceM,
        centerNonce,
        message,
      };
      onUpdate(latestState);
    },
    (err) => {
      const msg =
        err.code === err.PERMISSION_DENIED
          ? '请在 iOS Safari 设置中允许访问定位（需 HTTPS）'
          : err.code === err.TIMEOUT
            ? '定位超时，请移步室外开阔处重试'
            : '暂时无法获取当前位置';
      onUpdate({ status: 'error', message: msg });
    },
    {
      enableHighAccuracy: true,
      maximumAge: 2500,
      timeout: 12000,
    }
  );

  return () => {
    window.removeEventListener('deviceorientation', handleOrientation, true);
    navigator.geolocation.clearWatch(watchId);
  };
}
