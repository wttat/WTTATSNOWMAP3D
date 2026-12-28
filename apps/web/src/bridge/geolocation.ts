import { getResortDisplayName, getRunDisplayNames } from '../displayNames';
import { decimalYear, magneticDeclinationDeg } from '../engine/magneticDeclination';
import { latLonToLocalScene, trueNorthGridBearingDeg } from '../engine/projection';
import { isLiftOperating } from '../liftStatus';
import type { GpsPositionState, ManifestResortEntry, ResortData, ResortId, SkiRun } from '../types/resort';
import { findResortForPosition, MAX_RESORT_PICK_ACCURACY_M } from './nearbyResort';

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
  let bestRun: { run: SkiRun; distM: number; y: number; slopeDeg: number } | null = null;

  for (const run of resort.runs) {
    for (const seg of run.segments) {
      const pts = seg.points;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const { distM, t } = projectPointToSegment2D(x, z, a[0], a[2], b[0], b[2]);
        if (!bestRun || distM < bestRun.distM) {
          bestRun = {
            run,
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
    if (!isLiftOperating(lift)) continue; // nobody rides a proposed or disused lift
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

  if (bestRun && bestRun.distM <= 120) {
    return {
      kind: bestRun.distM <= 38 ? 'run' : 'nearby',
      id: bestRun.run.id,
      name: getRunDisplayNames(bestRun.run, resort.id).title,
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
  /** Degrees clockwise from magnetic north (WebKit passes CLHeading.magneticHeading) */
  webkitCompassHeading?: number;
  /** Degrees; -1 while the compass has no reading, when the heading is reported as 0 */
  webkitCompassAccuracy?: number;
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

type HeadingListener = (sceneHeadingDeg: number | null) => void;
const headingListeners = new Set<HeadingListener>();

/**
 * Heading of the GPS beacon in scene degrees (clockwise from the scene's -Z axis, which is UTM grid
 * north), or null to hide it. iOS sends compass events 60 times a second, so headings bypass React
 * state and go straight to the 3D scene; only position fixes update the store.
 */
export function subscribeGpsHeading(listener: HeadingListener): () => void {
  headingListeners.add(listener);
  return () => {
    headingListeners.delete(listener);
  };
}

function publishGpsHeading(sceneHeadingDeg: number | null): void {
  for (const listener of headingListeners) listener(sceneHeadingDeg);
}

/** Compasses jitter by about a degree; smaller changes are not passed on. */
const HEADING_STEP_DEG = 1;
/** While the signal is lost, the age shown with the last position is refreshed this often. */
const STALE_REFRESH_MS = 5000;

export interface GeolocationOptions {
  /** Resorts from manifest.json, to find the resort the user is at. */
  resorts?: readonly ManifestResortEntry[] | null;
  /**
   * Called on the first fix accurate enough to tell, if the user is at another resort. The session
   * stops before calling it; the caller opens that resort and starts a new session there.
   */
  onNearbyResort?: (resortId: ResortId) => void;
}

function normalizeDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

function angleBetweenDeg(a: number, b: number): number {
  const d = Math.abs(normalizeDeg(a) - normalizeDeg(b));
  return Math.min(d, 360 - d);
}

function formatAge(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds} 秒前` : `${Math.round(seconds / 60)} 分钟前`;
}

export function startBrowserGeolocation(
  resort: ResortData,
  onUpdate: (state: GpsPositionState) => void,
  options: GeolocationOptions = {}
): () => void {
  if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
    onUpdate({ status: 'error', message: '当前浏览器不支持定位服务' });
    return () => {};
  }

  onUpdate({ status: 'locating', message: '正在获取雪道级高精度 GPS…' });

  const resortName = getResortDisplayName(resort);
  const { centerLat, centerLng, utmZone } = resort.projection;
  // Scene heading = true heading + trueToScene = magnetic heading + magneticToScene
  const trueToScene = trueNorthGridBearingDeg(centerLat, centerLng, utmZone);
  const meanElevKm = (resort.bounds.minElevM + resort.bounds.maxElevM) / 2000;
  const magneticToScene =
    magneticDeclinationDeg(centerLat, centerLng, meanElevKm, decimalYear(new Date())) + trueToScene;

  let stopped = false;
  let compassSeen = false;
  let publishedHeading: number | null = null;
  let lastElevM: number | null = null;
  let hasCentered = false;
  let lastFix: { state: GpsPositionState; at: number } | null = null;
  let staleTimer: ReturnType<typeof setInterval> | null = null;
  let resortChecked = !options.onNearbyResort;

  const publishHeading = (deg: number | null) => {
    if (deg === null) {
      if (publishedHeading !== null) publishGpsHeading(null);
      publishedHeading = null;
      return;
    }
    if (publishedHeading !== null && angleBetweenDeg(deg, publishedHeading) < HEADING_STEP_DEG) return;
    publishedHeading = deg;
    publishGpsHeading(deg);
  };

  const handleOrientation = (ev: DeviceOrientationEvent) => {
    const iosEv = ev as DeviceOrientationEventiOS;
    if (typeof iosEv.webkitCompassHeading === 'number' && Number.isFinite(iosEv.webkitCompassHeading)) {
      if (typeof iosEv.webkitCompassAccuracy === 'number' && iosEv.webkitCompassAccuracy < 0) return;
      compassSeen = true;
      publishHeading(normalizeDeg(iosEv.webkitCompassHeading + magneticToScene));
    } else if (typeof ev.alpha === 'number' && Number.isFinite(ev.alpha)) {
      compassSeen = true;
      publishHeading(normalizeDeg(360 - ev.alpha));
    }
  };

  const stopStaleTimer = () => {
    if (staleTimer !== null) clearInterval(staleTimer);
    staleTimer = null;
  };

  // The last position stays on the map, marked with its age, until a new fix arrives
  const reportStale = () => {
    if (!lastFix) return;
    onUpdate({
      ...lastFix.state,
      status: 'stale',
      centerNonce: 0,
      message: `信号弱 · 显示 ${formatAge(Date.now() - lastFix.at)}的位置`,
    });
  };

  window.addEventListener('deviceorientation', handleOrientation, true);

  const watchId = navigator.geolocation.watchPosition(
    (pos) => {
      if (stopped) return;
      const { latitude, longitude, altitude, accuracy, heading } = pos.coords;

      if (!resortChecked && accuracy <= MAX_RESORT_PICK_ACCURACY_M) {
        resortChecked = true;
        const target = findResortForPosition(latitude, longitude, options.resorts ?? [], resort.id);
        if (target && target !== resort.id) {
          stop();
          options.onNearbyResort?.(target);
          return;
        }
      }

      stopStaleTimer();
      const fallbackElev = (resort.bounds.minElevM + resort.bounds.maxElevM) / 2;
      const approxElev = altitude ?? fallbackElev;
      const [lx, ly, lz] = latLonToLocalScene(latitude, longitude, approxElev, resort.projection);

      const halfW = resort.bounds.widthM / 2;
      const halfD = resort.bounds.depthM / 2;
      const inBounds = Math.abs(lx) <= halfW && Math.abs(lz) <= halfD;

      if (!inBounds) {
        lastFix = null;
        onUpdate({
          status: 'out_of_bounds',
          lat: latitude,
          lng: longitude,
          altitude,
          accuracy,
          message: `当前位置不在${resortName}范围内（精度 ±${Math.round(accuracy)}m）`,
        });
        return;
      }

      const verticalTrend =
        altitude !== null && lastElevM !== null ? altitude - lastElevM : 0;
      if (altitude !== null) lastElevM = altitude;

      const match = matchTrailOrLift(lx, lz, resort, verticalTrend);

      if (!compassSeen) {
        // Without a compass, use the direction of travel; GPS measures it from true north
        publishHeading(typeof heading === 'number' && Number.isFinite(heading) ? normalizeDeg(heading + trueToScene) : null);
      }

      const accText = accuracy <= 35 ? `±${Math.round(accuracy)}m` : `弱信号 ±${Math.round(accuracy)}m`;
      let message = `已定位至${resortName}（${accText}）`;
      if (match.kind === 'run' && match.name) {
        message = `正在滑 · ${match.name}${match.slopeDeg !== undefined ? `（坡度 ${match.slopeDeg}°）` : ''} · ${accText}`;
      } else if (match.kind === 'lift' && match.name) {
        message = `正在乘坐 · ${match.name} · ${accText}`;
      } else if (match.kind === 'nearby' && match.name) {
        message = `靠近 ${match.name}（约 ${match.distanceM}m）· ${accText}`;
      }

      const state: GpsPositionState = {
        status: 'active',
        lat: latitude,
        lng: longitude,
        altitude,
        accuracy,
        localPos: [lx, match.kind === 'off_piste' ? ly : match.snappedY, lz],
        matchedKind: match.kind,
        matchedId: match.id,
        matchedName: match.name,
        matchedSlopeDeg: match.slopeDeg,
        distanceM: match.distanceM,
        message,
      };
      lastFix = { state, at: Date.now() };
      // Only the first fix inside the resort flies the camera; later ones leave it where the user put it
      onUpdate({ ...state, centerNonce: hasCentered ? 0 : 1 });
      hasCentered = true;
    },
    (err) => {
      if (stopped) return;
      if (err.code !== err.PERMISSION_DENIED && lastFix) {
        reportStale();
        if (staleTimer === null) staleTimer = setInterval(reportStale, STALE_REFRESH_MS);
        return;
      }
      stopStaleTimer();
      lastFix = null;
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

  function stop(): void {
    if (stopped) return;
    stopped = true;
    stopStaleTimer();
    window.removeEventListener('deviceorientation', handleOrientation, true);
    navigator.geolocation.clearWatch(watchId);
    publishHeading(null);
  }

  return stop;
}
