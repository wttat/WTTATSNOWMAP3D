import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type {
  CameraPose,
  CameraPreset,
  DifficultyFilter,
  ProfilePoint,
  ResortData,
  TerrainLayerMode,
  TrailColorMode,
} from '../types/resort';
import { setActiveTerrainSampler } from './activeTerrainSampler';
import { computeDownhillPovPoseAtDistance, sampleProfileAtDistance } from './cameraMath';
import { GladeLayer } from './GladeLayer';
import { LabelOverlayManager } from './LabelOverlayManager';
import { LiftLayer } from './LiftLayer';
import { pickFeatureAtScreenPoint } from './PickingService';
import { trueNorthGridBearingDeg } from './projection';
import {
  computeDaySunSchedule,
  computeSolarPosition,
  rotateToGridNorth,
  sceneSunLightDir,
  type DaySunSchedule,
} from './solar';
import { SpotLayer } from './SpotLayer';
import { SunLayer } from './SunLayer';
import { TerrainDrape, type SightBlocker } from './terrainDrape';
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
  onSelectGlade?: (gladeId: string | null) => void;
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

const GPS_DOT_COLOR = 0x0ea5e9;
// Last known position while the GPS signal is lost
const GPS_STALE_DOT_COLOR = 0x94a3b8;

/** The day timelapse runs from before sunrise to after sunset in this many seconds. */
const SUN_TIMELAPSE_SEC = 8.5;
/** How often the timelapse reports its hour to the UI clock and slider. */
const SUN_HOUR_REPORT_MS = 100;
// Sun simulation palette, allocated once because the timelapse restyles the sky every frame
const SKY = {
  night: new THREE.Color(0x0b132b),
  nightSun: new THREE.Color(0x93c5fd),
  nightHemiSky: new THREE.Color(0x4f78c4),
  nightHemiGround: new THREE.Color(0x162238),
  dawn: new THREE.Color(0x2e356e),
  golden: new THREE.Color(0xf7d8b5),
  goldenOvercast: new THREE.Color(0xc8d6e8),
  goldenSunLow: new THREE.Color(0xff8e42),
  goldenSunHigh: new THREE.Color(0xffe7b3),
  goldenHemiLow: new THREE.Color(0x6b93d6),
  goldenHemiHigh: new THREE.Color(0xaed0f7),
  goldenGroundLow: new THREE.Color(0x4f6482),
  goldenGroundHigh: new THREE.Color(0x7c93b0),
  day: new THREE.Color(0xdbeafe),
  dayHigh: new THREE.Color(0xbfdbfe),
  dayOvercast: new THREE.Color(0xcbd5e1),
  daySunLow: new THREE.Color(0xfff4d6),
  daySunHigh: new THREE.Color(0xfffdf7),
  dayHemiSky: new THREE.Color(0xd8ecff),
  dayHemiGround: new THREE.Color(0x7a92b0),
};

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
  private gladeLayer = new GladeLayer();
  private trailLayer = new TrailLayer();
  private liftLayer = new LiftLayer();
  private spotLayer = new SpotLayer();
  private sunLayer = new SunLayer();
  private labelOverlay: LabelOverlayManager;
  private compassDialEl: HTMLElement | null = null;
  private lastCompassDeg = Number.NaN;
  private gpsGroup = new THREE.Group();
  private gpsPulseRing: THREE.Mesh;
  private gpsHeadingCone: THREE.Mesh;
  private gpsDotMaterial: THREE.MeshBasicMaterial;
  private readonly terrainRaycaster = new THREE.Raycaster();
  private readonly rayOrigin = new THREE.Vector3();
  private readonly downDir = new THREE.Vector3(0, -1, 0);

  private resort: ResortData | null = null;
  /** Terrain sight test of the loaded resort, shared by tap picking and label culling. */
  private sightBlocker: SightBlocker | null = null;
  private loadToken = 0;
  private currentFilter: DifficultyFilter = 'all';
  private selectedRunId: string | null = null;
  private selectedLiftId: string | null = null;
  private selectedGladeId: string | null = null;
  private terrainMode: TerrainLayerMode = 'winter';
  private nightMode = false;
  private sunSchedule: DaySunSchedule | null = null;
  private sunScheduleDate = '';
  /** trueNorthGridBearingDeg at the loaded resort's centre: turns true-north sun azimuths into scene ones. */
  private sunGridBearingDeg = 0;
  private sunSimState: {
    enabled: boolean;
    showArc: boolean;
    dateIso: string;
    hour: number;
    cloudCoverPct: number | null;
  } = {
    enabled: false,
    showArc: false,
    dateIso: '2026-12-16',
    hour: 11.5,
    cloudCoverPct: null,
  };
  // Running day timelapse; the scene owns the hour while it plays
  private sunTimelapse: { onHour: (hour: number) => void; lastReportAt: number } | null = null;
  // Day or night look the sun simulation last gave the terrain and trails; null forces a restyle
  private appliedSolarNight: boolean | null = null;
  private readonly sunSkyColor = new THREE.Color();
  private readonly sunFog = new THREE.FogExp2(0xdbeafe, 0.000048);
  private readonly sunColor = new THREE.Color();
  private readonly sunHemiSky = new THREE.Color();
  private readonly sunHemiGround = new THREE.Color();

  private tween: CameraTween | null = null;
  private profileFollow: { pos: THREE.Vector3; target: THREE.Vector3 } | null = null;
  private runFlythrough: {
    profile: ProfilePoint[];
    distM: number;
    maxDistM: number;
    speedMps: number;
    lastSegmentIndex: number;
    onTick: (distM: number) => void;
    onStop: () => void;
  } | null = null;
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
      (liftId) => this.callbacks.onSelectLift(liftId),
      (gladeId) => this.callbacks.onSelectGlade?.(gladeId)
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
    // On-demand shadow map: updates ONLY when solar time slider changes (0ms overhead during orbit!)
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.shadowMap.autoUpdate = false;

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
    this.controls.maxPolarAngle = Math.PI / 2 - 0.08;
    this.controls.minDistance = 260;
    this.controls.maxDistance = 8800;
    this.controls.addEventListener('start', this.handleControlStart);
    this.controls.addEventListener('end', this.handleControlEnd);

    // Alpine sunlight rig
    this.hemiLight = new THREE.HemisphereLight(0xe0f2fe, 0x94a3b8, 1.15);
    this.sunLight = new THREE.DirectionalLight(0xfffbeb, 1.35);
    this.sunLight.position.set(2200, 3600, 1900);
    const shadowRes = isMobileViewport ? 1024 : 2048;
    this.sunLight.shadow.mapSize.set(shadowRes, shadowRes);
    this.sunLight.shadow.bias = -0.0012;
    this.sunLight.shadow.normalBias = 9;
    this.sunLight.shadow.camera.near = 150;
    this.sunLight.shadow.camera.far = 18000;
    this.fillLight = new THREE.DirectionalLight(0x93c5fd, 0.45);
    this.fillLight.position.set(-2400, 1800, -1800);

    this.scene.add(this.hemiLight, this.sunLight, this.sunLight.target, this.fillLight);
    this.scene.add(
      this.terrainLayer.group,
      this.gladeLayer.group,
      this.trailLayer.group,
      this.liftLayer.group,
      this.spotLayer.group,
      this.sunLayer.group
    );

    // Live GPS glowing blue beacon + compass heading wedge
    const dotGeo = new THREE.SphereGeometry(12, 16, 16);
    this.gpsDotMaterial = new THREE.MeshBasicMaterial({ color: GPS_DOT_COLOR });
    const dotMesh = new THREE.Mesh(dotGeo, this.gpsDotMaterial);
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

  /**
   * Id of the resort the scene shows. It changes only once a new resort's terrain has been applied,
   * so after a failed download it still names the resort that was on screen before.
   */
  public get loadedResortId(): string | null {
    return this.resort?.id ?? null;
  }

  public async loadResort(
    resort: ResortData,
    urls: { glb: string; albedo: string; slope: string; satellite: string },
    options: {
      trailColorMode: TrailColorMode;
      terrainLayerMode: TerrainLayerMode;
      nightMode: boolean;
      animateLifts: boolean;
    },
    expectedSizes?: Record<string, number>,
    onFileProgress?: (fileKey: string, loaded: number, total: number) => void,
    onBuildStage?: (stage: string) => void,
    signal?: AbortSignal
  ): Promise<boolean> {
    const token = ++this.loadToken;

    const applied = await this.terrainLayer.load(
      urls.glb,
      urls.albedo,
      urls.slope,
      urls.satellite,
      this.renderer.capabilities.getMaxAnisotropy(),
      expectedSizes,
      onFileProgress,
      signal
    );
    if (this.disposed || !applied || token !== this.loadToken) return false;
    const trailHeightGrid = this.terrainLayer.trailHeightGrid;

    onBuildStage?.('构建 3D 雪道与缆车模型…');

    this.resort = resort;
    this.sunGridBearingDeg = trueNorthGridBearingDeg(
      resort.projection.centerLat,
      resort.projection.centerLng,
      resort.projection.utmZone
    );
    const sightTerrain = new TerrainDrape(trailHeightGrid);
    this.sightBlocker = (eye, point) => sightTerrain.hidesPoint(eye, point);
    this.stopRunFlythrough();
    this.profileFollow = null;
    this.sunSchedule = null;
    this.sunScheduleDate = '';
    this.appliedSolarNight = null;
    this.selectedRunId = null;
    this.selectedLiftId = null;
    this.selectedGladeId = null;
    this.currentFilter = 'all';
    this.gpsGroup.visible = false;

    const sampler = (x: number, z: number, fallbackY: number) =>
      this.terrainLayer.sampleHeightAt(x, z, fallbackY);
    setActiveTerrainSampler(sampler, trailHeightGrid);

    this.gladeLayer.setGlades(resort.gladeZones, sampler);
    this.trailLayer.setRuns(resort.runs, options.trailColorMode, trailHeightGrid);
    this.liftLayer.setLifts(resort.lifts);
    this.liftLayer.setAnimate(options.animateLifts);
    this.spotLayer.setSpots(resort.spots, sampler);
    this.labelOverlay.setResort(resort, this.sightBlocker);
    this.labelOverlay.setFilter('all');
    this.labelOverlay.setSelection(null, null);

    // Fit directional shadow frustum tightly around the loaded mountain
    const ext = Math.max(2200, resort.bounds.radiusM * 1.25);
    this.sunLight.shadow.camera.left = -ext;
    this.sunLight.shadow.camera.right = ext;
    this.sunLight.shadow.camera.top = ext;
    this.sunLight.shadow.camera.bottom = -ext;
    this.sunLight.shadow.camera.updateProjectionMatrix();

    this.setEnvironment(options.terrainLayerMode, options.nightMode);
    if (this.sunSimState.enabled) {
      this.applySolarLighting();
    }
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
    if (this.sunSimState.enabled && !nightMode) {
      this.applySolarLighting();
      return;
    }
    this.appliedSolarNight = null;
    this.terrainLayer.setShadowsEnabled(false);
    this.sunLight.castShadow = false;
    this.sunLight.shadow.intensity = 1;
    this.sunLayer.update({
      visible: false,
      showArc: false,
      solar: { altitudeDeg: 35, azimuthDeg: 180, sunDir: [0, 1, 0], isDaylight: true, phase: 'day' },
      cloudCoverPct: null,
    });
    this.terrainLayer.setMode(terrainMode, nightMode);

    if (nightMode) {
      const sky = new THREE.Color(0x0b132b);
      this.scene.background = sky;
      this.scene.fog = new THREE.FogExp2(0x0b132b, 0.000075);
      this.hemiLight.color.setHex(0x93c5fd);
      this.hemiLight.groundColor.setHex(0x1e293b);
      this.hemiLight.intensity = 0.45;
      this.sunLight.color.setHex(0xfffbeb);
      this.sunLight.position.set(2200, 3600, 1900);
      this.sunLight.intensity = 0.55;
      this.fillLight.intensity = 0.35;
    } else {
      const sky = new THREE.Color(0xdbeafe);
      this.scene.background = sky;
      this.scene.fog = new THREE.FogExp2(0xdbeafe, 0.000048);
      this.hemiLight.color.setHex(0xe0f2fe);
      this.hemiLight.groundColor.setHex(0x94a3b8);
      this.hemiLight.intensity = 1.15;
      this.sunLight.color.setHex(0xfffbeb);
      this.sunLight.position.set(2200, 3600, 1900);
      this.sunLight.intensity = 1.35;
      this.fillLight.intensity = 0.45;
    }
    this.syncVisualState();
  }

  public setSolarSimulation(params: {
    enabled: boolean;
    showArc: boolean;
    dateIso: string;
    hour: number;
    cloudCoverPct: number | null;
  }): void {
    const wasEnabled = this.sunSimState.enabled;
    // While the timelapse plays the scene owns the hour; the store hour only follows it for the clock
    const hour = this.sunTimelapse && wasEnabled && params.enabled ? this.sunSimState.hour : params.hour;
    this.sunSimState = { ...params, hour };
    if (!params.enabled) {
      this.setEnvironment(this.terrainMode, this.nightMode);
      return;
    }
    this.applySolarLighting(!wasEnabled);
  }

  /**
   * Plays the day from shortly before sunrise to after sunset inside the render loop, so no React
   * state changes per frame. onHour receives the hour every SUN_HOUR_REPORT_MS for the clock.
   */
  public startSunTimelapse(onHour: (hour: number) => void): void {
    this.sunTimelapse = { onHour, lastReportAt: 0 };
  }

  /** Stops the timelapse and returns the hour it reached, or null if it was not playing. */
  public stopSunTimelapse(): number | null {
    if (!this.sunTimelapse) return null;
    this.sunTimelapse = null;
    return this.sunSimState.hour;
  }

  private advanceSunTimelapse(dt: number, now: number): void {
    const timelapse = this.sunTimelapse;
    if (!timelapse || !this.resort || !this.sunSimState.enabled || this.nightMode) return;
    const schedule = this.ensureSunSchedule();
    const minHour = Math.max(5.5, schedule.sunriseHour - 0.6);
    const maxHour = Math.min(20.5, schedule.sunsetHour + 0.8);
    let hour = this.sunSimState.hour + (dt * (maxHour - minHour)) / SUN_TIMELAPSE_SEC;
    if (hour > maxHour) hour = minHour;
    this.sunSimState.hour = hour;
    this.applySunPosition();
    if (now - timelapse.lastReportAt >= SUN_HOUR_REPORT_MS) {
      timelapse.lastReportAt = now;
      timelapse.onHour(Math.round(hour * 100) / 100);
    }
  }

  private ensureSunSchedule(): DaySunSchedule {
    const resort = this.resort!;
    const { dateIso } = this.sunSimState;
    if (!this.sunSchedule || this.sunScheduleDate !== dateIso) {
      const { centerLat, centerLng } = resort.projection;
      this.sunSchedule = computeDaySunSchedule(centerLat, centerLng, dateIso, resort.timeZone);
      this.sunScheduleDate = dateIso;
      const bearing = this.sunGridBearingDeg;
      this.sunLayer.setSchedule(
        { ...this.sunSchedule, arcDirs: this.sunSchedule.arcDirs.map((dir) => rotateToGridNorth(dir, bearing)) },
        resort.bounds.radiusM
      );
    }
    return this.sunSchedule;
  }

  /** restyleLayers re-applies the day or night look to terrain and trails even if it did not change. */
  private applySolarLighting(restyleLayers = true): void {
    if (!this.resort) return;
    if (restyleLayers) this.appliedSolarNight = null;
    this.applySunPosition();
  }

  /**
   * Moves the sun and recolours sky and lights for the current hour. Runs every frame during the
   * timelapse, so it only touches uniforms; terrain and trail materials change only when day turns
   * to night or back.
   */
  private applySunPosition(): void {
    if (!this.resort) return;
    const { dateIso, hour, showArc, cloudCoverPct } = this.sunSimState;
    const { centerLat, centerLng } = this.resort.projection;
    this.ensureSunSchedule();

    const solar = computeSolarPosition(centerLat, centerLng, dateIso, hour, this.resort.timeZone);
    const cloudFrac = cloudCoverPct !== null ? Math.max(0, Math.min(1, cloudCoverPct / 100)) : 0.2;
    const clearness = 1 - cloudFrac * 0.72; // Heavy overcast softens direct sunlight & shadows

    this.sunLayer.update({
      visible: true,
      showArc,
      solar: { ...solar, sunDir: rotateToGridNorth(solar.sunDir, this.sunGridBearingDeg) },
      cloudCoverPct,
    });

    const isSolarNight = solar.altitudeDeg <= -2;
    if (isSolarNight !== this.appliedSolarNight) {
      this.appliedSolarNight = isSolarNight;
      this.terrainLayer.setMode(this.terrainMode, isSolarNight);
      this.syncVisualState();
    }

    // Sunlight along the real sun direction, steepened by the vertical exaggeration so that the drawn
    // (exaggerated) terrain is lit and shadowed where the real terrain is.
    const dist = Math.max(4200, this.resort.bounds.radiusM * 2.4);
    const [sx, sy, sz] = sceneSunLightDir(
      solar.sunDir,
      this.sunGridBearingDeg,
      this.resort.projection.verticalExaggeration
    );
    this.sunLight.position.set(sx * dist, Math.max(sy * dist, 160), sz * dist);
    this.sunLight.target.position.set(0, 0, 0);
    this.sunLight.target.updateMatrixWorld();

    // Shadows stay switched on while the simulation runs and the low sun turns them off through their
    // intensity, a uniform. Toggling castShadow/receiveShadow changes the shader of every lit
    // material, which stalled the timelapse at each sunrise and sunset.
    const castShadows = solar.altitudeDeg > 1.5;
    this.terrainLayer.setShadowsEnabled(true);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.intensity = castShadows ? 1 : 0;

    // Interpolate atmospheric sky, sunlight color temperature & shadow contrast
    const skyColor = this.sunSkyColor;
    const sunColor = this.sunColor;
    const hemiSky = this.sunHemiSky;
    const hemiGround = this.sunHemiGround;

    if (solar.altitudeDeg <= -2) {
      skyColor.copy(SKY.night);
      sunColor.copy(SKY.nightSun);
      hemiSky.copy(SKY.nightHemiSky);
      hemiGround.copy(SKY.nightHemiGround);
      this.sunLight.intensity = 0.24;
      this.hemiLight.intensity = 0.42;
      this.fillLight.intensity = 0.22;
    } else if (solar.altitudeDeg < 14) {
      // Golden hour / sunrise / sunset: warm golden direct sun + crisp alpine ice-blue sky fill in shadows
      const t = Math.max(0, Math.min(1, (solar.altitudeDeg + 2) / 16));
      skyColor.lerpColors(SKY.dawn, SKY.golden, t);
      skyColor.lerp(SKY.goldenOvercast, cloudFrac * 0.48);
      sunColor.lerpColors(SKY.goldenSunLow, SKY.goldenSunHigh, t);
      hemiSky.lerpColors(SKY.goldenHemiLow, SKY.goldenHemiHigh, t);
      hemiGround.lerpColors(SKY.goldenGroundLow, SKY.goldenGroundHigh, t);
      this.sunLight.intensity = (1.05 + t * 1.15) * clearness;
      this.hemiLight.intensity = 0.68 + t * 0.3 + cloudFrac * 0.28;
      this.fillLight.intensity = 0.24;
    } else {
      // Crisp alpine daytime
      const elevBoost = Math.min(1, (solar.altitudeDeg - 14) / 26);
      skyColor.lerpColors(SKY.day, SKY.dayHigh, elevBoost);
      skyColor.lerp(SKY.dayOvercast, cloudFrac * 0.62);
      sunColor.lerpColors(SKY.daySunLow, SKY.daySunHigh, elevBoost);
      hemiSky.copy(SKY.dayHemiSky);
      hemiGround.copy(SKY.dayHemiGround);
      // Crisp sun-to-sky contrast makes sunlit slopes bright snow-white and shaded valleys cool glacier blue
      this.sunLight.intensity = (1.85 + elevBoost * 0.45) * clearness;
      this.hemiLight.intensity = 0.72 + cloudFrac * 0.48;
      this.fillLight.intensity = 0.22 + cloudFrac * 0.22;
    }

    this.scene.background = skyColor;
    this.sunFog.color.copy(skyColor);
    this.sunFog.density = isSolarNight ? 0.000075 : 0.000048;
    this.scene.fog = this.sunFog;
    this.sunLight.color.copy(sunColor);
    this.hemiLight.color.copy(hemiSky);
    this.hemiLight.groundColor.copy(hemiGround);

    // Recompute shadow map ONCE on slider change (0ms cost during camera orbit)
    if (castShadows) {
      this.renderer.shadowMap.needsUpdate = true;
    }
  }

  /** Trails use their night look in night mode and while the simulated sun is below the horizon. */
  private trailNightMode(): boolean {
    return this.nightMode || (this.sunSimState.enabled && this.appliedSolarNight === true);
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

  public setSelection(
    runId: string | null,
    liftId: string | null,
    flyTo = true,
    gladeId: string | null = null
  ): void {
    this.selectedRunId = runId;
    this.selectedLiftId = liftId;
    this.selectedGladeId = gladeId;
    this.labelOverlay.setSelection(runId, liftId, gladeId);
    this.syncVisualState();

    if (flyTo && this.resort) {
      if (runId) {
        const run = this.resort.runs.find((r) => r.id === runId);
        if (run) this.flyToRun(run);
      } else if (liftId) {
        const lift = this.resort.lifts.find((l) => l.id === liftId);
        if (lift) this.flyToLift(lift);
      } else if (gladeId && this.resort.gladeZones) {
        const glade = this.resort.gladeZones.find((g) => g.id === gladeId);
        if (glade) this.flyToGlade(glade);
      }
    }
  }

  public setProfileCursor(pos: [number, number, number] | null, povPose?: CameraPose | null): void {
    if (!pos) {
      this.stopRunFlythrough();
      this.trailLayer.setProfileCursor(null);
      this.profileFollow = null;
      return;
    }
    const snappedY = this.terrainLayer.sampleHeightAt(pos[0], pos[2], pos[1]);
    this.trailLayer.setProfileCursor([pos[0], snappedY, pos[2]]);
    if (!povPose) {
      this.profileFollow = null;
      return;
    }
    this.tween = null;
    if (!this.profileFollow) {
      this.profileFollow = {
        pos: new THREE.Vector3(...povPose.position),
        target: new THREE.Vector3(...povPose.target),
      };
    } else {
      this.profileFollow.pos.set(...povPose.position);
      this.profileFollow.target.set(...povPose.target);
    }
  }

  /**
   * Smoothly scrub to an exact continuous arc-length distance (meters) along a run's
   * elevation profile without snapping between discrete vertices.
   */
  public scrubProfileDistance(profile: ProfilePoint[], distM: number | null): void {
    this.stopRunFlythrough();
    if (distM === null || profile.length < 2) {
      this.trailLayer.setProfileCursor(null);
      this.profileFollow = null;
      return;
    }
    this.applyContinuousProfilePose(profile, distM);
  }

  /**
   * Runs a continuous 60fps downhill ski flythrough directly inside the WebGL rAF loop
   * (zero discrete vertex jumps and zero full-tree React re-renders).
   */
  public startRunFlythrough(
    profile: ProfilePoint[],
    startDistM: number,
    onTick: (distM: number) => void,
    onStop: () => void
  ): void {
    this.stopRunFlythrough(false);
    if (profile.length < 2) {
      onStop();
      return;
    }
    const maxDistM = Math.max(1, profile[profile.length - 1][0]);
    const clampedStart = startDistM >= maxDistM - 5 ? 0 : Math.max(0, startDistM);
    const speedMps = Math.max(90, Math.min(185, maxDistM / 16));

    this.tween = null;
    this.trailLayer.setFlythroughActive(true);
    this.runFlythrough = {
      profile,
      distM: clampedStart,
      maxDistM,
      speedMps,
      lastSegmentIndex: -1,
      onTick,
      onStop,
    };
    this.applyContinuousProfilePose(profile, clampedStart);
    onTick(clampedStart);
  }

  public stopRunFlythrough(notify = true): void {
    this.trailLayer.setFlythroughActive(false);
    if (!this.runFlythrough) return;
    const cb = this.runFlythrough.onStop;
    this.runFlythrough = null;
    if (notify) cb();
  }

  private applyContinuousProfilePose(profile: ProfilePoint[], distM: number): void {
    const sample = sampleProfileAtDistance(profile, distM);
    if (!sample) return;
    const sampler = (x: number, z: number, fallback: number) =>
      this.terrainLayer.sampleHeightAt(x, z, fallback);
    const snappedY = sampler(sample.x, sample.z, sample.y);
    this.trailLayer.setProfileCursor([sample.x, snappedY, sample.z]);

    const povPose = computeDownhillPovPoseAtDistance(profile, distM, sampler);
    if (!povPose) return;

    // When crossing a disconnected multi-branch splice seam during flythrough,
    // snap cleanly to the new branch's start pose instead of clipping through ridges.
    const crossedBranchSeam =
      this.runFlythrough !== null &&
      this.runFlythrough.lastSegmentIndex !== -1 &&
      this.runFlythrough.lastSegmentIndex !== sample.segmentIndex;
    if (this.runFlythrough) {
      this.runFlythrough.lastSegmentIndex = sample.segmentIndex;
    }

    this.tween = null;
    if (crossedBranchSeam) {
      this.camera.position.set(...povPose.position);
      this.controls.target.set(...povPose.target);
    }
    if (!this.profileFollow) {
      this.profileFollow = {
        pos: new THREE.Vector3(...povPose.position),
        target: new THREE.Vector3(...povPose.target),
      };
    } else {
      this.profileFollow.pos.set(...povPose.position);
      this.profileFollow.target.set(...povPose.target);
    }
  }

  /**
   * Places the GPS beacon on the terrain (one raycast, so call it per position fix, not per compass
   * event). shouldFly moves the camera to it; stale greys it out while the signal is lost.
   */
  public setGpsLocalPosition(
    pos: [number, number, number] | null,
    shouldFly = false,
    stale = false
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
    this.gpsDotMaterial.color.setHex(stale ? GPS_STALE_DOT_COLOR : GPS_DOT_COLOR);
    this.gpsPulseRing.visible = !stale;

    if (shouldFly) {
      this.flyToPose({
        position: [pos[0] + 420, snappedY + 420, pos[2] + 520],
        target: [pos[0], snappedY, pos[2]],
      });
    }
  }

  /** Beacon wedge direction in scene degrees (clockwise from -Z), or null to hide it. No raycast. */
  public setGpsHeading(headingDeg: number | null): void {
    if (headingDeg === null || !Number.isFinite(headingDeg)) {
      this.gpsHeadingCone.visible = false;
      return;
    }
    this.gpsHeadingCone.visible = true;
    // Compass 0° = North (-Z), clockwise positive => rotation.y = -headingRad
    this.gpsHeadingCone.rotation.y = (-headingDeg * Math.PI) / 180;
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
    this.stopRunFlythrough();
    this.profileFollow = null;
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

  private flyToGlade(glade: NonNullable<ResortData['gladeZones']>[number]): void {
    const [cx, cy, cz] = glade.centroid;
    const box = new THREE.Box3();
    for (const p of glade.polygon) {
      box.expandByPoint(this.tmpVec.set(p[0], p[1], p[2]));
    }
    const size = box.getSize(new THREE.Vector3());
    const dist = Math.max(720, Math.min(2000, size.length() * 1.25));

    const dir = this.camera.position.clone().sub(this.controls.target);
    dir.y = 0;
    if (dir.lengthSq() < 1) dir.set(0.3, 0, -0.95);
    dir.normalize();

    this.flyToPose({
      position: [cx + dir.x * dist * 0.8, cy + dist * 0.62, cz + dir.z * dist * 0.8],
      target: [cx, cy, cz],
    });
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
    } else if (this.selectedGladeId && this.resort.gladeZones) {
      const glade = this.resort.gladeZones.find((g) => g.id === this.selectedGladeId);
      if (glade) {
        for (const lid of glade.servedByLiftIds) highlightedLiftIds.add(lid);
        for (const rName of glade.adjacentRuns) {
          const match = this.resort.runs.find((r) => r.nameZh === rName);
          if (match) highlightedRunIds.add(match.id);
        }
      }
    }

    this.gladeLayer.applySelection(
      this.selectedGladeId,
      Boolean(this.selectedRunId || this.selectedLiftId)
    );
    this.trailLayer.applyVisualState({
      filter: this.currentFilter,
      selectedRunId: this.selectedRunId,
      highlightedRunIds,
      nightMode: this.trailNightMode(),
    });
    this.liftLayer.applyVisualState({
      selectedLiftId: this.selectedLiftId,
      highlightedLiftIds,
      hasAnySelection: Boolean(this.selectedRunId || this.selectedLiftId || this.selectedGladeId),
    });
  }

  private handlePointerDown = (e: PointerEvent) => {
    this.tween = null; // User drag immediately interrupts fly-to
    this.stopRunFlythrough();
    this.profileFollow = null;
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
      this.trailLayer.pickingPaths,
      { isSightBlocked: this.sightBlocker ?? undefined }
    );

    if (!hit) {
      if (this.selectedRunId || this.selectedLiftId || this.selectedGladeId) {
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
    this.stopRunFlythrough();
    this.profileFollow = null;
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

      if (this.runFlythrough) {
        this.runFlythrough.distM += this.runFlythrough.speedMps * dt;
        if (this.runFlythrough.distM >= this.runFlythrough.maxDistM) {
          const endDist = this.runFlythrough.maxDistM;
          const profile = this.runFlythrough.profile;
          const onTick = this.runFlythrough.onTick;
          this.applyContinuousProfilePose(profile, endDist);
          onTick(endDist);
          this.stopRunFlythrough(true);
        } else {
          this.applyContinuousProfilePose(this.runFlythrough.profile, this.runFlythrough.distM);
          this.runFlythrough.onTick(this.runFlythrough.distM);
        }
      }

      if (this.tween) {
        this.tween.elapsed += dt;
        const rawT = Math.min(1, this.tween.elapsed / this.tween.duration);
        const eased = 1 - Math.pow(1 - rawT, 3);
        this.camera.position.lerpVectors(this.tween.startPos, this.tween.endPos, eased);
        this.controls.target.lerpVectors(this.tween.startTarget, this.tween.endTarget, eased);
        if (rawT >= 1) this.tween = null;
      } else if (this.profileFollow) {
        // Silky critically-damped cinema gimbal follow during 60fps flythrough & scrubbing
        const posAlpha = 1 - Math.exp(-(this.runFlythrough ? 5.6 : 8.5) * dt);
        const tgtAlpha = 1 - Math.exp(-(this.runFlythrough ? 4.8 : 8.5) * dt);
        this.camera.position.lerp(this.profileFollow.pos, posAlpha);
        this.controls.target.lerp(this.profileFollow.target, tgtAlpha);
        if (
          !this.runFlythrough &&
          this.camera.position.distanceToSquared(this.profileFollow.pos) < 0.25 &&
          this.controls.target.distanceToSquared(this.profileFollow.target) < 0.25
        ) {
          this.camera.position.copy(this.profileFollow.pos);
          this.controls.target.copy(this.profileFollow.target);
          this.profileFollow = null;
        }
      }

      this.advanceSunTimelapse(dt, now);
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
    this.stopRunFlythrough(false);
    this.profileFollow = null;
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
    this.sunLayer.dispose();
    this.spotLayer.dispose();
    this.gladeLayer.dispose();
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
