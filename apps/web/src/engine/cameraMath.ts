import type { CameraPose, ProfilePoint } from '../types/resort';

export type HeightSampler = (x: number, z: number, fallbackY: number) => number;

export interface InterpolatedProfileSample {
  distM: number;
  elevM: number;
  slopeDeg: number;
  x: number;
  y: number;
  z: number;
  segmentIndex: number;
}

/**
 * Splits a run's profile into contiguous physical sub-tracks whenever multi-branch
 * OSM segments were concatenated with a spatial discontinuity (e.g. dd <= 0.05m
 * and a >45m spatial jump).
 */
export function splitContinuousProfileSegments(profile: ProfilePoint[]): ProfilePoint[][] {
  if (profile.length === 0) return [];
  const segments: ProfilePoint[][] = [];
  let current: ProfilePoint[] = [profile[0]];

  for (let i = 1; i < profile.length; i++) {
    const prev = profile[i - 1];
    const cur = profile[i];
    const dd = cur[0] - prev[0];
    const horizJump = Math.hypot(cur[3] - prev[3], cur[5] - prev[5]);
    const isSeam = (dd <= 0.05 && horizJump > 45) || horizJump > Math.max(180, dd * 2.2 + 60);
    if (isSeam) {
      if (current.length > 0) segments.push(current);
      current = [cur];
    } else {
      current.push(cur);
    }
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

function sampleSegmentAtDistance(
  seg: ProfilePoint[],
  distM: number,
  segmentIndex: number
): InterpolatedProfileSample {
  const n = seg.length;
  if (n === 1 || distM <= seg[0][0]) {
    const p = seg[0];
    return { distM: p[0], elevM: p[1], slopeDeg: p[2], x: p[3], y: p[4], z: p[5], segmentIndex };
  }
  const last = seg[n - 1];
  if (distM >= last[0]) {
    return {
      distM: last[0],
      elevM: last[1],
      slopeDeg: last[2],
      x: last[3],
      y: last[4],
      z: last[5],
      segmentIndex,
    };
  }

  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (seg[mid][0] <= distM) lo = mid;
    else hi = mid;
  }

  const a = seg[lo];
  const b = seg[hi];
  const span = Math.max(1e-4, b[0] - a[0]);
  const t = Math.max(0, Math.min(1, (distM - a[0]) / span));

  return {
    distM,
    elevM: a[1] + (b[1] - a[1]) * t,
    slopeDeg: a[2] + (b[2] - a[2]) * t,
    x: a[3] + (b[3] - a[3]) * t,
    y: a[4] + (b[4] - a[4]) * t,
    z: a[5] + (b[5] - a[5]) * t,
    segmentIndex,
  };
}

function findOwningSegment(
  segments: ProfilePoint[][],
  distM: number
): { seg: ProfilePoint[]; segmentIndex: number } {
  for (let s = 0; s < segments.length; s++) {
    const seg = segments[s];
    const startD = seg[0][0];
    const endD = seg[seg.length - 1][0];
    if (distM <= endD || s === segments.length - 1) {
      // If distM sits right on a splice boundary, prefer the non-empty segment starting here
      if (distM >= endD && s < segments.length - 1 && segments[s + 1][0][0] <= distM && endD - startD < 1) {
        continue;
      }
      return { seg, segmentIndex: s };
    }
  }
  return { seg: segments[segments.length - 1], segmentIndex: segments.length - 1 };
}

/**
 * Continuously interpolates position, elevation, and local slope at any distance
 * along a run's elevation profile (0 .. maxDist) for silky 60fps motion without
 * stepping between discrete vertices or interpolating across branch splice seams.
 */
export function sampleProfileAtDistance(
  profile: ProfilePoint[],
  distM: number
): InterpolatedProfileSample | null {
  if (profile.length === 0) return null;
  const segments = splitContinuousProfileSegments(profile);
  if (segments.length === 0) return null;
  const { seg, segmentIndex } = findOwningSegment(segments, distM);
  return sampleSegmentAtDistance(seg, distM, segmentIndex);
}

/**
 * Computes a continuously smooth downhill chase/POV camera pose at any distance
 * along the ski run, averaging multiple continuous lookahead distances strictly
 * within the same contiguous branch so turns bank smoothly and multi-branch seams
 * never spin the camera sideways across the mountain.
 */
export function computeDownhillPovPoseAtDistance(
  profile: ProfilePoint[],
  distM: number,
  sampleHeight: HeightSampler
): CameraPose | null {
  if (profile.length < 2) return null;
  const segments = splitContinuousProfileSegments(profile);
  if (segments.length === 0) return null;
  const { seg, segmentIndex } = findOwningSegment(segments, distM);
  if (seg.length < 2) return null;

  const segMinDist = seg[0][0];
  const segMaxDist = seg[seg.length - 1][0];
  const clampedDist = Math.max(segMinDist, Math.min(segMaxDist, distM));
  const cur = sampleSegmentAtDistance(seg, clampedDist, segmentIndex);

  const px = cur.x;
  const pz = cur.z;
  const py = sampleHeight(px, pz, cur.y);

  // Continuous multi-window tangent clamped strictly within the current contiguous segment
  const backS = sampleSegmentAtDistance(seg, Math.max(segMinDist, clampedDist - 55), segmentIndex);
  const fwd1 = sampleSegmentAtDistance(seg, Math.min(segMaxDist, clampedDist + 85), segmentIndex);
  const fwd2 = sampleSegmentAtDistance(seg, Math.min(segMaxDist, clampedDist + 175), segmentIndex);

  let dx = 0;
  let dz = 0;

  const addVec = (ax: number, az: number, bx: number, bz: number, weight: number) => {
    const vx = bx - ax;
    const vz = bz - az;
    const len = Math.hypot(vx, vz);
    if (len > 2) {
      dx += (vx / len) * weight;
      dz += (vz / len) * weight;
    }
  };

  addVec(px, pz, fwd1.x, fwd1.z, 0.45);
  addVec(px, pz, fwd2.x, fwd2.z, 0.35);
  addVec(backS.x, backS.z, px, pz, 0.2);

  let dLen = Math.hypot(dx, dz);
  if (dLen < 1e-4) {
    const first = seg[0];
    const last = seg[seg.length - 1];
    dx = last[3] - first[3];
    dz = last[5] - first[5];
    dLen = Math.hypot(dx, dz);
    if (dLen < 1e-4) return null;
  }
  dx /= dLen;
  dz /= dLen;

  // Position camera uphill behind the cursor point (panoramic ski-drone chase POV)
  const camBehindM = 185;
  const camX = px - dx * camBehindM;
  const camZ = pz - dz * camBehindM;
  const camGroundY = sampleHeight(camX, camZ, py);
  const camY = Math.max(py + 74, camGroundY + 52);

  // Look downhill ~340m ahead along the fall-line, framing upcoming turns above bottom sheet
  const lookAheadM = 340;
  const tx = px + dx * lookAheadM;
  const tz = pz + dz * lookAheadM;
  const aheadGroundY = sampleHeight(tx, tz, py - 55);

  // Local slope angle adapts pitch smoothly on steeper black runs vs gentle greens
  const localSlopeDeg = Math.max(4, Math.min(35, cur.slopeDeg || 10));
  const desiredPitchDeg = Math.max(15.5, Math.min(23.5, 14.5 + localSlopeDeg * 0.3));
  const totalHorizM = camBehindM + lookAheadM;
  const pitchedTargetY = camY - totalHorizM * Math.tan((desiredPitchDeg * Math.PI) / 180);

  // Blend pitched framing with actual downhill elevation while staying well inside OrbitControls polar limits
  const targetY = Math.min(camY - 120, Math.min(pitchedTargetY, aheadGroundY - 14));

  return {
    position: [camX, camY, camZ],
    target: [tx, targetY, tz],
  };
}

/**
 * Convenience wrapper for index-based profile lookups.
 */
export function computeDownhillPovPose(
  profile: ProfilePoint[],
  index: number,
  sampleHeight: HeightSampler
): CameraPose | null {
  if (profile.length < 2) return null;
  const i = Math.max(0, Math.min(profile.length - 1, index));
  return computeDownhillPovPoseAtDistance(profile, profile[i][0], sampleHeight);
}
