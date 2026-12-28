import type { ManifestResortEntry, ResortId } from '../types/resort';

/**
 * A position within this distance of a resort's runs and lifts counts as being at that resort. It
 * covers base villages, car parks and nearby lodging; Chongli's neighbouring resorts are farther
 * apart than this, except Wanlong and Genting, whose networks touch.
 */
export const NEARBY_RESORT_DISTANCE_M = 2000;

/** Fixes less accurate than this are not used to pick a resort (cell-tower-only positions). */
export const MAX_RESORT_PICK_ACCURACY_M = 1000;

type Footprint = readonly (readonly [number, number])[];
type Vec = readonly [number, number];

const METERS_PER_DEGREE = (Math.PI / 180) * 6371008.8;

/** Meters from a position to a footprint polygon of [lat, lng] pairs; 0 inside the polygon. */
export function distanceToFootprintM(latDeg: number, lngDeg: number, footprint: Footprint): number {
  if (footprint.length === 0) return Infinity;
  // Local plane centred on the position. Accurate to well under 1% over the few kilometres that
  // matter here; resorts farther away only need to come out far.
  const cosLat = Math.cos((latDeg * Math.PI) / 180);
  const pts: Vec[] = footprint.map(([lat, lng]) => [
    (lng - lngDeg) * METERS_PER_DEGREE * cosLat,
    (lat - latDeg) * METERS_PER_DEGREE,
  ]);
  if (pts.length >= 3 && containsOrigin(pts)) return 0;
  let best = Infinity;
  for (let i = 0; i < pts.length; i++) {
    best = Math.min(best, distanceFromOrigin(pts[i], pts[(i + 1) % pts.length]));
  }
  return best;
}

/**
 * The resort to show for a position: the one whose runs and lifts are nearest, if that is within
 * NEARBY_RESORT_DISTANCE_M. The current resort wins ties, so standing where two resorts meet keeps
 * the map as it is. Returns null when no resort is near or the manifest has no footprints.
 */
export function findResortForPosition(
  latDeg: number,
  lngDeg: number,
  resorts: readonly ManifestResortEntry[],
  currentId: ResortId
): ResortId | null {
  let bestId: ResortId | null = null;
  let bestDistance = Infinity;
  let currentDistance = Infinity;
  for (const entry of resorts) {
    if (!entry.footprint || entry.footprint.length < 3) continue;
    const distance = distanceToFootprintM(latDeg, lngDeg, entry.footprint);
    if (entry.id === currentId) currentDistance = distance;
    if (distance < bestDistance) {
      bestDistance = distance;
      bestId = entry.id;
    }
  }
  if (bestId === null || bestDistance > NEARBY_RESORT_DISTANCE_M) return null;
  return currentDistance <= bestDistance ? currentId : bestId;
}

function containsOrigin(pts: readonly Vec[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > 0 !== yj > 0 && 0 < ((xj - xi) * (0 - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function distanceFromOrigin(a: Vec, b: Vec): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, -(a[0] * dx + a[1] * dy) / lengthSq));
  return Math.hypot(a[0] + t * dx, a[1] + t * dy);
}
