import * as THREE from 'three';
import type { RunPoint } from '../types/resort';
import { hexToRgbUnit, slopeDegToRgbUnit } from './colors';
import { TerrainDrape, type DrapeVertex } from './terrainDrape';

export type RibbonPattern = 'solid' | 'ungroomed' | 'dashed' | 'mogul';

function showsSpan(pattern: RibbonPattern, distance: number): boolean {
  switch (pattern) {
    case 'ungroomed': return distance % 45 < 34;
    case 'dashed': return distance % 42 < 24;
    case 'mogul': return distance % 23 < 12;
    case 'solid': return true;
  }
}

export function buildTrailRibbon(
  points: readonly RunPoint[],
  terrain: TerrainDrape,
  halfWidth: number,
  diffHex: string,
  pattern: RibbonPattern
) {
  const borderHalfWidth = halfWidth + 3;
  const widths = [-borderHalfWidth, -halfWidth, 0, halfWidth, borderHalfWidth] as const;
  const rows = points.map((p, i) => {
    const before = points[Math.max(0, i - 1)];
    const after = points[Math.min(points.length - 1, i + 1)];
    const dx = after[0] - before[0];
    const dz = after[2] - before[2];
    const len = Math.hypot(dx, dz) || 1;
    const tx = dx / len;
    const tz = dz / len;
    const offset = (across: number, along = 0) =>
      terrain.vertex(p[0] - tz * across + tx * along, p[2] + tx * across + tz * along, p[4]);
    return { vertices: widths.map((w) => offset(w)), offset };
  });

  const positions: number[] = [];
  const slopeColors: number[] = [];
  const fillIndices: number[] = [];
  const borderIndices: number[] = [];
  const indicesByVertex = new Map<DrapeVertex, number>();
  const shared = new Map<string, number>();
  const color = new THREE.Color();

  const vertexIndex = (vertex: DrapeVertex) => {
    const cached = indicesByVertex.get(vertex);
    if (cached !== undefined) return cached;
    const [worldX, worldY, worldZ] = terrain.position(vertex);
    const x = Math.fround(worldX);
    const y = Math.fround(worldY);
    const z = Math.fround(worldZ);
    const key = `${x},${y},${z},${Math.fround(vertex.slope)}`;
    const existing = shared.get(key);
    if (existing !== undefined) {
      indicesByVertex.set(vertex, existing);
      return existing;
    }
    const index = positions.length / 3;
    indicesByVertex.set(vertex, index);
    shared.set(key, index);
    positions.push(x, y, z);
    color.setRGB(...slopeDegToRgbUnit(vertex.slope), THREE.SRGBColorSpace);
    slopeColors.push(color.r, color.g, color.b);
    return index;
  };
  const emitFill = (a: DrapeVertex, b: DrapeVertex, c: DrapeVertex) =>
    fillIndices.push(vertexIndex(a), vertexIndex(b), vertexIndex(c));
  const emitBorder = (a: DrapeVertex, b: DrapeVertex, c: DrapeVertex) =>
    borderIndices.push(vertexIndex(a), vertexIndex(b), vertexIndex(c));

  for (let i = 1; i < rows.length; i++) {
    const distance = (points[i - 1][5] + points[i][5]) * 0.5;
    if (!showsSpan(pattern, distance)) continue;
    const a = rows[i - 1].vertices;
    const b = rows[i].vertices;
    for (let j = 0; j < widths.length - 1; j++) {
      const emit = j === 0 || j === widths.length - 2 ? emitBorder : emitFill;
      terrain.splitQuad(a[j], b[j], b[j + 1], a[j + 1], emit);
    }
  }

  const addCap = ({ vertices, offset }: (typeof rows)[number], direction: -1 | 1) => {
    let outer = vertices[0];
    let inner = vertices[1];
    for (let i = 1; i <= 6; i++) {
      const theta = (i / 6) * Math.PI;
      const across = -Math.cos(theta);
      const along = direction * Math.sin(theta);
      const nextInner = i === 6 ? vertices[3] : offset(across * halfWidth, along * halfWidth);
      const nextOuter = i === 6 ? vertices[4] : offset(across * borderHalfWidth, along * borderHalfWidth);
      terrain.splitTriangle(vertices[2], inner, nextInner, emitFill);
      terrain.splitQuad(outer, nextOuter, nextInner, inner, emitBorder);
      inner = nextInner;
      outer = nextOuter;
    }
  };
  addCap(rows[0], -1);
  addCap(rows[rows.length - 1], 1);

  color.setRGB(...hexToRgbUnit(diffHex), THREE.SRGBColorSpace);
  const diffColors = new Float32Array(positions.length);
  for (let i = 0; i < diffColors.length; i += 3) {
    diffColors[i] = color.r;
    diffColors[i + 1] = color.g;
    diffColors[i + 2] = color.b;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(fillIndices.concat(borderIndices));
  geometry.addGroup(0, fillIndices.length, 0);
  geometry.addGroup(fillIndices.length, borderIndices.length, 1);
  geometry.computeBoundingSphere();

  return {
    geometry,
    diffColors,
    slopeColors: new Float32Array(slopeColors),
    centerline: terrain.projectLine(rows.map(({ vertices }) => vertices[2])),
  };
}
