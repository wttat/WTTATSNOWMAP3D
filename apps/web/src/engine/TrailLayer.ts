import * as THREE from 'three';
import type { DifficultyFilter, RunPoint, SkiRun, TrailColorMode } from '../types/resort';
import { DIFFICULTY_META, matchesDifficultyFilter } from './colors';
import { TerrainDrape, type TerrainHeightGrid, type TerrainPosition } from './terrainDrape';
import { buildTrailRibbon, type RibbonPattern } from './trailRibbon';

interface RunRenderBundle {
  run: SkiRun;
  group: THREE.Group;
  fill: THREE.MeshBasicMaterial;
  border: THREE.MeshBasicMaterial;
  ribbons: {
    geometry: THREE.BufferGeometry;
    color: THREE.BufferAttribute;
    diffColors: Float32Array;
    slopeColors: Float32Array;
  }[];
}

export type TerrainHeightSampler = (x: number, z: number, fallbackY: number) => number;
export type TrailPickPaths = ReadonlyMap<string, readonly (readonly TerrainPosition[])[]>;

export class TrailLayer {
  public readonly group = new THREE.Group();
  private bundles: Map<string, RunRenderBundle> = new Map();
  private readonly pickPaths = new Map<string, TerrainPosition[][]>();
  private currentColorMode: TrailColorMode = 'difficulty';

  // Selected run animated downhill pulse marker & interactive profile scrubber pin
  private pulseGroup = new THREE.Group();
  private pulseMeshes: THREE.Mesh[] = [];
  private activeRunPoints: RunPoint[] = [];
  private pulseRunId: string | null = null;
  // Shared by all pulse markers: rebuilding markers must never dispose and recompile a material
  private readonly pulseGeometry = new THREE.ConeGeometry(7.5, 18, 6).rotateX(Math.PI / 2);
  private readonly pulseMaterial = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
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
    grid: TerrainHeightGrid
  ): void {
    this.clearRuns();
    this.currentColorMode = colorMode;
    const terrain = new TerrainDrape(grid);

    const sortedRuns = [...runs].sort((a, b) => {
      const oa = DIFFICULTY_META[a.difficulty]?.order ?? 2;
      const ob = DIFFICULTY_META[b.difficulty]?.order ?? 2;
      return oa !== ob ? oa - ob : a.id.localeCompare(b.id);
    });

    for (const run of sortedRuns) {
      const runGroup = new THREE.Group();
      runGroup.name = `run_${run.id}`;

      const ribbons: RunRenderBundle['ribbons'] = [];
      const centerlines: TerrainPosition[][] = [];
      const rank = DIFFICULTY_META[run.difficulty]?.order ?? 2;
      const fill = new THREE.MeshBasicMaterial({
        vertexColors: true,
        toneMapped: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -4 - rank,
      });
      const border = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.65,
        toneMapped: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -2 - rank,
        depthWrite: false,
      });

      const mainHalfWidth = run.metrics.avgWidthM
        ? Math.max(4.5, Math.min(11.5, run.metrics.avgWidthM * 0.16))
        : 6.0;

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

        const { geometry, diffColors, slopeColors, centerline } = buildTrailRibbon(
          seg.points,
          terrain,
          mainHalfWidth,
          ribbonHex,
          pattern
        );
        const color = new THREE.BufferAttribute(
          colorMode === 'slope' ? slopeColors : diffColors, 3
        );
        geometry.setAttribute('color', color);
        runGroup.add(new THREE.Mesh(geometry, [fill, border]));
        ribbons.push({ geometry, color, diffColors, slopeColors });
        centerlines.push(centerline);
      }

      this.group.add(runGroup);
      this.bundles.set(run.id, { run, group: runGroup, fill, border, ribbons });
      this.pickPaths.set(run.id, centerlines);
    }
  }

  public get pickingPaths(): TrailPickPaths {
    return this.pickPaths;
  }

  public setColorMode(mode: TrailColorMode): void {
    if (this.currentColorMode === mode) return;
    this.currentColorMode = mode;
    for (const bundle of this.bundles.values()) {
      for (const r of bundle.ribbons) {
        r.color.array = mode === 'slope' ? r.slopeColors : r.diffColors;
        r.color.needsUpdate = true;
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

      if (hasSelection) {
        if (isSelected) {
          mainOpacity = 1.0;
          borderOpacity = 0.98;
          borderColor = 0x38bdf8; // luminous sky highlight outline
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

      const needsAlpha = mainOpacity < 0.99;
      if (bundle.fill.transparent !== needsAlpha) {
        bundle.fill.transparent = needsAlpha;
        bundle.fill.needsUpdate = true;
      }
      bundle.fill.opacity = mainOpacity;
      bundle.border.opacity = borderOpacity;
      bundle.border.color.setHex(borderColor);
      // Prioritize crossings and highlights in the depth buffer, not by moving the ribbon.
      const rank = DIFFICULTY_META[bundle.run.difficulty]?.order ?? 2;
      const priority = rank + (isSelected ? 16 : isHighlighted ? 8 : 0);
      bundle.group.renderOrder = priority + 2;
      bundle.fill.polygonOffsetUnits = -4 - priority;
      bundle.border.polygonOffsetUnits = -2 - priority;
    }

    this.rebuildPulseMarkers(selectedRun);
  }

  private rebuildPulseMarkers(run: SkiRun | null): void {
    // Called on every visual state update (filter, selection, day/night); only a new run needs new markers
    if ((run?.id ?? null) === this.pulseRunId) return;
    this.pulseRunId = run?.id ?? null;
    for (const m of this.pulseMeshes) this.pulseGroup.remove(m);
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
      const mesh = new THREE.Mesh(this.pulseGeometry, this.pulseMaterial);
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
      }
      bundle.fill.dispose();
      bundle.border.dispose();
      this.group.remove(bundle.group);
    }
    this.bundles.clear();
    this.pickPaths.clear();
    this.rebuildPulseMarkers(null);
    this.cursorGroup.visible = false;
  }

  public dispose(): void {
    this.clearRuns();
    this.pulseGeometry.dispose();
    this.pulseMaterial.dispose();
    this.cursorGroup.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const m = obj as THREE.Mesh;
        m.geometry?.dispose();
        (m.material as THREE.Material)?.dispose();
      }
    });
  }
}
