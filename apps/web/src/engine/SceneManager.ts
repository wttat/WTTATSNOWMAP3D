import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type {
  CameraPose,
  CameraPreset,
  DifficultyFilter,
  ProjectedLabel,
  ResortData,
  TerrainLayerMode,
  TrailColorMode,
} from '../types/resort';
import { DIFFICULTY_META, getLiftMeta, matchesDifficultyFilter } from './colors';
import { LiftLayer } from './LiftLayer';
import { pickFeatureAtScreenPoint } from './PickingService';
import { TerrainLayer } from './TerrainLayer';
import { TrailLayer } from './TrailLayer';

interface CameraTween {
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  startTarget: THREE.Vector3;
  endTarget: THREE.Vector3;
  elapsed: number;
  duration: number;
}

export interface SceneCallbacks {
  onSelectRun: (runId: string | null) => void;
  onSelectLift: (liftId: string | null) => void;
  onClearSelection: () => void;
  onLabelsUpdated: (labels: ProjectedLabel[]) => void;
}

export class SceneManager {
  private container: HTMLElement;
  private callbacks: SceneCallbacks;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;

  private sunLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private fillLight: THREE.DirectionalLight;

  private terrainLayer = new TerrainLayer();
  private trailLayer = new TrailLayer();
  private liftLayer = new LiftLayer();
  private gpsGroup = new THREE.Group();
  private gpsPulseRing: THREE.Mesh;

  private resort: ResortData | null = null;
  private currentFilter: DifficultyFilter = 'all';
  private selectedRunId: string | null = null;
  private selectedLiftId: string | null = null;
  private showLabels = true;
  private nightMode = false;

  private tween: CameraTween | null = null;
  private rafId: number | null = null;
  private lastTime = 0;
  private labelTick = 0;
  private paused = false;
  private disposed = false;

  private pointerDownPos: { x: number; y: number; time: number } | null = null;
  private resizeObserver: ResizeObserver;

  private readonly tmpVec = new THREE.Vector3();

  constructor(container: HTMLElement, callbacks: SceneCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false,
    });
    // Strict iOS Safari / WebGL memory ceiling: cap DPR at 2
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;

    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.touchAction = 'none';
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xdbeafe);
    this.scene.fog = new THREE.FogExp2(0xdbeafe, 0.000055);

    this.camera = new THREE.PerspectiveCamera(44, width / height, 20, 26000);
    this.camera.position.set(1800, 1600, 2200);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.075;
    this.controls.rotateSpeed = 0.68;
    this.controls.zoomSpeed = 0.9;
    this.controls.panSpeed = 0.85;
    this.controls.screenSpacePanning = false;
    this.controls.minPolarAngle = 0.14;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.1;
    this.controls.minDistance = 380;
    this.controls.maxDistance = 8800;

    // Alpine sunlight rig
    this.hemiLight = new THREE.HemisphereLight(0xe0f2fe, 0x94a3b8, 1.15);
    this.sunLight = new THREE.DirectionalLight(0xfffbeb, 1.35);
    this.sunLight.position.set(2200, 3600, 1900);
    this.fillLight = new THREE.DirectionalLight(0x93c5fd, 0.45);
    this.fillLight.position.set(-2400, 1800, -1800);

    this.scene.add(this.hemiLight, this.sunLight, this.fillLight);
    this.scene.add(this.terrainLayer.group, this.trailLayer.group, this.liftLayer.group);

    // Live GPS glowing blue beacon
    const dotGeo = new THREE.SphereGeometry(12, 16, 16);
    const dotMat = new THREE.MeshBasicMaterial({ color: 0x0ea5e9 });
    const dotMesh = new THREE.Mesh(dotGeo, dotMat);
    const haloGeo = new THREE.RingGeometry(16, 26, 24);
    haloGeo.rotateX(-Math.PI / 2);
    const haloMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.75,
    });
    this.gpsPulseRing = new THREE.Mesh(haloGeo, haloMat);
    this.gpsGroup.add(dotMesh, this.gpsPulseRing);
    this.gpsGroup.visible = false;
    this.scene.add(this.gpsGroup);

    // Event listeners
    this.renderer.domElement.addEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.addEventListener('pointerup', this.handlePointerUp);
    this.renderer.domElement.addEventListener('webglcontextlost', this.handleContextLost);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    this.lastTime = performance.now();
    this.startLoop();
  }

  public async loadResort(
    resort: ResortData,
    urls: { glb: string; albedo: string; slope: string },
    options: {
      trailColorMode: TrailColorMode;
      terrainLayerMode: TerrainLayerMode;
      nightMode: boolean;
      animateLifts: boolean;
    }
  ): Promise<void> {
    this.resort = resort;
    this.selectedRunId = null;
    this.selectedLiftId = null;
    this.currentFilter = 'all';
    this.gpsGroup.visible = false;

    await this.terrainLayer.load(
      urls.glb,
      urls.albedo,
      urls.slope,
      this.renderer.capabilities.getMaxAnisotropy()
    );
    if (this.disposed) return;

    this.trailLayer.setRuns(resort.runs, options.trailColorMode);
    this.liftLayer.setLifts(resort.lifts);
    this.liftLayer.setAnimate(options.animateLifts);

    this.setEnvironment(options.terrainLayerMode, options.nightMode);
    this.syncVisualState();

    // Jump cleanly to overview pose for the newly loaded resort
    const pose = resort.cameras.overview;
    this.tween = null;
    this.camera.position.set(...pose.position);
    this.controls.target.set(...pose.target);
    this.controls.maxDistance = resort.bounds.radiusM * 3.1;
    this.controls.update();

    this.emitLabels();
  }

  public setEnvironment(terrainMode: TerrainLayerMode, nightMode: boolean): void {
    this.nightMode = nightMode;
    this.terrainLayer.setMode(terrainMode, nightMode);

    if (nightMode) {
      const sky = new THREE.Color(0x0b132b);
      this.scene.background = sky;
      this.scene.fog = new THREE.FogExp2(0x0b132b, 0.000075);
      this.hemiLight.intensity = 0.45;
      this.sunLight.intensity = 0.55;
      this.fillLight.intensity = 0.35;
    } else {
      const sky = new THREE.Color(0xdbeafe);
      this.scene.background = sky;
      this.scene.fog = new THREE.FogExp2(0xdbeafe, 0.000048);
      this.hemiLight.intensity = 1.15;
      this.sunLight.intensity = 1.35;
      this.fillLight.intensity = 0.45;
    }
    this.syncVisualState();
  }

  public setTrailColorMode(mode: TrailColorMode): void {
    this.trailLayer.setColorMode(mode);
  }

  public setAnimateLifts(enabled: boolean): void {
    this.liftLayer.setAnimate(enabled);
  }

  public setShowLabels(show: boolean): void {
    this.showLabels = show;
    if (!show) {
      this.callbacks.onLabelsUpdated([]);
    } else {
      this.emitLabels();
    }
  }

  public setDifficultyFilter(filter: DifficultyFilter): void {
    this.currentFilter = filter;
    this.syncVisualState();
    this.emitLabels();
  }

  public setSelection(runId: string | null, liftId: string | null, flyTo = true): void {
    this.selectedRunId = runId;
    this.selectedLiftId = liftId;
    this.syncVisualState();

    if (flyTo && this.resort) {
      if (runId) {
        const run = this.resort.runs.find((r) => r.id === runId);
        if (run) this.flyToRun(run);
      } else if (liftId) {
        const lift = this.resort.lifts.find((l) => l.id === liftId);
        if (lift) this.flyToLift(lift);
      }
    }
    this.emitLabels();
  }

  public setProfileCursor(pos: [number, number, number] | null): void {
    this.trailLayer.setProfileCursor(pos);
  }

  public setGpsLocalPosition(pos: [number, number, number] | null): void {
    if (!pos) {
      this.gpsGroup.visible = false;
      return;
    }
    this.gpsGroup.visible = true;
    this.gpsGroup.position.set(pos[0], pos[1], pos[2]);
    this.flyToPose({
      position: [pos[0] + 450, pos[1] + 420, pos[2] + 520],
      target: [pos[0], pos[1], pos[2]],
    });
  }

  public flyToPreset(preset: CameraPreset): void {
    if (!this.resort) return;
    this.flyToPose(this.resort.cameras[preset]);
  }

  private flyToPose(pose: CameraPose, duration = 0.72): void {
    this.tween = {
      startPos: this.camera.position.clone(),
      endPos: new THREE.Vector3(...pose.position),
      startTarget: this.controls.target.clone(),
      endTarget: new THREE.Vector3(...pose.target),
      elapsed: 0,
      duration,
    };
  }

  private flyToRun(run: ResortData['runs'][number]): void {
    const box = new THREE.Box3();
    for (const seg of run.segments) {
      for (const p of seg.points) {
        box.expandByPoint(this.tmpVec.set(p[0], p[1], p[2]));
      }
    }
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const dist = Math.max(760, Math.min(2800, size.length() * 1.15));

    // Keep current camera horizontal bearing for comfortable orientation while zooming in
    const dir = this.camera.position.clone().sub(this.controls.target);
    dir.y = 0;
    if (dir.lengthSq() < 1) dir.set(0.5, 0, 0.86);
    dir.normalize();

    const endPos = new THREE.Vector3(
      center.x + dir.x * dist * 0.82,
      center.y + dist * 0.56,
      center.z + dir.z * dist * 0.82
    );
    this.flyToPose({ position: [endPos.x, endPos.y, endPos.z], target: [center.x, center.y, center.z] });
  }

  private flyToLift(lift: ResortData['lifts'][number]): void {
    const b = lift.bottomStation.pos;
    const t = lift.topStation.pos;
    const cx = (b[0] + t[0]) * 0.5;
    const cy = (b[1] + t[1]) * 0.5 + 30;
    const cz = (b[2] + t[2]) * 0.5;
    const span = Math.hypot(t[0] - b[0], t[2] - b[2]);
    const dist = Math.max(700, Math.min(2600, span * 1.2));

    // View lift obliquely from the side so its towers and sagging cable silhouette shine
    const perpX = -lift.bottomStation.dir[1];
    const perpZ = lift.bottomStation.dir[0];
    const endPos = new THREE.Vector3(
      cx + perpX * dist * 0.78 - lift.bottomStation.dir[0] * dist * 0.35,
      cy + dist * 0.45,
      cz + perpZ * dist * 0.78 - lift.bottomStation.dir[1] * dist * 0.35
    );
    this.flyToPose({ position: [endPos.x, endPos.y, endPos.z], target: [cx, cy, cz] });
  }

  private syncVisualState(): void {
    if (!this.resort) return;
    const highlightedRunIds = new Set<string>();
    const highlightedLiftIds = new Set<string>();

    if (this.selectedRunId) {
      const run = this.resort.runs.find((r) => r.id === this.selectedRunId);
      if (run) {
        for (const lid of run.servedByLiftIds) highlightedLiftIds.add(lid);
      }
    } else if (this.selectedLiftId) {
      const lift = this.resort.lifts.find((l) => l.id === this.selectedLiftId);
      if (lift) {
        for (const rid of lift.servesRunIds) highlightedRunIds.add(rid);
      }
    }

    this.trailLayer.applyVisualState({
      filter: this.currentFilter,
      selectedRunId: this.selectedRunId,
      highlightedRunIds,
      nightMode: this.nightMode,
    });
    this.liftLayer.applyVisualState({
      selectedLiftId: this.selectedLiftId,
      highlightedLiftIds,
      hasAnySelection: Boolean(this.selectedRunId || this.selectedLiftId),
    });
  }

  private handlePointerDown = (e: PointerEvent) => {
    this.tween = null; // User drag immediately interrupts fly-to
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    this.pointerDownPos = { x: e.clientX, y: e.clientY, time: performance.now() };
  };

  private handlePointerUp = (e: PointerEvent) => {
    if (!this.pointerDownPos || !this.resort) return;
    const dx = e.clientX - this.pointerDownPos.x;
    const dy = e.clientY - this.pointerDownPos.y;
    const dt = performance.now() - this.pointerDownPos.time;
    this.pointerDownPos = null;

    // Distinguish crisp tap from orbit drag
    if (Math.hypot(dx, dy) > 10 || dt > 380) return;

    const rect = this.renderer.domElement.getBoundingClientRect();
    const hit = pickFeatureAtScreenPoint(
      e.clientX,
      e.clientY,
      rect,
      this.camera,
      this.resort,
      this.currentFilter,
      24
    );

    if (!hit) {
      if (this.selectedRunId || this.selectedLiftId) {
        this.callbacks.onClearSelection();
      }
      return;
    }

    if (hit.kind === 'run') {
      this.callbacks.onSelectRun(hit.id);
    } else {
      this.callbacks.onSelectLift(hit.id);
    }
  };

  private handleContextLost = (e: Event) => {
    e.preventDefault();
    this.paused = true;
  };

  private handleVisibilityChange = () => {
    this.paused = document.hidden;
    if (!this.paused) {
      this.lastTime = performance.now();
    }
  };

  private handleResize(): void {
    if (this.disposed) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.emitLabels();
  }

  private emitLabels(): void {
    if (!this.showLabels || !this.resort) {
      return;
    }
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (width <= 0 || height <= 0) return;

    const candidates: ProjectedLabel[] = [];
    const camDist = this.camera.position.distanceTo(this.controls.target);

    const project = (x: number, y: number, z: number): { sx: number; sy: number } | null => {
      this.tmpVec.set(x, y, z).project(this.camera);
      if (this.tmpVec.z < -1 || this.tmpVec.z > 1) return null;
      const sx = (this.tmpVec.x * 0.5 + 0.5) * width;
      const sy = (-this.tmpVec.y * 0.5 + 0.5) * height;
      if (sx < 36 || sx > width - 36 || sy < 96 || sy > height - 90) return null;
      return { sx, sy };
    };

    // 1. Aerial Lift labels (top station / midpoint)
    for (const lift of this.resort.lifts) {
      if (lift.type === 'magic_carpet' && lift.id !== this.selectedLiftId) continue;
      const midIdx = Math.floor(lift.cableUp.length / 2);
      const anchor = lift.cableUp[midIdx] ?? lift.topStation.pos;
      const pt = project(anchor[0], anchor[1] + 34, anchor[2]);
      if (!pt) continue;
      const selected = lift.id === this.selectedLiftId;
      const shortName = lift.nameZh.replace(/（.*）/, '');
      candidates.push({
        id: lift.id,
        kind: 'lift',
        text: shortName,
        badgeColor: getLiftMeta(lift.type).badgeBg,
        x: pt.sx,
        y: pt.sy,
        priority: selected ? 1000 : 220 + lift.metrics.length3dM / 100,
        selected,
      });
    }

    // 2. Trail labels (LOD: major runs at overview, more runs as user zooms in)
    const minLenForLod = camDist > 4200 ? 1100 : camDist > 2600 ? 650 : 200;
    for (const run of this.resort.runs) {
      if (!matchesDifficultyFilter(run, this.currentFilter)) continue;
      const selected = run.id === this.selectedRunId;
      if (!selected && run.metrics.length3dM < minLenForLod) continue;
      const seg = run.segments[0];
      if (!seg || seg.points.length === 0) continue;
      const midPt = seg.points[Math.floor(seg.points.length * 0.45)];
      const pt = project(midPt[0], midPt[1] + 24, midPt[2]);
      if (!pt) continue;

      const meta = DIFFICULTY_META[run.difficulty] ?? DIFFICULTY_META.intermediate;
      candidates.push({
        id: run.id,
        kind: 'run',
        text: run.nameZh,
        subtext: `${run.metrics.avgSlopeDeg}°`,
        badgeColor: meta.hex,
        x: pt.sx,
        y: pt.sy,
        priority: selected ? 1100 : 100 + run.metrics.length3dM / 30,
        selected,
      });
    }

    // Greedy screen-space AABB collision culling to keep mobile screen crisp
    candidates.sort((a, b) => b.priority - a.priority);
    const placed: { x: number; y: number; w: number; h: number }[] = [];
    const finalLabels: ProjectedLabel[] = [];
    const maxLabels = width < 520 ? 14 : 22;

    for (const c of candidates) {
      if (finalLabels.length >= maxLabels && !c.selected) break;
      const w = Math.min(130, 38 + c.text.length * 10);
      const h = 24;
      const overlaps = placed.some(
        (p) => Math.abs(p.x - c.x) < (p.w + w) * 0.5 + 8 && Math.abs(p.y - c.y) < (p.h + h) * 0.5 + 6
      );
      if (overlaps && !c.selected) continue;
      placed.push({ x: c.x, y: c.y, w, h });
      finalLabels.push(c);
    }

    this.callbacks.onLabelsUpdated(finalLabels);
  }

  private startLoop(): void {
    const tick = (now: number) => {
      if (this.disposed) return;
      this.rafId = requestAnimationFrame(tick);
      if (this.paused) return;

      const dt = Math.min(0.05, (now - this.lastTime) / 1000);
      this.lastTime = now;

      if (this.tween) {
        this.tween.elapsed += dt;
        const rawT = Math.min(1, this.tween.elapsed / this.tween.duration);
        const eased = 1 - Math.pow(1 - rawT, 3);
        this.camera.position.lerpVectors(this.tween.startPos, this.tween.endPos, eased);
        this.controls.target.lerpVectors(this.tween.startTarget, this.tween.endTarget, eased);
        if (rawT >= 1) this.tween = null;
      }

      this.controls.update();
      this.trailLayer.update(dt);
      this.liftLayer.update(dt);

      if (this.gpsGroup.visible) {
        const s = 1 + 0.35 * Math.sin(now * 0.005);
        this.gpsPulseRing.scale.set(s, s, s);
      }

      this.renderer.render(this.scene, this.camera);

      // Update projected screen labels at ~15Hz for silky performance & zero React jank
      this.labelTick += dt;
      if (this.labelTick >= 0.066) {
        this.labelTick = 0;
        this.emitLabels();
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }

  public dispose(): void {
    this.disposed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    this.renderer.domElement.removeEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.removeEventListener('pointerup', this.handlePointerUp);
    this.renderer.domElement.removeEventListener('webglcontextlost', this.handleContextLost);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);

    this.terrainLayer.dispose();
    this.trailLayer.dispose();
    this.liftLayer.dispose();
    this.gpsGroup.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const m = obj as THREE.Mesh;
        m.geometry?.dispose();
        (m.material as THREE.Material)?.dispose();
      }
    });
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
