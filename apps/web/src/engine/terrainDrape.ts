export interface TerrainHeightGrid {
  readonly size: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
  readonly ys: Float32Array;
}

export type TerrainPosition = [x: number, y: number, z: number];

export interface PointLike {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** True when terrain covers `point` as seen from `eye` (TerrainDrape.hidesPoint). */
export type SightBlocker = (eye: PointLike, point: PointLike) => boolean;

// Sight tests ignore terrain this close to the target, so a run lying on the ground or just past a
// gentle crest still counts as visible (draped ribbons are 9–23 m wide).
const SIGHT_END_MARGIN_M = 12;
const SIGHT_END_MARGIN_RATIO = 0.003;
// Terrain must rise this far above the sight line to hide a point.
const SIGHT_HEIGHT_TOLERANCE_M = 1;

interface GridPoint {
  u: number;
  v: number;
}

export interface DrapeVertex extends GridPoint {
  slope: number;
}

type ClipAxis = 'u' | 'v' | 'diagonal';
type EmitTriangle = (a: DrapeVertex, b: DrapeVertex, c: DrapeVertex) => void;

function clipPolygon(
  polygon: readonly DrapeVertex[],
  axis: ClipAxis,
  bound: number,
  keepSign: 1 | -1
): DrapeVertex[] {
  if (polygon.length === 0) return [];
  const distance = (p: DrapeVertex) => ((axis === 'diagonal' ? p.u + p.v : p[axis]) - bound) * keepSign;
  const result: DrapeVertex[] = [];
  let prev = polygon[polygon.length - 1];
  let prevD = distance(prev);
  for (const curr of polygon) {
    const currD = distance(curr);
    if ((prevD < 0 && currD > 0) || (prevD > 0 && currD < 0)) {
      const t = prevD / (prevD - currD);
      const u = axis === 'u' ? bound : prev.u + (curr.u - prev.u) * t;
      const v = axis === 'v' ? bound : axis === 'diagonal' ? bound - u : prev.v + (curr.v - prev.v) * t;
      result.push({ u, v, slope: prev.slope + (curr.slope - prev.slope) * t });
    }
    if (currD >= 0) result.push(curr);
    prev = curr;
    prevD = currD;
  }
  return result;
}

function area2(a: GridPoint, b: GridPoint, c: GridPoint): number {
  return (b.u - a.u) * (c.v - a.v) - (b.v - a.v) * (c.u - a.u);
}

function emitFan(polygon: readonly DrapeVertex[], emit: EmitTriangle): void {
  const a = polygon[0];
  for (let i = 1; i < polygon.length - 1; i++) {
    const b = polygon[i];
    const c = polygon[i + 1];
    const area = area2(a, b, c);
    if (area < -1e-12) emit(a, b, c);
    if (area > 1e-12) emit(a, c, b);
  }
}

function addCrossings(start: number, end: number, splits: number[]): void {
  const max = Math.max(start, end);
  for (let edge = Math.floor(Math.min(start, end)) + 1; edge < max; edge++) {
    splits.push((edge - start) / (end - start));
  }
}

export class TerrainDrape {
  private readonly stepX: number;
  private readonly stepZ: number;

  constructor(private readonly grid: TerrainHeightGrid) {
    const { size, minX, maxX, minZ, maxZ, ys } = grid;
    if (size < 2 || ys.length !== size * size || !(maxX > minX && maxZ > minZ)) {
      throw new Error('雪场地形网格无效，无法绘制贴地雪道');
    }
    this.stepX = (maxX - minX) / (size - 1);
    this.stepZ = (maxZ - minZ) / (size - 1);
  }

  public vertex(x: number, z: number, slope: number): DrapeVertex {
    return { u: (x - this.grid.minX) / this.stepX, v: (z - this.grid.minZ) / this.stepZ, slope };
  }

  public position({ u, v }: GridPoint): TerrainPosition {
    const { minX, minZ } = this.grid;
    return [minX + u * this.stepX, this.heightAtGrid(u, v), minZ + v * this.stepZ];
  }

  /**
   * True when the terrain surface blocks the straight line from `eye` to `target`, so the
   * rendered terrain covers that point. Exact for the GLB triangles: along the line the gap between
   * terrain and line is linear inside each triangle, so checking every grid and diagonal crossing
   * finds the highest terrain. Terrain within a few metres of the target is ignored. If the eye
   * is under the surface (camera inside a mountain) nothing is reported as hidden.
   */
  public hidesPoint(eye: PointLike, target: PointLike): boolean {
    const { size, minX, minZ } = this.grid;
    const last = size - 1;
    const dx = target.x - eye.x;
    const dy = target.y - eye.y;
    const dz = target.z - eye.z;
    const dist = Math.hypot(dx, dy, dz);
    const margin = Math.max(SIGHT_END_MARGIN_M, dist * SIGHT_END_MARGIN_RATIO);
    if (dist <= margin) return false;

    const eu = (eye.x - minX) / this.stepX;
    const ev = (eye.z - minZ) / this.stepZ;
    const du = dx / this.stepX;
    const dv = dz / this.stepZ;
    const eyeInside = eu >= 0 && eu <= last && ev >= 0 && ev <= last;
    if (eyeInside && this.heightAtGrid(eu, ev) - eye.y > SIGHT_HEIGHT_TOLERANCE_M) return false;

    // Clip the checked part of the line to the grid; outside it there is no surface
    // (the pedestal skirt hangs below the edge, which the edge sample covers).
    let s0 = 0;
    let s1 = 1 - margin / dist;
    for (const [start, delta] of [[eu, du], [ev, dv]]) {
      if (Math.abs(delta) < 1e-12) {
        if (start < 0 || start > last) return false;
        continue;
      }
      const a = (0 - start) / delta;
      const b = (last - start) / delta;
      s0 = Math.max(s0, Math.min(a, b));
      s1 = Math.min(s1, Math.max(a, b));
    }
    if (s0 > s1) return false;

    const blocked = (s: number) =>
      this.heightAtGrid(eu + du * s, ev + dv * s) - (eye.y + dy * s) > SIGHT_HEIGHT_TOLERANCE_M;
    if (blocked(s0) || blocked(s1)) return true;
    // Grid lines u = k, v = k and the cell diagonals u + v = k
    for (const [start, delta] of [[eu, du], [ev, dv], [eu + ev, du + dv]]) {
      if (Math.abs(delta) < 1e-12) continue;
      const from = start + delta * s0;
      const to = start + delta * s1;
      const hi = Math.max(from, to);
      for (let k = Math.floor(Math.min(from, to)) + 1; k < hi; k++) {
        if (blocked((k - start) / delta)) return true;
      }
    }
    return false;
  }

  private heightAtGrid(u: number, v: number): number {
    const { size, ys } = this.grid;
    const clampedU = Math.max(0, Math.min(size - 1, u));
    const clampedV = Math.max(0, Math.min(size - 1, v));
    const i = Math.min(size - 2, Math.floor(clampedU));
    const j = Math.min(size - 2, Math.floor(clampedV));
    const fu = clampedU - i;
    const fv = clampedV - j;
    const row = j * size + i;
    const h10 = ys[row + 1];
    const h01 = ys[row + size];
    // The GLB splits each cell along v01–v10, not the other diagonal.
    return fu + fv <= 1
      ? ys[row] * (1 - fu - fv) + h10 * fu + h01 * fv
      : ys[row + size + 1] * (fu + fv - 1) + h10 * (1 - fv) + h01 * (1 - fu);
  }

  public projectLine(vertices: readonly GridPoint[]): TerrainPosition[] {
    if (vertices.length === 0) return [];
    const path = [this.position(vertices[0])];
    const splits: number[] = [];
    for (let i = 1; i < vertices.length; i++) {
      const a = vertices[i - 1];
      const b = vertices[i];
      splits.length = 0;
      addCrossings(a.u, b.u, splits);
      addCrossings(a.v, b.v, splits);
      addCrossings(a.u + a.v, b.u + b.v, splits);
      splits.sort((x, y) => x - y);
      let prev = 0;
      for (const t of splits) {
        if (t - prev <= 1e-9 || 1 - t <= 1e-9) continue;
        path.push(this.position({ u: a.u + (b.u - a.u) * t, v: a.v + (b.v - a.v) * t }));
        prev = t;
      }
      path.push(this.position(b));
    }
    return path;
  }

  public splitTriangle(a: DrapeVertex, b: DrapeVertex, c: DrapeVertex, emit: EmitTriangle): void {
    this.splitFace([a, b, c], emit);
  }

  public splitQuad(a: DrapeVertex, b: DrapeVertex, c: DrapeVertex, d: DrapeVertex, emit: EmitTriangle): void {
    const turn = area2(a, b, c);
    if (turn * area2(b, c, d) > 0 && turn * area2(c, d, a) > 0 && turn * area2(d, a, b) > 0) {
      // Clip convex strips before triangulating so their internal diagonal doesn't add vertices.
      this.splitFace([b, c, d, a], emit);
    } else {
      this.splitTriangle(a, b, d, emit);
      this.splitTriangle(d, b, c, emit);
    }
  }

  private splitFace(source: DrapeVertex[], emit: EmitTriangle): void {
    const lastCell = this.grid.size - 2;
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    let minSum = Infinity;
    let maxSum = -Infinity;
    for (const { u, v } of source) {
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
      minSum = Math.min(minSum, u + v);
      maxSum = Math.max(maxSum, u + v);
    }

    for (let j = Math.max(0, Math.floor(minV)); j <= Math.min(lastCell, Math.floor(maxV)); j++) {
      let row = source;
      if (minV < j) row = clipPolygon(row, 'v', j, 1);
      if (maxV > j + 1) row = clipPolygon(row, 'v', j + 1, -1);
      for (let i = Math.max(0, Math.floor(minU)); i <= Math.min(lastCell, Math.floor(maxU)); i++) {
        let cell = row;
        if (minU < i) cell = clipPolygon(cell, 'u', i, 1);
        if (maxU > i + 1) cell = clipPolygon(cell, 'u', i + 1, -1);
        const diagonal = i + j + 1;
        if (minSum < diagonal && maxSum > diagonal) {
          emitFan(clipPolygon(cell, 'diagonal', diagonal, -1), emit);
          emitFan(clipPolygon(cell, 'diagonal', diagonal, 1), emit);
        } else {
          emitFan(cell, emit);
        }
      }
    }
  }
}
