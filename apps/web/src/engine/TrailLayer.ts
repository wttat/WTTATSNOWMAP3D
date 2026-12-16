import * as THREE from 'three';
import type { DifficultyFilter, RunPoint, SkiRun, TrailColorMode } from '../types/resort';
import { DIFFICULTY_META, hexToRgbUnit, matchesDifficultyFilter, slopeDegToRgbUnit } from './colors';

interface RunRenderBundle {
  run: SkiRun;
  group: THREE.Group;
  ribbons: {
    mesh: THREE.Mesh;
    geometry: THREE.BufferGeometry;
    material: THREE.MeshBasicMaterial;
    diffColors: Float32Array;
    slopeColors: Float32Array;
  }[];
  borderMeshes: {
    mesh: THREE.Mesh;
    geometry: THREE.BufferGeometry;
    material: THREE.MeshBasicMaterial;
  }[];
}

function buildRibbonGeometry(
  points: RunPoint[],
  halfWidth: number,
  yOffset: number,
  colorMode: 'difficulty' | 'slope',
  diffHex: string
): { geometry: THREE.BufferGeometry; colors: Float32Array } {
  const n = points.length;
  const positions = new Float32Array(n * 2 * 3);
  const colors = new Float32Array(n * 2 * 3);
  const indices: number[] = [];

  const diffRgb = hexToRgbUnit(diffHex);

  for (let i = 0; i < n; i++) {
    const p = points[i];
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(n - 1, i + 1)];

    let tx = next[0] - prev[0];
    let tz = next[2] - prev[2];
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;

    // Perpendicular horizontal vector
    const nx = -tz;
    const nz = tx;

    const xL = p[0] + nx * halfWidth;
    const zL = p[2] + nz * halfWidth;
    const xR = p[0] - nx * halfWidth;
    const zR = p[2] - nz * halfWidth;
    const y = p[1] + yOffset;

    const vBase = i * 6;
    positions[vBase] = xL;
    positions[vBase + 1] = y;
    positions[vBase + 2] = zL;
    positions[vBase + 3] = xR;
    positions[vBase + 4] = y;
    positions[vBase + 5] = zR;

    const [r, g, b] = colorMode === 'slope' ? slopeDegToRgbUnit(p[4]) : diffRgb;
    colors[vBase] = r;
    colors[vBase + 1] = g;
    colors[vBase + 2] = b;
    colors[vBase + 3] = r;
    colors[vBase + 4] = g;
    colors[vBase + 5] = b;

    if (i < n - 1) {
      const a = i * 2;
      const bIdx = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, c, bIdx, bIdx, c, d);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();

  return { geometry, colors };
}

export class TrailLayer {
  public readonly group = new THREE.Group();
  private bundles: Map<string, RunRenderBundle> = new Map();
  private currentColorMode: TrailColorMode = 'difficulty';

  // Selected run animated downhill pulse marker & interactive profile scrubber pin
  private pulseGroup = new THREE.Group();
  private pulseMeshes: THREE.Mesh[] = [];
  private activeRunPoints: RunPoint[] = [];
  private pulsePhase = 0;

  private cursorGroup = new THREE.Group();
  private cursorRing: THREE.Mesh;

  constructor() {
    this.group.name = 'TrailLayer';
    this.group.add(this.pulseGroup);

    // Build 3D profile scrubber beacon (vertical laser pole + floating sphere + ring)
    const poleGeo = new THREE.CylinderGeometry(2.2, 1.0, 56, 12);
    const poleMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.9 });
    const pole = new THREE.Mesh(poleGeo, poleMat);
    pole.position.y = 28;

    const headGeo = new THREE.SphereGeometry(7.5, 16, 16);
    const headMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const head = new THREE.Mesh(headGeo, headMat);
    head.position.y = 58;

    const ringGeo = new THREE.RingGeometry(9, 15, 24);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.85,
    });
    this.cursorRing = new THREE.Mesh(ringGeo, ringMat);
    this.cursorRing.position.y = 5;

    this.cursorGroup.add(pole, head, this.cursorRing);
    this.cursorGroup.visible = false;
    this.group.add(this.cursorGroup);
  }

  public setRuns(runs: SkiRun[], colorMode: TrailColorMode): void {
    this.clearRuns();
    this.currentColorMode = colorMode;

    for (const run of runs) {
      const runGroup = new THREE.Group();
      runGroup.name = `run_${run.id}`;

      const ribbons: RunRenderBundle['ribbons'] = [];
      const borderMeshes: RunRenderBundle['borderMeshes'] = [];

      const mainHalfWidth = run.metrics.avgWidthM
        ? Math.max(4.5, Math.min(11.5, run.metrics.avgWidthM * 0.16))
        : 6.0;
      const borderHalfWidth = mainHalfWidth + 3.2;

      for (const seg of run.segments) {
        if (seg.points.length < 2) continue;
        const diffMeta = DIFFICULTY_META[seg.difficulty] ?? DIFFICULTY_META.intermediate;

        // Crisp white under-border ribbon for dark/black trails & visual separation against snow/slope map
        const borderBuilt = buildRibbonGeometry(seg.points, borderHalfWidth, 3.0, 'difficulty', '#ffffff');
        const borderMat = new THREE.MeshBasicMaterial({
          color: 0xffffff,
          transparent: true,
          opacity: 0.72,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
          depthWrite: false,
        });
        const borderMesh = new THREE.Mesh(borderBuilt.geometry, borderMat);
        borderMesh.renderOrder = 2;
        runGroup.add(borderMesh);
        borderMeshes.push({ mesh: borderMesh, geometry: borderBuilt.geometry, material: borderMat });

        // Main colored ribbon
        const diffBuilt = buildRibbonGeometry(seg.points, mainHalfWidth, 4.2, 'difficulty', diffMeta.hex);
        const slopeBuilt = buildRibbonGeometry(seg.points, mainHalfWidth, 4.2, 'slope', diffMeta.hex);
        slopeBuilt.geometry.dispose(); // only needed slope color buffer

        if (colorMode === 'slope') {
          diffBuilt.geometry.setAttribute('color', new THREE.BufferAttribute(slopeBuilt.colors, 3));
        }

        const mat = new THREE.MeshBasicMaterial({
          vertexColors: true,
          transparent: false,
          opacity: 1.0,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        });
        const mesh = new THREE.Mesh(diffBuilt.geometry, mat);
        mesh.renderOrder = 3;
        runGroup.add(mesh);

        ribbons.push({
          mesh,
          geometry: diffBuilt.geometry,
          material: mat,
          diffColors: diffBuilt.colors,
          slopeColors: slopeBuilt.colors,
        });
      }

      this.group.add(runGroup);
      this.bundles.set(run.id, { run, group: runGroup, ribbons, borderMeshes });
    }
  }

  public setColorMode(mode: TrailColorMode): void {
    if (this.currentColorMode === mode) return;
    this.currentColorMode = mode;
    for (const bundle of this.bundles.values()) {
      for (const r of bundle.ribbons) {
        const arr = mode === 'slope' ? r.slopeColors : r.diffColors;
        r.geometry.setAttribute('color', new THREE.BufferAttribute(arr, 3));
        r.geometry.attributes.color.needsUpdate = true;
      }
    }
  }

  public applyVisualState(params: {
    filter: DifficultyFilter;
    selectedRunId: string | null;
    highlightedRunIds: Set<string>;
    nightMode: boolean;
  }): void {
    const { filter, selectedRunId, highlightedRunIds, nightMode } = params;
    const hasSelection = Boolean(selectedRunId) || highlightedRunIds.size > 0;

    let selectedRun: SkiRun | null = null;

    for (const bundle of this.bundles.values()) {
      const visible = matchesDifficultyFilter(bundle.run, filter);
      bundle.group.visible = visible;
      if (!visible) continue;

      const isSelected = bundle.run.id === selectedRunId;
      const isHighlighted = highlightedRunIds.has(bundle.run.id);
      const litBoost = nightMode && bundle.run.isLit;
      if (isSelected) selectedRun = bundle.run;

      let mainOpacity = 1.0;
      let borderOpacity = 0.65;
      let borderColor = 0xffffff;
      let scaleY = 1;

      if (hasSelection) {
        if (isSelected) {
          mainOpacity = 1.0;
          borderOpacity = 0.98;
          borderColor = 0x38bdf8; // luminous sky highlight outline
          scaleY = 1.0;
        } else if (isHighlighted) {
          mainOpacity = 1.0;
          borderOpacity = 0.92;
          borderColor = 0xfef08a; // reachable runs from selected lift glow warm gold
        } else {
          mainOpacity = 0.24;
          borderOpacity = 0.08;
        }
      } else if (nightMode) {
        mainOpacity = litBoost ? 1.0 : 0.28;
        borderOpacity = litBoost ? 0.9 : 0.08;
        borderColor = litBoost ? 0xfde047 : 0x475569;
      }

      for (const r of bundle.ribbons) {
        const needsAlpha = mainOpacity < 0.99;
        if (r.material.transparent !== needsAlpha) {
          r.material.transparent = needsAlpha;
          r.material.needsUpdate = true;
        }
        r.material.opacity = mainOpacity;
        r.mesh.renderOrder = isSelected ? 8 : isHighlighted ? 6 : 3;
        r.mesh.position.y = isSelected ? 3.0 : isHighlighted ? 1.5 : 0;
      }
      for (const b of bundle.borderMeshes) {
        b.material.opacity = borderOpacity;
        b.material.color.setHex(borderColor);
        b.mesh.renderOrder = isSelected ? 7 : isHighlighted ? 5 : 2;
        b.mesh.position.y = isSelected ? 2.6 : isHighlighted ? 1.2 : 0;
        b.mesh.scale.set(1, scaleY, 1);
      }
    }

    this.rebuildPulseMarkers(selectedRun);
  }

  private rebuildPulseMarkers(run: SkiRun | null): void {
    for (const m of this.pulseMeshes) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
      this.pulseGroup.remove(m);
    }
    this.pulseMeshes = [];
    this.activeRunPoints = [];

    if (!run) return;
    const pts: RunPoint[] = [];
    for (const seg of run.segments) {
      pts.push(...seg.points);
    }
    if (pts.length < 2) return;
    this.activeRunPoints = pts;

    const count = Math.min(8, Math.max(3, Math.floor(run.metrics.length3dM / 320)));
    for (let i = 0; i < count; i++) {
      const coneGeo = new THREE.ConeGeometry(7.5, 18, 6);
      coneGeo.rotateX(Math.PI / 2);
      const mat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
      const mesh = new THREE.Mesh(coneGeo, mat);
      mesh.renderOrder = 10;
      this.pulseGroup.add(mesh);
      this.pulseMeshes.push(mesh);
    }
  }

  public setProfileCursor(pos: [number, number, number] | null): void {
    if (!pos) {
      this.cursorGroup.visible = false;
      return;
    }
    this.cursorGroup.visible = true;
    this.cursorGroup.position.set(pos[0], pos[1], pos[2]);
  }

  public update(dtSec: number): void {
    if (this.cursorGroup.visible) {
      const s = 1 + 0.18 * Math.sin(performance.now() * 0.006);
      this.cursorRing.scale.set(s, s, s);
    }

    if (this.pulseMeshes.length === 0 || this.activeRunPoints.length < 2) return;
    this.pulsePhase = (this.pulsePhase + dtSec * 0.16) % 1;
    const pts = this.activeRunPoints;
    const maxIdx = pts.length - 1;

    for (let i = 0; i < this.pulseMeshes.length; i++) {
      const t = (this.pulsePhase + i / this.pulseMeshes.length) % 1;
      const fIdx = t * maxIdx;
      const i0 = Math.min(maxIdx - 1, Math.floor(fIdx));
      const frac = fIdx - i0;
      const p0 = pts[i0];
      const p1 = pts[i0 + 1];

      const x = p0[0] + (p1[0] - p0[0]) * frac;
      const y = p0[1] + (p1[1] - p0[1]) * frac + 9.5;
      const z = p0[2] + (p1[2] - p0[2]) * frac;

      const mesh = this.pulseMeshes[i];
      mesh.position.set(x, y, z);
      mesh.lookAt(p1[0], p1[1] + 9.5, p1[2]);
    }
  }

  private clearRuns(): void {
    for (const bundle of this.bundles.values()) {
      for (const r of bundle.ribbons) {
        r.geometry.dispose();
        r.material.dispose();
      }
      for (const b of bundle.borderMeshes) {
        b.geometry.dispose();
        b.material.dispose();
      }
      this.group.remove(bundle.group);
    }
    this.bundles.clear();
    this.rebuildPulseMarkers(null);
    this.cursorGroup.visible = false;
  }

  public dispose(): void {
    this.clearRuns();
    this.cursorGroup.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const m = obj as THREE.Mesh;
        m.geometry?.dispose();
        (m.material as THREE.Material)?.dispose();
      }
    });
  }
}
