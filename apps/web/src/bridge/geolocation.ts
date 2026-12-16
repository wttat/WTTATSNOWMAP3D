import { latLonToLocalScene } from '../engine/projection';
import type { GpsPositionState, ResortData } from '../types/resort';

export function findNearestRunPoint(
  x: number,
  z: number,
  resort: ResortData
): { runName: string; y: number; distM: number } | null {
  let bestDist = Infinity;
  let bestName = '';
  let bestY = 0;

  for (const run of resort.runs) {
    for (const seg of run.segments) {
      for (const pt of seg.points) {
        const d = Math.hypot(pt[0] - x, pt[2] - z);
        if (d < bestDist) {
          bestDist = d;
          bestName = run.nameZh;
          bestY = pt[1];
        }
      }
    }
  }
  return bestDist < Infinity ? { runName: bestName, y: bestY, distM: bestDist } : null;
}

export function startBrowserGeolocation(
  resort: ResortData,
  onUpdate: (state: GpsPositionState) => void
): () => void {
  if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
    onUpdate({ status: 'error', message: '当前浏览器不支持定位服务' });
    return () => {};
  }

  onUpdate({ status: 'locating', message: '正在获取 GPS 定位…' });

  const watchId = navigator.geolocation.watchPosition(
    (pos) => {
      const { latitude, longitude, altitude, accuracy } = pos.coords;
      const approxElev = altitude ?? (resort.bounds.minElevM + resort.bounds.maxElevM) / 2;
      const [lx, ly, lz] = latLonToLocalScene(latitude, longitude, approxElev, resort.projection);

      const halfW = resort.bounds.widthM / 2;
      const halfD = resort.bounds.depthM / 2;
      const inBounds = Math.abs(lx) <= halfW && Math.abs(lz) <= halfD;

      if (!inBounds) {
        onUpdate({
          status: 'out_of_bounds',
          lat: latitude,
          lng: longitude,
          altitude,
          accuracy,
          message: `当前位置不在${resort.nameZh}范围内`,
        });
        return;
      }

      const nearest = findNearestRunPoint(lx, lz, resort);
      const snappedY = nearest && nearest.distM < 250 ? nearest.y + 8 : ly + 8;

      onUpdate({
        status: 'active',
        lat: latitude,
        lng: longitude,
        altitude,
        accuracy,
        localPos: [lx, snappedY, lz],
        nearestRunName: nearest && nearest.distM < 120 ? nearest.runName : undefined,
        message: nearest && nearest.distM < 120 ? `靠近 ${nearest.runName}` : `已定位到${resort.nameZh}`,
      });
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
      maximumAge: 4000,
      timeout: 12000,
    }
  );

  return () => {
    navigator.geolocation.clearWatch(watchId);
  };
}
