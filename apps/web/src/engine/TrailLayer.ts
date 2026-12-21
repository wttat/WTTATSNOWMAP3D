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

export type TerrainHeightSampler = (x: number, z: number, fallbackY: number) => number;

const tmpLinearColor = new THREE.Color();

function srgbUnitToLinear(r: number, g: number, b: number): [number, number, number] {
  tmpLinearColor.setRGB(r, g, b, THREE.SRGBColorSpace);
  return [tmpLinearColor.r, tmpLinearColor.g, tmpLinearColor.b];
}

type RibbonPattern = 'solid' | 'ungroomed' | 'dashed' | 'mogul';

/**
 * Build a 3-column terrain-conforming ribbon (Left — Center — Right) with semicircular
 * start/end caps so wide ski trails hug cross-slopes & ridges smoothly and merge cleanly
 * at trail junctions without square cut notches or terrain clipping.
 * Supports dashed off-piste (`backcountry`) and rhythmic dotted (`mogul`) patterns.
 */
function buildRibbonGeometry(
  points: RunPoint[],
  halfWidth: number,
  yOffset: number,
  colorMode: 'difficulty' | 'slope',
  diffHex: string,
  sampleHeight?: TerrainHeightSampler,
  pattern: RibbonPattern = 'solid'
): { geometry: THREE.BufferGeometry; colors: Float32Array } {
  const n = points.length;
  const capSegments = 6;
  const posList: number[] = [];
  const colList: number[] = [];
  const indices: number[] = [];

  const diffSrgb = hexToRgbUnit(diffHex);
  const diffRgb = srgbUnitToLinear(diffSrgb[0], diffSrgb[1], diffSrgb[2]);
  const sampleY = (x: number, z: number, fallbackY: number) =>
    (sampleHeight ? sampleHeight(x, z, fallbackY) : fallbackY) + yOffset;

  const pushVertex = (x: number, y: number, z: number, r: number, g: number, b: number): number => {
    const idx = posList.length / 3;
    posList.push(x, y, z);
    colList.push(r, g, b);
    return idx;
  };

  // Store tangents & colors per point for round end-caps
  const tangents: [number, number][] = [];
  const ptColors: [number, number, number][] = [];

  for (let i = 0; i < n; i++) {
    const p = points[i];
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(n - 1, i + 1)];

    let tx = next[0] - prev[0];
    let tz = next[2] - prev[2];
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    tangents.push([tx, tz]);

    const nx = -tz;
    const nz = tx;

    const xL = p[0] + nx * halfWidth;
    const zL = p[2] + nz * halfWidth;
    const xC = p[0];
    const zC = p[2];
    const xR = p[0] - nx * halfWidth;
    const zR = p[2] - nz * halfWidth;

    const yL = sampleY(xL, zL, p[1]);
    const yC = sampleY(xC, zC, p[1]);
    const yR = sampleY(xR, zR, p[1]);

    const [r, g, b] =
      colorMode === 'slope' ? srgbUnitToLinear(...slopeDegToRgbUnit(p[4])) : diffRgb;
    ptColors.push([r, g, b]);

    pushVertex(xL, yL, zL, r, g, b);
    pushVertex(xC, yC, zC, r, g, b);
    pushVertex(xR, yR, zR, r, g, b);

    if (i < n - 1) {
      let drawQuad = true;
      if (pattern === 'ungroomed') {
        // In-bounds ungroomed powder piste (crisp long 34m dash, 11m gap)
        const dMid = 0.5 * (p[5] + points[i + 1][5]);
        drawQuad = (dMid % 45) < 34;
      } else if (pattern === 'dashed') {
        // Off-piste / backcountry dashed ski route (24m dash, 18m gap)
        const dMid = 0.5 * (p[5] + points[i + 1][5]);
        drawQuad = (dMid % 42) < 24;
      } else if (pattern === 'mogul') {
        // Mogul bump rhythm (12m bump, 11m gap)
        const dMid = 0.5 * (p[5] + points[i + 1][5]);
        drawQuad = (dMid % 23) < 12;
      }
      if (drawQuad) {
        const aL = i * 3;
        const aC = aL + 1;
        const aR = aL + 2;
        const bL = aL + 3;
        const bC = aL + 4;
        const bR = aL + 5;
        // Left half quad & right half quad (CCW from +Y)
        indices.push(aL, bL, aC, aC, bL, bC);
        indices.push(aC, bC, aR, aR, bC, bR);
      }
    }
  }

  // Add smooth terrain-conforming semicircular round caps at start (i=0) and end (i=n-1)
  const addRoundCap = (ptIdx: number, isStart: boolean) => {
    const p = points[ptIdx];
    const [tx, tz] = tangents[ptIdx];
    const [r, g, b] = ptColors[ptIdx];
    const nx = -tz;
    const nz = tx;
    const dirSign = isStart ? -1 : 1;

    const centerIdx = ptIdx * 3 + 1;
    let prevRingIdx = isStart ? ptIdx * 3 : ptIdx * 3 + 2;

    for (let s = 1; s <= capSegments; s++) {
      const theta = (s / capSegments) * Math.PI;
      // Sweep from +n around dirSign*t to -n (for start) or -n around +t to +n (for end)
      const cosT = Math.cos(theta) * (isStart ? 1 : -1);
      const sinT = Math.sin(theta) * dirSign;

      let ringIdx: number;
      if (s === capSegments) {
        ringIdx = isStart ? ptIdx * 3 + 2 : ptIdx * 3;
      } else {
        const px = p[0] + (nx * cosT + tx * sinT) * halfWidth;
        const pz = p[2] + (nz * cosT + tz * sinT) * halfWidth;
        const py = sampleY(px, pz, p[1]);
        ringIdx = pushVertex(px, py, pz, r, g, b);
      }

      if (isStart) {
        indices.push(centerIdx, prevRingIdx, ringIdx);
      } else {
        indices.push(centerIdx, prevRingIdx, ringIdx);
      }
      prevRingIdx = ringIdx;
    }
  };

  if (n >= 2) {
    addRoundCap(0, true);
    addRoundCap(n - 1, false);
  }

  const positions = new Float32Array(posList);
  const colors = new Float32Array(colList);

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
  private flythroughActive = false;

  constructor() {
    this.group.name = 'TrailLayer';
    this.group.add(this.pulseGroup);

    // Build compact on-snow 3D scrubber beacon (low-profile glowing sphere + pulsing ring so close-up downhill POV stays unobstructed)
    const headGeo = new THREE.SphereGeometry(4.5, 16, 16);
    const headMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
    const head = new THREE.Mesh(headGeo, headMat);
    head.position.y = 6.5;

    const rimGeo = new THREE.RingGeometry(4.8, 7.2, 24);
    rimGeo.rotateX(-Math.PI / 2);
    const rimMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.92,
      toneMapped: false,
    });
    const rim = new THREE.Mesh(rimGeo, rimMat);
    rim.position.y = 5.4;

    const ringGeo = new THREE.RingGeometry(7.6, 12.2, 28);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.85,
      toneMapped: false,
    });
    this.cursorRing = new THREE.Mesh(ringGeo, ringMat);
    this.cursorRing.position.y = 5.2;

    this.cursorGroup.add(head, rim, this.cursorRing);
    this.cursorGroup.visible = false;
    this.group.add(this.cursorGroup);
  }

  public setRuns(
    runs: SkiRun[],
    colorMode: TrailColorMode,
    sampleHeight?: TerrainHeightSampler
  ): void {
    this.clearRuns();
    this.currentColorMode = colorMode;

    // Sort deterministically by difficulty (harder runs layered cleanly above easier connectors)
    // and assign small per-run vertical offsets so crossing/overlapping runs never Z-fight.
    const sortedRuns = [...runs].sort((a, b) => {
      const oa = DIFFICULTY_META[a.difficulty]?.order ?? 2;
      const ob = DIFFICULTY_META[b.difficulty]?.order ?? 2;
      return oa !== ob ? oa - ob : a.id.localeCompare(b.id);
    });

    const lastLayerIdx = Math.max(1, sortedRuns.length - 1);
    sortedRuns.forEach((run, layerIdx) => {
      const runGroup = new THREE.Group();
      runGroup.name = `run_${run.id}`;

      const ribbons: RunRenderBundle['ribbons'] = [];
      const borderMeshes: RunRenderBundle['borderMeshes'] = [];

      const mainHalfWidth = run.metrics.avgWidthM
        ? Math.max(4.5, Math.min(11.5, run.metrics.avgWidthM * 0.16))
        : 6.0;
      const borderHalfWidth = mainHalfWidth + 3.0;

      // Keep layer order without lifting paint away from the border or the trail junctions.
      const layerOffset = (layerIdx / lastLayerIdx) * 0.4;
      const borderYOffset = 4.0 + layerOffset;
      const mainYOffset = borderYOffset + 0.6;

      const pattern: RibbonPattern =
        run.grooming === 'mogul'
          ? 'mogul'
          : run.grooming === 'backcountry'
            ? 'dashed'
            : run.grooming === 'ungroomed'
              ? 'ungroomed'
              : 'solid';

      for (const seg of run.segments) {
        if (seg.points.length < 2) continue;
        const diffMeta = DIFFICULTY_META[seg.difficulty] ?? DIFFICULTY_META.intermediate;
        const ribbonHex = run.isPark ? '#f97316' : diffMeta.hex;

        // Crisp under-border ribbon for dark/black trails & visual separation against snow/slope map
        const borderBuilt = buildRibbonGeometry(
          seg.points,
          borderHalfWidth,
          borderYOffset,
          'difficulty',
          '#ffffff',
          sampleHeight,
          pattern
        );
        const borderMat = new THREE.MeshBasicMaterial({
          color: run.grooming === 'mogul' ? 0xf59e0b : run.isPark ? 0xfef08a : 0xffffff,
          transparent: true,
          opacity: 0.82,
          toneMapped: false,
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
        const diffBuilt = buildRibbonGeometry(
          seg.points,
          mainHalfWidth,
          mainYOffset,
          'difficulty',
          ribbonHex,
          sampleHeight,
          pattern
        );
        const slopeBuilt = buildRibbonGeometry(
          seg.points,
          mainHalfWidth,
          mainYOffset,
          'slope',
          ribbonHex,
          sampleHeight,
          pattern
        );
        slopeBuilt.geometry.dispose(); // only needed slope color buffer

        if (colorMode === 'slope') {
          diffBuilt.geometry.setAttribute('color', new THREE.BufferAttribute(slopeBuilt.colors, 3));
        }

        const mat = new THREE.MeshBasicMaterial({
          vertexColors: true,
          transparent: false,
          opacity: 1.0,
          toneMapped: false,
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
    });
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

      const highlightOffset = isSelected ? 3.0 : isHighlighted ? 1.5 : 0;
      for (const r of bundle.ribbons) {
        const needsAlpha = mainOpacity < 0.99;
        if (r.material.transparent !== needsAlpha) {
          r.material.transparent = needsAlpha;
          r.material.needsUpdate = true;
        }
        r.material.opacity = mainOpacity;
        r.mesh.renderOrder = isSelected ? 8 : isHighlighted ? 6 : 3;
        r.mesh.position.y = highlightOffset;
      }
      for (const b of bundle.borderMeshes) {
        b.material.opacity = borderOpacity;
        b.material.color.setHex(borderColor);
        b.mesh.renderOrder = isSelected ? 7 : isHighlighted ? 5 : 2;
        b.mesh.position.y = highlightOffset;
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

  public setFlythroughActive(active: boolean): void {
    this.flythroughActive = active;
    this.pulseGroup.visible = !active;
    if (active) {
      this.cursorGroup.visible = false;
    }
  }

  public setProfileCursor(pos: [number, number, number] | null): void {
    if (!pos) {
      this.cursorGroup.visible = false;
      return;
    }
    this.cursorGroup.visible = !this.flythroughActive;
    this.cursorGroup.position.set(pos[0], pos[1], pos[2]);
  }

  public update(dtSec: number): void {
    if (this.cursorGroup.visible) {
      const s = 1 + 0.18 * Math.sin(performance.now() * 0.006);
      this.cursorRing.scale.set(s, s, s);
    }

    if (this.flythroughActive || this.pulseMeshes.length === 0 || this.activeRunPoints.length < 2) return;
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
