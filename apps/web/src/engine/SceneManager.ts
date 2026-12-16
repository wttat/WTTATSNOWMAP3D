import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type {
  CameraPose,
  CameraPreset,
  DifficultyFilter,
  ResortData,
  TerrainLayerMode,
  TrailColorMode,
} from '../types/resort';
import { LabelOverlayManager } from './LabelOverlayManager';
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
}

const WORLD_NORTH = new THREE.Vector3(0, 0, -1);
const _viewNorth = new THREE.Vector3();
const _invCamRot = new THREE.Matrix4();

/**
 * Compute clockwise CSS rotation angle (degrees) for a 2D compass dial whose
 * 'N' arrow points up at 0°, given a Three.js camera in our UTM scene (+X East, -Z North).
 * Works cleanly even at straight-down top-down pitch without gimbal lock.
 */
export function computeCompassRotationDeg(camera: THREE.Camera): number {
  camera.updateMatrixWorld();
  _invCamRot.extractRotation(camera.matrixWorldInverse);
  _viewNorth.copy(WORLD_NORTH).applyMatrix4(_invCamRot);
  return (Math.atan2(_viewNorth.x, _viewNorth.y) * 180) / Math.PI;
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
  private labelOverlay: LabelOverlayManager;
  private compassDialEl: HTMLElement | null = null;
  private lastCompassDeg = Number.NaN;
  private gpsGroup = new THREE.Group();
  private gpsPulseRing: THREE.Mesh;
  private gpsHeadingCone: THREE.Mesh;
  private readonly terrainRaycaster = new THREE.Raycaster();
  private readonly rayOrigin = new THREE.Vector3();
  private readonly downDir = new THREE.Vector3(0, -1, 0);

  private resort: ResortData | null = null;
  private loadToken = 0;
  private currentFilter: DifficultyFilter = 'all';
  private selectedRunId: string | null = null;
  private selectedLiftId: string | null = null;
  private terrainMode: TerrainLayerMode = 'satellite';
  private nightMode = false;

  private tween: CameraTween | null = null;
  private rafId: number | null = null;
  private lastTime = 0;
  private isDragging = false;
  private paused = false;
  private disposed = false;

  private pointerDownPos: { x: number; y: number; time: number } | null = null;
  private resizeObserver: ResizeObserver;

  private readonly tmpVec = new THREE.Vector3();

  constructor(container: HTMLElement, labelHost: HTMLElement, callbacks: SceneCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
    this.labelOverlay = new LabelOverlayManager(
      labelHost,
      (runId) => this.callbacks.onSelectRun(runId),
      (liftId) => this.callbacks.onSelectLift(liftId)
    );

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    const isMobileViewport = width <= 768 || window.matchMedia('(pointer: coarse)').matches;

    this.renderer = new THREE.WebGLRenderer({
      antialias: !isMobileViewport || (window.devicePixelRatio || 1) < 2,
      powerPreference: 'high-performance',
      alpha: false,
    });
    // Adaptive DPR ceiling: 1.5x on mobile touchscreens (~44% less fillrate), 2x on desktop
    const maxDpr = isMobileViewport ? 1.5 : 2;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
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
    this.controls.dampingFactor = 0.08;
    this.controls.rotateSpeed = 0.68;
    this.controls.zoomSpeed = 0.9;
    this.controls.panSpeed = 0.85;
    this.controls.screenSpacePanning = false;
    this.controls.minPolarAngle = 0.14;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.1;
    this.controls.minDistance = 380;
    this.controls.maxDistance = 8800;
    this.controls.addEventListener('start', this.handleControlStart);
    this.controls.addEventListener('end', this.handleControlEnd);

    // Alpine sunlight rig
    this.hemiLight = new THREE.HemisphereLight(0xe0f2fe, 0x94a3b8, 1.15);
    this.sunLight = new THREE.DirectionalLight(0xfffbeb, 1.35);
    this.sunLight.position.set(2200, 3600, 1900);
    this.fillLight = new THREE.DirectionalLight(0x93c5fd, 0.45);
    this.fillLight.position.set(-2400, 1800, -1800);

    this.scene.add(this.hemiLight, this.sunLight, this.fillLight);
    this.scene.add(this.terrainLayer.group, this.trailLayer.group, this.liftLayer.group);

    // Live GPS glowing blue beacon + compass heading wedge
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

    // Translucent directional wedge pointing toward -Z (North = 0 deg)
    const coneGeo = new THREE.CircleGeometry(68, 20, Math.PI / 2 - 0.42, 0.84);
    coneGeo.rotateX(-Math.PI / 2);
    const coneMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
    });
    this.gpsHeadingCone = new THREE.Mesh(coneGeo, coneMat);
    this.gpsHeadingCone.position.y = 4;
    this.gpsHeadingCone.visible = false;

    this.gpsGroup.add(dotMesh, this.gpsPulseRing, this.gpsHeadingCone);
    this.gpsGroup.visible = false;
    this.scene.add(this.gpsGroup);

    // Event listeners
    this.renderer.domElement.addEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.addEventListener('pointerup', this.handlePointerUp);
    this.renderer.domElement.addEventListener('webglcontextlost', this.handleContextLost);
    this.renderer.domElement.addEventListener('webglcontextrestored', this.handleContextRestored);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    this.lastTime = performance.now();
    this.startLoop();
  }

  public async loadResort(
    resort: ResortData,
    urls: { glb: string; albedo: string; slope: string; satellite: string | null },
    options: {
      trailColorMode: TrailColorMode;
      terrainLayerMode: TerrainLayerMode;
      nightMode: boolean;
      animateLifts: boolean;
    },
    expectedSizes?: Record<string, number>,
    onFileProgress?: (fileKey: string, loaded: number, total: number) => void,
    onBuildStage?: (stage: string) => void
  ): Promise<boolean> {
    const token = ++this.loadToken;

    const applied = await this.terrainLayer.load(
      urls.glb,
      urls.albedo,
      urls.slope,
      urls.satellite,
      this.renderer.capabilities.getMaxAnisotropy(),
      expectedSizes,
      onFileProgress
    );
    if (this.disposed || !applied || token !== this.loadToken) return false;

    onBuildStage?.('构建 3D 雪道与缆车模型…');

    this.resort = resort;
    this.selectedRunId = null;
    this.selectedLiftId = null;
    this.currentFilter = 'all';
    this.gpsGroup.visible = false;

    this.trailLayer.setRuns(
      resort.runs,
      options.trailColorMode,
      (x, z, fallbackY) => this.terrainLayer.sampleHeightAt(x, z, fallbackY)
    );
    this.liftLayer.setLifts(resort.lifts);
    this.liftLayer.setAnimate(options.animateLifts);
    this.labelOverlay.setResort(resort);
    this.labelOverlay.setFilter('all');
    this.labelOverlay.setSelection(null, null);

    this.setEnvironment(options.terrainLayerMode, options.nightMode);
    this.syncVisualState();

    // Jump cleanly to overview pose for the newly loaded resort
    const pose = resort.cameras.overview;
    this.tween = null;
    this.camera.position.set(...pose.position);
    this.controls.target.set(...pose.target);
    this.controls.maxDistance = resort.bounds.radiusM * 3.1;
    this.controls.update();

    this.labelOverlay.update(
      this.camera,
      this.controls.target,
      this.container.clientWidth,
      this.container.clientHeight,
      this.resort,
      1,
      false
    );
    return true;
  }

  public setEnvironment(terrainMode: TerrainLayerMode, nightMode: boolean): void {
    this.terrainMode = terrainMode;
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
    this.labelOverlay.setShowLabels(show);
  }

  public setDifficultyFilter(filter: DifficultyFilter): void {
    this.currentFilter = filter;
    this.labelOverlay.setFilter(filter);
    this.syncVisualState();
  }

  public setSelection(runId: string | null, liftId: string | null, flyTo = true): void {
    this.selectedRunId = runId;
    this.selectedLiftId = liftId;
    this.labelOverlay.setSelection(runId, liftId);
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
  }

  public setProfileCursor(pos: [number, number, number] | null): void {
    this.trailLayer.setProfileCursor(pos);
  }

  public setGpsLocalPosition(
    pos: [number, number, number] | null,
    headingDeg?: number | null,
    shouldFly = false
  ): void {
    if (!pos) {
      this.gpsGroup.visible = false;
      return;
    }

    // Raycast vertically onto terrain.glb so beacon sits accurately on the mountain surface
    let snappedY = pos[1];
    const terrainMesh = this.terrainLayer.getMesh();
    if (terrainMesh) {
      this.rayOrigin.set(pos[0], 6000, pos[2]);
      this.terrainRaycaster.set(this.rayOrigin, this.downDir);
      const hits = this.terrainRaycaster.intersectObject(terrainMesh, false);
      if (hits.length > 0) {
        snappedY = hits[0].point.y + 8;
      }
    }

    this.gpsGroup.visible = true;
    this.gpsGroup.position.set(pos[0], snappedY, pos[2]);

    if (typeof headingDeg === 'number' && Number.isFinite(headingDeg)) {
      this.gpsHeadingCone.visible = true;
      // Compass 0° = North (-Z), clockwise positive => rotation.y = -headingRad
      this.gpsHeadingCone.rotation.y = (-headingDeg * Math.PI) / 180;
    } else {
      this.gpsHeadingCone.visible = false;
    }

    if (shouldFly) {
      this.flyToPose({
        position: [pos[0] + 420, snappedY + 420, pos[2] + 520],
        target: [pos[0], snappedY, pos[2]],
      });
    }
  }

  public setCompassDialElement(el: HTMLElement | null): void {
    this.compassDialEl = el;
    this.lastCompassDeg = Number.NaN;
    this.syncCompass();
  }

  /**
   * Smoothly rotate camera around current target so True North (-Z) points straight up,
   * preserving current zoom distance and pitch angle (Apple Maps compass tap behavior).
   */
  public alignNorth(): void {
    const offset = this.camera.position.clone().sub(this.controls.target);
    const horizDist = Math.hypot(offset.x, offset.z);
    if (horizDist < 1) return;
    // Looking North (-Z) means camera sits directly South (+Z) of target
    const endPos: [number, number, number] = [
      this.controls.target.x,
      this.camera.position.y,
      this.controls.target.z + horizDist,
    ];
    this.flyToPose({
      position: endPos,
      target: [this.controls.target.x, this.controls.target.y, this.controls.target.z],
    }, 0.55);
  }

  private syncCompass(): void {
    if (!this.compassDialEl) return;
    const deg = computeCompassRotationDeg(this.camera);
    if (Number.isNaN(this.lastCompassDeg) || Math.abs(deg - this.lastCompassDeg) > 0.15) {
      this.lastCompassDeg = deg;
      this.compassDialEl.style.transform = `rotate(${deg.toFixed(1)}deg)`;
    }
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

  private handleContextRestored = () => {
    if (this.disposed) return;
    this.paused = false;
    this.lastTime = performance.now();
    this.setEnvironment(this.terrainMode, this.nightMode);
  };

  private handleVisibilityChange = () => {
    this.paused = document.hidden;
    if (!this.paused) {
      this.lastTime = performance.now();
    }
  };

  private handleControlStart = () => {
    this.isDragging = true;
  };

  private handleControlEnd = () => {
    this.isDragging = false;
  };

  private handleResize(): void {
    if (this.disposed) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.labelOverlay.update(this.camera, this.controls.target, w, h, this.resort, 1, false);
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
      this.syncCompass();

      // Lock labels to 3D geometry at full 60fps via direct DOM transform (zero React re-renders)
      this.labelOverlay.update(
        this.camera,
        this.controls.target,
        this.container.clientWidth,
        this.container.clientHeight,
        this.resort,
        dt,
        this.isDragging
      );
    };
    this.rafId = requestAnimationFrame(tick);
  }

  public dispose(): void {
    this.disposed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    this.controls.removeEventListener('start', this.handleControlStart);
    this.controls.removeEventListener('end', this.handleControlEnd);
    this.renderer.domElement.removeEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.removeEventListener('pointerup', this.handlePointerUp);
    this.renderer.domElement.removeEventListener('webglcontextlost', this.handleContextLost);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.handleContextRestored);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);

    this.labelOverlay.dispose();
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
