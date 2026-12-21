import * as THREE from 'three';
import type { DifficultyFilter, ResortData } from '../types/resort';
import { matchesDifficultyFilter } from './colors';
import type { TerrainPosition } from './terrainDrape';
import type { TrailPickPaths } from './TrailLayer';

export interface PickResult {
  kind: 'run' | 'lift';
  id: string;
  distPx: number;
}

const tmpV = new THREE.Vector3();

function projectToScreen(
  x: number,
  y: number,
  z: number,
  camera: THREE.Camera,
  width: number,
  height: number
): { sx: number; sy: number; ndcZ: number; visible: boolean } {
  tmpV.set(x, y, z).project(camera);
  const visible = tmpV.z >= -1 && tmpV.z <= 1;
  return {
    sx: (tmpV.x * 0.5 + 0.5) * width,
    sy: (-tmpV.y * 0.5 + 0.5) * height,
    ndcZ: tmpV.z,
    visible,
  };
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-4) {
    return (px - ax) * (px - ax) + (py - ay) * (py - ay);
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return (px - cx) * (px - cx) + (py - cy) * (py - cy);
}

/**
 * Wide-tolerance screen-space touch picker for mobile fingers (default 24px radius).
 * Evaluates both visible ski runs and aerial lifts, breaking ties by depth & proximity.
 */
export function pickFeatureAtScreenPoint(
  clientX: number,
  clientY: number,
  rect: DOMRect,
  camera: THREE.Camera,
  resort: ResortData,
  filter: DifficultyFilter,
  trailPaths: TrailPickPaths,
  tolerancePx = 24
): PickResult | null {
  const px = clientX - rect.left;
  const py = clientY - rect.top;
  const maxDistSq = tolerancePx * tolerancePx;

  let bestKind: 'run' | 'lift' | null = null;
  let bestId = '';
  let bestDistPx = Infinity;
  let bestScore = Infinity;

  const evaluatePolyline = (
    pts: readonly TerrainPosition[],
    kind: 'run' | 'lift',
    id: string,
    bias = 0
  ) => {
    if (pts.length < 2) return;
    let prev = projectToScreen(pts[0][0], pts[0][1], pts[0][2], camera, rect.width, rect.height);
    for (let i = 1; i < pts.length; i++) {
      const curr = projectToScreen(pts[i][0], pts[i][1], pts[i][2], camera, rect.width, rect.height);
      if (prev.visible || curr.visible) {
        const dSq = pointToSegmentDistSq(px, py, prev.sx, prev.sy, curr.sx, curr.sy);
        if (dSq <= maxDistSq) {
          const distPx = Math.sqrt(dSq);
          const avgZ = (prev.ndcZ + curr.ndcZ) * 0.5;
          // Prefer closer screen distance, slightly prefer frontmost camera depth
          const score = distPx + avgZ * 4 + bias;
          if (score < bestScore) {
            bestKind = kind;
            bestId = id;
            bestDistPx = distPx;
            bestScore = score;
          }
        }
      }
      prev = curr;
    }
  };

  for (const lift of resort.lifts) {
    evaluatePolyline(lift.cableUp, 'lift', lift.id, -1.5);
  }

  for (const run of resort.runs) {
    if (!matchesDifficultyFilter(run, filter)) continue;
    for (const centerline of trailPaths.get(run.id) ?? []) {
      evaluatePolyline(centerline, 'run', run.id);
    }
  }

  return bestKind ? { kind: bestKind, id: bestId, distPx: bestDistPx } : null;
}
