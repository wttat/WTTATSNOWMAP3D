import * as THREE from 'three';
import type { DifficultyFilter, ResortData } from '../types/resort';
import { matchesDifficultyFilter } from './colors';
import type { SightBlocker, TerrainPosition } from './terrainDrape';
import type { TrailPickPaths } from './TrailLayer';

export interface PickResult {
  kind: 'run' | 'lift';
  id: string;
  distPx: number;
}

export interface PickOptions {
  /** Finger radius in CSS pixels. */
  tolerancePx?: number;
  /** When set, a feature counts only where terrain does not hide it from the camera. */
  isSightBlocked?: SightBlocker;
}

interface PickCandidate {
  kind: 'run' | 'lift';
  id: string;
  distPx: number;
  score: number;
  /** Point on the feature nearest the finger, in scene coordinates. */
  point: THREE.Vector3;
}

const viewProjection = new THREE.Matrix4();
const eyePos = new THREE.Vector3();
const clipA = new THREE.Vector4();
const clipB = new THREE.Vector4();
const keptA = new THREE.Vector4();
const keptB = new THREE.Vector4();
let keptFrom = 0;
let keptTo = 1;

function toClip(p: TerrainPosition, out: THREE.Vector4): THREE.Vector4 {
  return out.set(p[0], p[1], p[2], 1).applyMatrix4(viewProjection);
}

/**
 * Clips the segment between two clip-space points to the near and far planes, as the GPU does
 * before drawing it. Sets keptA/keptB and the kept parameter range; false when nothing is drawn.
 */
function clipToDepthRange(a: THREE.Vector4, b: THREE.Vector4): boolean {
  let from = 0;
  let to = 1;
  for (let plane = 0; plane < 2; plane++) {
    // near: z + w >= 0, far: w - z >= 0
    const da = plane === 0 ? a.z + a.w : a.w - a.z;
    const db = plane === 0 ? b.z + b.w : b.w - b.z;
    if (da < 0 && db < 0) return false;
    if (da < 0) from = Math.max(from, da / (da - db));
    else if (db < 0) to = Math.min(to, da / (da - db));
  }
  if (from > to) return false;
  keptFrom = from;
  keptTo = to;
  keptA.lerpVectors(a, b, from);
  keptB.lerpVectors(a, b, to);
  return true;
}

/**
 * Wide-tolerance screen-space touch picker for mobile fingers (default 24px radius).
 * Evaluates both visible ski runs and aerial lifts, breaking ties by depth & proximity.
 * With `isSightBlocked`, each feature counts only where its point nearest the finger can be seen,
 * so a tap never selects a run or lift behind the mountain; if everything under the finger is
 * hidden the tap picks nothing.
 */
export function pickFeatureAtScreenPoint(
  clientX: number,
  clientY: number,
  rect: DOMRect,
  camera: THREE.Camera,
  resort: ResortData,
  filter: DifficultyFilter,
  trailPaths: TrailPickPaths,
  { tolerancePx = 24, isSightBlocked }: PickOptions = {}
): PickResult | null {
  const px = clientX - rect.left;
  const py = clientY - rect.top;
  const maxDistSq = tolerancePx * tolerancePx;
  const width = rect.width;
  const height = rect.height;
  viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  const candidates: PickCandidate[] = [];

  const evaluatePolyline = (
    pts: readonly TerrainPosition[],
    kind: 'run' | 'lift',
    id: string,
    bias = 0
  ) => {
    if (pts.length < 2) return;
    toClip(pts[0], clipA);
    for (let i = 1; i < pts.length; i++) {
      toClip(pts[i], clipB);
      if (clipToDepthRange(clipA, clipB)) {
        const wa = keptA.w;
        const wb = keptB.w;
        const ax = ((keptA.x / wa) * 0.5 + 0.5) * width;
        const ay = (-(keptA.y / wa) * 0.5 + 0.5) * height;
        const bx = ((keptB.x / wb) * 0.5 + 0.5) * width;
        const by = (-(keptB.y / wb) * 0.5 + 0.5) * height;
        const dx = bx - ax;
        const dy = by - ay;
        const lenSq = dx * dx + dy * dy;
        const t = lenSq < 1e-4 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
        const ex = px - (ax + dx * t);
        const ey = py - (ay + dy * t);
        const dSq = ex * ex + ey * ey;
        if (dSq <= maxDistSq) {
          const distPx = Math.sqrt(dSq);
          const avgZ = (keptA.z / wa + keptB.z / wb) * 0.5;
          // Prefer closer screen distance, slightly prefer frontmost camera depth
          const score = distPx + avgZ * 4 + bias;
          // Screen position to segment parameter (perspective-correct), then to the scene point
          const u = t / wb / ((1 - t) / wa + t / wb);
          const s = keptFrom + (keptTo - keptFrom) * u;
          const a = pts[i - 1];
          const b = pts[i];
          candidates.push({
            kind,
            id,
            distPx,
            score,
            point: new THREE.Vector3(
              a[0] + (b[0] - a[0]) * s,
              a[1] + (b[1] - a[1]) * s,
              a[2] + (b[2] - a[2]) * s
            ),
          });
        }
      }
      clipA.copy(clipB);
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

  // Stable sort: on equal scores the first found wins, as before
  candidates.sort((p, q) => p.score - q.score);
  eyePos.setFromMatrixPosition(camera.matrixWorld);
  for (const c of candidates) {
    if (isSightBlocked?.(eyePos, c.point)) continue;
    return { kind: c.kind, id: c.id, distPx: c.distPx };
  }
  return null;
}
