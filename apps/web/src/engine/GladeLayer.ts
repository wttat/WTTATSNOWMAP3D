import * as THREE from 'three';
import type { GladeZone } from '../types/resort';
import type { TerrainHeightSampler } from './TrailLayer';

interface GladeVisualBundle {
  zone: GladeZone;
  group: THREE.Group;
  fillMat: THREE.MeshBasicMaterial;
  borderMat: THREE.LineDashedMaterial;
}

/**
 * Generates a crisp diagonal emerald-pine hatch pattern so tree-skiing glade zones
 * read clearly on both winter snow and 4K satellite textures without obscuring terrain relief.
 */
function createGladeHatchTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = 'rgba(16, 185, 129, 0.24)';
    ctx.fillRect(0, 0, size, size);

    ctx.strokeStyle = 'rgba(5, 150, 105, 0.58)';
    ctx.lineWidth = 4;
    for (let offset = -size; offset <= size * 2; offset += 16) {
      ctx.beginPath();
      ctx.moveTo(offset, 0);
      ctx.lineTo(offset + size, size);
      ctx.stroke();
    }

    // Subtle pine-dot accents
    ctx.fillStyle = 'rgba(110, 231, 183, 0.45)';
    ctx.beginPath();
    ctx.arc(16, 16, 2.2, 0, Math.PI * 2);
    ctx.arc(48, 48, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

type Tri2D = [[number, number], [number, number], [number, number]];

/** Recursively subdivide long triangle edges so the polygon drapes tightly over curved ridges. */
function subdivideTriangles(tris: Tri2D[], maxEdgeM = 65, depth = 0): Tri2D[] {
  if (depth >= 3) return tris;
  const out: Tri2D[] = [];
  for (const [a, b, c] of tris) {
    const ab = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const bc = Math.hypot(c[0] - b[0], c[1] - b[1]);
    const ca = Math.hypot(a[0] - c[0], a[1] - c[1]);
    if (Math.max(ab, bc, ca) <= maxEdgeM) {
      out.push([a, b, c]);
    } else {
      const mAB: [number, number] = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
      const mBC: [number, number] = [(b[0] + c[0]) * 0.5, (b[1] + c[1]) * 0.5];
      const mCA: [number, number] = [(c[0] + a[0]) * 0.5, (c[1] + a[1]) * 0.5];
      out.push(
        ...subdivideTriangles(
          [
            [a, mAB, mCA],
            [mAB, b, mBC],
            [mCA, mBC, c],
            [mAB, mBC, mCA],
          ],
          maxEdgeM,
          depth + 1
        )
      );
    }
  }
  return out;
}

/**
 * Renders terrain-conforming 3D translucent emerald-pine hatched glade zones (小树林/林间野雪区)
 * with dashed perimeter outlines.
 */
export class GladeLayer {
  public readonly group = new THREE.Group();
  private bundles = new Map<string, GladeVisualBundle>();
  private hatchTex: THREE.CanvasTexture;

  constructor() {
    this.group.name = 'GladeLayer';
    this.hatchTex = createGladeHatchTexture();
  }

  public setGlades(zones: GladeZone[] | undefined, sampleHeight?: TerrainHeightSampler): void {
    this.clearGlades();
    if (!zones || zones.length === 0) return;

    const sampleY = (x: number, z: number, fallbackY: number, lift = 3.2) =>
      (sampleHeight ? sampleHeight(x, z, fallbackY) : fallbackY) + lift;

    for (const zone of zones) {
      if (zone.polygon.length < 3) continue;
      const zoneGroup = new THREE.Group();
      zoneGroup.name = `glade_${zone.id}`;

      const fallbackY = zone.centroid[1];
      const contour = zone.polygon.map((p) => new THREE.Vector2(p[0], p[2]));
      const faceIndices = THREE.ShapeUtils.triangulateShape(contour, []);

      const baseTris: Tri2D[] = faceIndices.map(([i0, i1, i2]) => [
        [zone.polygon[i0][0], zone.polygon[i0][2]],
        [zone.polygon[i1][0], zone.polygon[i1][2]],
        [zone.polygon[i2][0], zone.polygon[i2][2]],
      ]);
      const fineTris = subdivideTriangles(baseTris, 65);

      const posArr = new Float32Array(fineTris.length * 9);
      const uvArr = new Float32Array(fineTris.length * 6);
      const uvScale = 1 / 95; // World-space repeating diagonal stripe density

      let pi = 0;
      let ui = 0;
      for (const [a, b, c] of fineTris) {
        for (const pt of [a, b, c]) {
          const y = sampleY(pt[0], pt[1], fallbackY, 3.2);
          posArr[pi++] = pt[0];
          posArr[pi++] = y;
          posArr[pi++] = pt[1];
          uvArr[ui++] = pt[0] * uvScale;
          uvArr[ui++] = pt[1] * uvScale;
        }
      }

      const fillGeo = new THREE.BufferGeometry();
      fillGeo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
      fillGeo.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
      fillGeo.computeBoundingSphere();

      const fillMat = new THREE.MeshBasicMaterial({
        map: this.hatchTex,
        color: 0xffffff,
        transparent: true,
        opacity: 0.78,
        side: THREE.DoubleSide,
        depthWrite: false,
        toneMapped: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });
      const fillMesh = new THREE.Mesh(fillGeo, fillMat);
      fillMesh.renderOrder = 1;
      zoneGroup.add(fillMesh);

      // Subdivided terrain-hugging perimeter dashed emerald border
      const borderPts: THREE.Vector3[] = [];
      const nPoly = zone.polygon.length;
      for (let i = 0; i < nPoly; i++) {
        const a = zone.polygon[i];
        const b = zone.polygon[(i + 1) % nPoly];
        const segLen = Math.hypot(b[0] - a[0], b[2] - a[2]);
        const steps = Math.max(1, Math.ceil(segLen / 35));
        for (let s = 0; s < steps; s++) {
          const t = s / steps;
          const x = a[0] + (b[0] - a[0]) * t;
          const z = a[2] + (b[2] - a[2]) * t;
          const y = sampleY(x, z, a[1] + (b[1] - a[1]) * t, 4.4);
          borderPts.push(new THREE.Vector3(x, y, z));
        }
      }
      if (borderPts.length > 0) borderPts.push(borderPts[0].clone());

      const borderGeo = new THREE.BufferGeometry().setFromPoints(borderPts);
      const borderMat = new THREE.LineDashedMaterial({
        color: 0x10b981,
        dashSize: 22,
        gapSize: 12,
        transparent: true,
        opacity: 0.92,
        toneMapped: false,
      });
      const borderLine = new THREE.Line(borderGeo, borderMat);
      borderLine.computeLineDistances();
      borderLine.renderOrder = 2;
      zoneGroup.add(borderLine);

      this.group.add(zoneGroup);
      this.bundles.set(zone.id, { zone, group: zoneGroup, fillMat, borderMat });
    }
  }

  public applySelection(selectedGladeId: string | null, hasOtherSelection: boolean): void {
    for (const bundle of this.bundles.values()) {
      const isSelected = bundle.zone.id === selectedGladeId;
      if (selectedGladeId) {
        bundle.fillMat.opacity = isSelected ? 0.98 : 0.25;
        bundle.borderMat.color.setHex(isSelected ? 0x6ee7b7 : 0x10b981);
        bundle.borderMat.opacity = isSelected ? 1.0 : 0.3;
      } else if (hasOtherSelection) {
        bundle.fillMat.opacity = 0.28;
        bundle.borderMat.color.setHex(0x10b981);
        bundle.borderMat.opacity = 0.35;
      } else {
        bundle.fillMat.opacity = 0.78;
        bundle.borderMat.color.setHex(0x10b981);
        bundle.borderMat.opacity = 0.92;
      }
    }
  }

  private clearGlades(): void {
    for (const bundle of this.bundles.values()) {
      bundle.group.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh || (obj as THREE.Line).isLine) {
          const m = obj as THREE.Mesh | THREE.Line;
          m.geometry?.dispose();
          if (Array.isArray(m.material)) m.material.forEach((mm) => mm.dispose());
          else m.material?.dispose();
        }
      });
      this.group.remove(bundle.group);
    }
    this.bundles.clear();
  }

  public dispose(): void {
    this.clearGlades();
    this.hatchTex.dispose();
  }
}
