import type { ResortProjection } from '../types/resort';

const WGS84_A = 6378137.0;
const WGS84_F = 1.0 / 298.257223563;
const WGS84_E2 = WGS84_F * (2.0 - WGS84_F);
const WGS84_EP2 = WGS84_E2 / (1.0 - WGS84_E2);
const UTM_K0 = 0.9996;

/**
 * Exact WGS-84 (latDeg, lonDeg) -> UTM Easting / Northing (meters).
 * Mirrors packages/data-pipeline/scripts/build_resorts.py so live browser GPS
 * overlays align to the millimeter with offline 3D mountain geometry.
 */
export function latLonToUtm(latDeg: number, lonDeg: number, utmZone = 50): { easting: number; northing: number } {
  const lon0Deg = (utmZone - 1) * 6 - 180 + 3; // 117°E for Zone 50N
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  const lon0 = (lon0Deg * Math.PI) / 180;

  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const tanLat = Math.tan(lat);

  const n = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
  const t = tanLat * tanLat;
  const c = WGS84_EP2 * cosLat * cosLat;
  const aCoef = cosLat * (lon - lon0);

  const e2 = WGS84_E2;
  const e4 = e2 * e2;
  const e6 = e4 * e2;
  const m =
    WGS84_A *
    ((1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256) * lat -
      ((3 * e2) / 8 + (3 * e4) / 32 + (45 * e6) / 1024) * Math.sin(2 * lat) +
      ((15 * e4) / 256 + (45 * e6) / 1024) * Math.sin(4 * lat) -
      ((35 * e6) / 3072) * Math.sin(6 * lat));

  const easting =
    500000 +
    UTM_K0 *
      n *
      (aCoef +
        ((1 - t + c) * Math.pow(aCoef, 3)) / 6 +
        ((5 - 18 * t + t * t + 72 * c - 58 * WGS84_EP2) * Math.pow(aCoef, 5)) / 120);

  const northing =
    UTM_K0 *
    (m +
      n *
        tanLat *
        ((aCoef * aCoef) / 2 +
          ((5 - t + 9 * c + 4 * c * c) * Math.pow(aCoef, 4)) / 24 +
          ((61 - 58 * t + t * t + 600 * c - 330 * WGS84_EP2) * Math.pow(aCoef, 6)) / 720));

  return { easting, northing };
}

/**
 * Clockwise angle in degrees from the scene's -Z axis (UTM grid north) to true north at a position.
 * A heading measured from true north becomes a scene heading by adding this angle. It is the UTM
 * meridian convergence with the opposite sign: about +1 deg at Wanlong, 0 at Whistler.
 */
export function trueNorthGridBearingDeg(latDeg: number, lonDeg: number, utmZone: number): number {
  const here = latLonToUtm(latDeg, lonDeg, utmZone);
  const north = latLonToUtm(latDeg + 0.001, lonDeg, utmZone);
  return (Math.atan2(north.easting - here.easting, north.northing - here.northing) * 180) / Math.PI;
}

export function latLonToLocalScene(
  latDeg: number,
  lonDeg: number,
  elevM: number,
  projection: ResortProjection
): [number, number, number] {
  const { easting, northing } = latLonToUtm(latDeg, lonDeg, projection.utmZone);
  const x = easting - projection.originE;
  const z = -(northing - projection.originN);
  const y = (elevM - projection.baseElevM) * projection.verticalExaggeration;
  return [x, y, z];
}
