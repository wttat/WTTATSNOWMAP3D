import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  computeDownhillPovPose,
  computeDownhillPovPoseAtDistance,
  sampleProfileAtDistance,
} from './cameraMath';
import { getLiftMeta, matchesDifficultyFilter, slopeDegToHex, slopeDegToRgb255 } from './colors';
import { LiftLayer } from './LiftLayer';
import { pickFeatureAtScreenPoint } from './PickingService';
import { latLonToLocalScene, latLonToUtm } from './projection';
import { computeCompassRotationDeg } from './SceneManager';
import { SpotLayer } from './SpotLayer';
import { TerrainDrape, type SightBlocker, type TerrainHeightGrid, type TerrainPosition } from './terrainDrape';
import { TrailLayer } from './TrailLayer';
import type { ResortData, SkiLift, SkiRun } from '../types/resort';

const flatTrailGrid: TerrainHeightGrid = {
  size: 2, minX: -300, maxX: 300, minZ: -300, maxZ: 300,
  ys: new Float32Array([100, 100, 100, 100]),
};

describe('UTM 50N projection', () => {
  it('maps Wanlong center WGS-84 coordinates into Zone 50N meters consistently', () => {
    const { easting, northing } = latLonToUtm(40.962873, 115.394638, 50);
    expect(easting).toBeGreaterThan(360_000);
    expect(easting).toBeLessThan(370_000);
    expect(northing).toBeGreaterThan(4_530_000);
    expect(northing).toBeLessThan(4_540_000);

    const [x, y, z] = latLonToLocalScene(40.962873, 115.394638, 1800, {
      utmZone: 50,
      originE: easting,
      originN: northing,
      baseElevM: 1500,
      verticalExaggeration: 1.2,
      centerLat: 40.962873,
      centerLng: 115.394638,
    });
    expect(x).toBeCloseTo(0, 4);
    expect(z).toBeCloseTo(0, 4);
    expect(y).toBeCloseTo(360, 4);
  });

  it('projects Jilin (Zone 52N) and Xinjiang (Zone 45N / 46N) resorts near their UTM central meridians', () => {
    const beidahu = latLonToUtm(43.41256, 126.61787, 52);
    expect(beidahu.easting).toBeGreaterThan(300_000);
    expect(beidahu.easting).toBeLessThan(320_000);

    const jikepulin = latLonToUtm(48.60695, 87.54875, 45);
    expect(jikepulin.easting).toBeGreaterThan(530_000);
    expect(jikepulin.easting).toBeLessThan(550_000);

    const koktokay = latLonToUtm(47.17766, 90.04864, 46);
    expect(koktokay.easting).toBeGreaterThan(270_000);
    expect(koktokay.easting).toBeLessThan(285_000);
  });
});

describe('slope heatmap & filters', () => {
  it('clamps extreme slopes and produces valid hex colors', () => {
    expect(slopeDegToRgb255(-10)).toEqual(slopeDegToRgb255(0));
    expect(slopeDegToRgb255(80)).toEqual(slopeDegToRgb255(45));
    expect(slopeDegToHex(18)).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('filters runs by beginner, intermediate, advanced, expert, and night skiing separately', () => {
    const advRun = { difficulty: 'advanced', isLit: true } as SkiRun;
    const expRun = { difficulty: 'expert', isLit: false } as SkiRun;
    expect(matchesDifficultyFilter(advRun, 'all')).toBe(true);
    expect(matchesDifficultyFilter(advRun, 'advanced')).toBe(true);
    expect(matchesDifficultyFilter(advRun, 'expert')).toBe(false);
    expect(matchesDifficultyFilter(advRun, 'beginner')).toBe(false);
    expect(matchesDifficultyFilter(advRun, 'lit')).toBe(true);

    expect(matchesDifficultyFilter(expRun, 'expert')).toBe(true);
    expect(matchesDifficultyFilter(expRun, 'advanced')).toBe(false);
  });
});

describe('wide-tolerance touch picking', () => {
  it('picks the draped centerline across a ridge rather than the original height samples', () => {
    const camera = new THREE.PerspectiveCamera(45, 1, 1, 5000);
    camera.position.set(0, 0, 500);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();

    const mockResort = {
      lifts: [],
      runs: [
        {
          id: 'test-run-1',
          difficulty: 'intermediate',
          isLit: false,
          segments: [
            {
              difficulty: 'intermediate',
              points: [
                [-50, 0, 0, 1800, 15, 0],
                [50, 0, 0, 1750, 15, 100],
              ],
            },
          ],
        },
      ],
    } as unknown as ResortData;

    const terrain = new TerrainDrape({
      size: 2, minX: -100, maxX: 100, minZ: -100, maxZ: 100,
      ys: new Float32Array([0, 80, 80, 0]),
    });
    const path = terrain.projectLine(mockResort.runs[0].segments[0].points.map((p) => terrain.vertex(p[0], p[2], p[4])));
    expect(path).toHaveLength(3);
    expect(path[1]).toEqual([0, 80, 0]);
    const paths = new Map([['test-run-1', [path]]]);
    const rect = { left: 0, top: 0, width: 400, height: 400 } as DOMRect;
    const ridge = new THREE.Vector3(...path[1]).project(camera);
    const tapY = (1 - ridge.y) * 200 + 10;
    const hit = pickFeatureAtScreenPoint(200, tapY, rect, camera, mockResort, 'all', paths);
    expect(hit?.kind).toBe('run');
    expect(hit?.id).toBe('test-run-1');

    const miss = pickFeatureAtScreenPoint(200, 200, rect, camera, mockResort, 'all', paths);
    expect(miss).toBeNull();
    expect(pickFeatureAtScreenPoint(200, tapY, rect, camera, mockResort, 'advanced', paths)).toBeNull();
  });

  const ridgeCamera = () => {
    const camera = new THREE.PerspectiveCamera(50, 1, 20, 26000);
    camera.position.set(-600, 120, 0);
    camera.lookAt(300, 0, 0);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    return camera;
  };
  const ridgeRect = { left: 0, top: 0, width: 400, height: 400 } as DOMRect;
  const flatRun = (id: string, x: number) => ({
    id,
    difficulty: 'intermediate',
    segments: [{ difficulty: 'intermediate', points: [[x, 0, -150, 1800, 10, 0], [x, 0, 150, 1790, 10, 300]] }],
  });
  const screenOf = (camera: THREE.Camera, x: number, y: number, z: number) => {
    const v = new THREE.Vector3(x, y, z).project(camera);
    return [(v.x * 0.5 + 0.5) * 400, (-v.y * 0.5 + 0.5) * 400] as const;
  };

  it('skips a run hidden behind a ridge and picks the visible one next to it', () => {
    const camera = ridgeCamera();
    // Behind the ridge, and a front run on the near slope that shows a few pixels below it
    const [hx, hy] = screenOf(camera, 300, 0, 0);
    const resort = {
      lifts: [],
      runs: [flatRun('behind', 300), flatRun('front', -60)],
    } as unknown as ResortData;
    const behind: TerrainPosition[] = [[300, 0, -150], [300, 0, 150]];
    // Walk up the near slope (y = 160 * (1 + x / 400)) until it is 6 px below the hidden run
    let frontX = -400;
    while (screenOf(camera, frontX, 160 * (1 + frontX / 400), 0)[1] > hy + 6) frontX += 0.5;
    const frontY = 160 * (1 + frontX / 400);
    expect(frontX).toBeLessThan(-12);
    const front: TerrainPosition[] = [[frontX, frontY, -150], [frontX, frontY, 150]];
    const paths = new Map([['behind', [behind]], ['front', [front]]]);
    expect(ridge.hidesPoint(camera.position, new THREE.Vector3(300, 0, 0))).toBe(true);
    expect(ridge.hidesPoint(camera.position, new THREE.Vector3(frontX, frontY, 0))).toBe(false);

    // Without the sight test the hidden run wins (it is nearer the finger); with it the visible one does
    expect(pickFeatureAtScreenPoint(hx, hy, ridgeRect, camera, resort, 'all', paths)?.id).toBe('behind');
    expect(
      pickFeatureAtScreenPoint(hx, hy, ridgeRect, camera, resort, 'all', paths, { isSightBlocked: ridgeBlocker })?.id
    ).toBe('front');
  });

  it('picks nothing when every feature under the finger is hidden', () => {
    const camera = ridgeCamera();
    const [hx, hy] = screenOf(camera, 300, 0, 0);
    const resort = { lifts: [], runs: [flatRun('behind', 300)] } as unknown as ResortData;
    const paths = new Map([['behind', [[[300, 0, -150], [300, 0, 150]] as TerrainPosition[]]]]);
    expect(pickFeatureAtScreenPoint(hx, hy, ridgeRect, camera, resort, 'all', paths)?.id).toBe('behind');
    expect(
      pickFeatureAtScreenPoint(hx, hy, ridgeRect, camera, resort, 'all', paths, { isSightBlocked: ridgeBlocker })
    ).toBeNull();
  });

  it('still picks a lift where its cable clears the ridge, but not where the ridge hides it', () => {
    const camera = ridgeCamera();
    // A cable from the far valley floor up to 600 m, rising across the camera's view of the ridge
    const cable: [number, number, number][] = [[300, 5, 0], [300, 600, 0]];
    const resort = {
      lifts: [{ id: 'gondola', cableUp: cable }],
      runs: [],
    } as unknown as ResortData;
    const paths = new Map();
    const opts = { isSightBlocked: ridgeBlocker };
    const [lowX, lowY] = screenOf(camera, 300, 20, 0);
    const [highX, highY] = screenOf(camera, 300, 450, 0);
    expect(pickFeatureAtScreenPoint(lowX, lowY, ridgeRect, camera, resort, 'all', paths)?.id).toBe('gondola');
    expect(pickFeatureAtScreenPoint(lowX, lowY, ridgeRect, camera, resort, 'all', paths, opts)).toBeNull();
    expect(pickFeatureAtScreenPoint(highX, highY, ridgeRect, camera, resort, 'all', paths, opts)?.id).toBe('gondola');
  });

  it('ignores the part of a line behind the camera instead of mirroring it onto the screen', () => {
    const camera = new THREE.PerspectiveCamera(50, 1, 20, 26000);
    camera.position.set(0, 50, 0);
    camera.lookAt(0, 50, -100);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    // From 400 m in front of the camera to 400 m behind it, 30 m below eye level
    const line: TerrainPosition[] = [[0, 20, -400], [0, 20, 400]];
    const resort = { lifts: [], runs: [flatRun('through', 0)] } as unknown as ResortData;
    const paths = new Map([['through', [line]]]);
    // The kept (front) part ends at the near plane, low on the screen; taps above the horizon miss
    const [fx, fy] = screenOf(camera, 0, 20, -400);
    expect(pickFeatureAtScreenPoint(fx, fy + 2, ridgeRect, camera, resort, 'all', paths)?.id).toBe('through');
    expect(pickFeatureAtScreenPoint(200, 120, ridgeRect, camera, resort, 'all', paths)).toBeNull();
  });
});

// A 160 m ridge along x = 0 between flat 0 m valleys; the picking tests look east over it from x = -600.
const ridge = new TerrainDrape({
  size: 3, minX: -400, maxX: 400, minZ: -400, maxZ: 400,
  ys: new Float32Array([0, 160, 0, 0, 160, 0, 0, 160, 0]),
});
const ridgeBlocker: SightBlocker = (eye, p) => ridge.hidesPoint(eye, p);

describe('terrain sight test', () => {
  // Random rough terrain: compare against a three.js raycast on the same GLB-style triangles
  const size = 33;
  const rand = (() => {
    let s = 12345;
    return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  })();
  const ys = new Float32Array(size * size);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      ys[j * size + i] = 300 * Math.sin(i * 0.37) * Math.cos(j * 0.29) + 120 * rand();
    }
  }
  const grid: TerrainHeightGrid = { size, minX: -1600, maxX: 1600, minZ: -1600, maxZ: 1600, ys };
  const drape = new TerrainDrape(grid);
  const geometry = new THREE.BufferGeometry();
  const pos: number[] = [];
  const index: number[] = [];
  const step = 3200 / (size - 1);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) pos.push(-1600 + i * step, ys[j * size + i], -1600 + j * step);
  }
  for (let j = 0; j < size - 1; j++) {
    for (let i = 0; i < size - 1; i++) {
      const v00 = j * size + i;
      const v10 = v00 + 1;
      const v01 = v00 + size;
      const v11 = v01 + 1;
      // Same v01–v10 split as terrain.glb
      index.push(v00, v01, v10, v10, v01, v11);
    }
  }
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geometry.setIndex(index);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  mesh.updateMatrixWorld();
  const raycaster = new THREE.Raycaster();

  it('agrees with a raycast against the terrain triangles', () => {
    let agree = 0;
    let checked = 0;
    for (let n = 0; n < 1500; n++) {
      const eye = new THREE.Vector3(-2400 + rand() * 4800, 600 + rand() * 1400, -2400 + rand() * 4800);
      const tx = -1550 + rand() * 3100;
      const tz = -1550 + rand() * 3100;
      const target = new THREE.Vector3(tx, drape.position(drape.vertex(tx, tz, 0))[1] + 2, tz);
      const dist = eye.distanceTo(target);
      raycaster.set(eye, target.clone().sub(eye).normalize());
      raycaster.far = dist;
      // Hidden when the terrain rises above the line well before the end margin
      const hits = raycaster.intersectObject(mesh, false).filter((h) => h.distance < dist - Math.max(12, dist * 0.003));
      // Skip grazing lines: the sight test needs the terrain to rise 1 m above the line, so only
      // compare where the line is clearly above the terrain everywhere or clearly cut by it
      let deepest = -Infinity;
      const cut = 1 - Math.max(12, dist * 0.003) / dist;
      for (let k = 0; k <= 4000; k++) {
        const s = (cut * k) / 4000;
        const x = eye.x + (target.x - eye.x) * s;
        const z = eye.z + (target.z - eye.z) * s;
        if (Math.abs(x) > 1600 || Math.abs(z) > 1600) continue;
        deepest = Math.max(deepest, drape.position(drape.vertex(x, z, 0))[1] - (eye.y + (target.y - eye.y) * s));
      }
      if (deepest > -2 && deepest < 4) continue;
      checked++;
      if (drape.hidesPoint(eye, target) === hits.length > 0) agree++;
    }
    expect(checked).toBeGreaterThan(1000);
    expect(agree).toBe(checked);
  });

  it('treats points on open slopes, beyond the grid, or seen from inside the mountain as visible', () => {
    const flat = new TerrainDrape(flatTrailGrid);
    expect(flat.hidesPoint(new THREE.Vector3(-250, 400, 0), new THREE.Vector3(250, 100, 0))).toBe(false);
    expect(flat.hidesPoint(new THREE.Vector3(-900, 400, 0), new THREE.Vector3(-800, 100, 0))).toBe(false);
    expect(ridge.hidesPoint(new THREE.Vector3(0, 100, 0), new THREE.Vector3(300, 0, 0))).toBe(false);
    // Low sight line just above a crest within the end margin is not hidden
    expect(ridge.hidesPoint(new THREE.Vector3(-600, 165, 0), new THREE.Vector3(8, 159, 0))).toBe(false);
  });
});

describe('lift visual differentiation & distinct 3D models', () => {
  const makeLift = (id: string, type: SkiLift['type']): SkiLift => ({
    id,
    nameZh: id,
    nameEn: id,
    type,
    occupancy: 6,
    hasBubble: false,
    isHeated: false,
    metrics: { length3dM: 1200, verticalRiseM: 320, minElevM: 1600, maxElevM: 1920, avgSlopeDeg: 15 },
    servesRunIds: [],
    bottomStation: { pos: [0, 0, 0], dir: [0, 1], elevM: 1600 },
    topStation: { pos: [0, 320, 1000], dir: [0, 1], elevM: 1920 },
    pylons: [{ pos: [0, 160, 500], heightM: 16, dir: [0, 1] }],
    cableUp: [
      [3, 10, 0],
      [3, 176, 500],
      [3, 330, 1000],
    ],
    cableDown: [
      [-3, 10, 0],
      [-3, 176, 500],
      [-3, 330, 1000],
    ],
  });

  it('assigns distinct high-contrast colors and short tags to each lift type', () => {
    const gondola = getLiftMeta('gondola');
    const chair = getLiftMeta('chair_lift');
    const mixed = getLiftMeta('mixed_lift');
    const carpet = getLiftMeta('magic_carpet');

    expect(new Set([gondola.hex, chair.hex, mixed.hex, carpet.hex]).size).toBe(4);
    expect(new Set([gondola.short, chair.short, mixed.short, carpet.short]).size).toBe(4);
  });

  it('builds distinct 3D carrier geometries for gondolas and chairlifts and splits mixed lifts', () => {
    const layer = new LiftLayer();
    layer.setLifts([makeLift('g1', 'gondola'), makeLift('c1', 'chair_lift')]);

    const instanced = layer.group.children.filter(
      (c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh
    );
    // 2 pylon meshes + 2 gondola meshes (body + detail) + 2 chair meshes (seat + frame)
    expect(instanced).toHaveLength(6);

    const gondolaBody = instanced[2];
    const chairSeat = instanced[4];
    gondolaBody.geometry.computeBoundingBox();
    chairSeat.geometry.computeBoundingBox();
    const gSize = gondolaBody.geometry.boundingBox!.getSize(new THREE.Vector3());
    const cSize = chairSeat.geometry.boundingBox!.getSize(new THREE.Vector3());

    // Gondola cabin is elongated along cable (Z > X); chairlift bench is wider across cable (X > Z)
    expect(gSize.z).toBeGreaterThan(gSize.x);
    expect(cSize.x).toBeGreaterThan(cSize.z);

    // Mixed lift populates both gondola and chairlift carrier groups
    layer.setLifts([makeLift('m1', 'mixed_lift')]);
    const mixedInstanced = layer.group.children.filter(
      (c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh
    );
    expect(mixedInstanced).toHaveLength(6);
    expect(mixedInstanced[2].count).toBeGreaterThan(0);
    expect(mixedInstanced[4].count).toBeGreaterThan(0);

    layer.dispose();
    expect(layer.group.children).toHaveLength(0);
  });

  it('renders a T-bar with a low surface station and no suspended carriers', () => {
    const layer = new LiftLayer();
    layer.setLifts([{ ...makeLift('t1', 't-bar'), pylons: [], cableDown: [] }]);

    const station = layer.group.getObjectByName('lift_t1')?.children[0];
    if (!station) throw new Error('T-bar bottom station not rendered');
    expect(new THREE.Box3().setFromObject(station).max.y).toBeLessThan(5);
    expect(layer.group.children.some((c) => c instanceof THREE.InstancedMesh)).toBe(false);
    layer.dispose();
  });
});

describe('TrailLayer opaque default rendering', () => {
  const makeRun = (id: string): SkiRun => ({
    id,
    code: id,
    nameZh: id,
    nameEn: id,
    difficulty: 'intermediate',
    difficultyCn: '中级道',
    isLit: false,
    metrics: {
      length3dM: 500,
      horizLengthM: 480,
      verticalDropM: 120,
      maxElevM: 1900,
      minElevM: 1780,
      avgSlopeDeg: 14,
      avgSlopePct: 25,
      maxSlopeDeg: 18,
      maxSlopePct: 32,
    },
    servedByLiftIds: [],
    segments: [
      {
        difficulty: 'intermediate',
        points: [
          [0, 100, 0, 1900, 14, 0],
          [0, 40, 200, 1780, 14, 210],
        ],
      },
    ],
    profile: [],
  });

  it('highlights a trail using draw state without moving or dimming the selected mesh', () => {
    const trails = new TrailLayer();
    trails.setRuns([makeRun('r1'), makeRun('r2')], 'difficulty', flatTrailGrid);
    trails.applyVisualState({
      filter: 'all',
      selectedRunId: null,
      highlightedRunIds: new Set(),
      nightMode: false,
    });

    const r1Group = trails.group.getObjectByName('run_r1') as THREE.Group;
    const r2Group = trails.group.getObjectByName('run_r2') as THREE.Group;
    const r1Main = r1Group.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial[]>;
    const r2Main = r2Group.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial[]>;

    expect(r1Main.material[0].transparent).toBe(false);
    expect(r2Main.material[0].transparent).toBe(false);
    const position = r1Main.geometry.getAttribute('position');

    // Selecting r1 keeps r1 opaque while switching dimmed r2 to transparent
    trails.applyVisualState({
      filter: 'all',
      selectedRunId: 'r1',
      highlightedRunIds: new Set(),
      nightMode: false,
    });
    expect(r1Main.material[0].transparent).toBe(false);
    expect(r1Main.material[1].color.getHex()).toBe(0x38bdf8);
    expect(r2Main.material[0].transparent).toBe(true);
    expect(r2Main.material[0].opacity).toBeLessThan(0.5);
    expect(r1Main.material[0].polygonOffsetUnits).toBeLessThan(r2Main.material[0].polygonOffsetUnits);
    expect(r1Main.position.y).toBe(0);
    expect(r1Main.geometry.getAttribute('position')).toBe(position);

    trails.dispose();
  });

  it('shares the paint and border edge and keeps whole triangles on the terrain across ridges', () => {
    const trails = new TrailLayer();
    const run = makeRun('ridge');
    run.segments[0].points = [
      [18, 12, 24, 1900, 9, 0],
      [100, 14, 90, 1780, 32, 110],
    ];
    const original = structuredClone(run);
    trails.setRuns([run], 'slope', {
      size: 3, minX: 0, maxX: 120, minZ: 0, maxZ: 120,
      ys: new Float32Array([0, 0, 0, 0, 60, 0, 0, 0, 0]),
    });
    const group = trails.group.getObjectByName('run_ridge');
    const mesh = group?.children[0];
    if (!(mesh instanceof THREE.Mesh)) throw new Error('Draped trail mesh not found');
    expect(group?.children).toHaveLength(1);
    const pos = mesh.geometry.getAttribute('position');
    const indices = mesh.geometry.getIndex();
    if (!indices) throw new Error('Draped trail must have indexed geometry');
    const [paint, border] = mesh.geometry.groups;
    const paintVertices = new Set(indices.array.slice(paint.start, paint.start + paint.count));
    const borderVertices = indices.array.slice(border.start, border.start + border.count);
    expect(new Set([...borderVertices].filter((i) => paintVertices.has(i))).size).toBeGreaterThan(4);
    const groundY = (x: number, z: number) =>
      Math.max(0, 60 - Math.max(Math.abs(x - 60), Math.abs(z - 60), Math.abs(x + z - 120)));
    for (let i = 0; i < indices.count; i += 3) {
      const a = indices.getX(i);
      const b = indices.getX(i + 1);
      const c = indices.getX(i + 2);
      const x = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3;
      const y = (pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3;
      const z = (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3;
      expect(y).toBeCloseTo(groundY(x, z), 3);
    }
    const centerline = trails.pickingPaths.get(run.id)?.[0] ?? [];
    expect(centerline.length).toBeGreaterThan(4);
    expect(centerline[0]).toEqual([18, 0, 24]);
    expect(centerline.at(-1)).toEqual([100, 0, 90]);
    for (let i = 1; i < centerline.length; i++) {
      const [x0, y0, z0] = centerline[i - 1];
      const [x1, y1, z1] = centerline[i];
      expect((y0 + y1) / 2).toBeCloseTo(groundY((x0 + x1) / 2, (z0 + z1) / 2), 5);
    }
    const color = mesh.geometry.getAttribute('color');
    const slopeColors = color.array;
    trails.setColorMode('difficulty');
    expect(mesh.geometry.getAttribute('color')).toBe(color);
    expect(color.array).not.toEqual(slopeColors);
    expect(run).toEqual(original);
    trails.dispose();
  });
});

describe('TrailLayer selected-run pulse markers', () => {
  const run = (id: string, lengthM: number): SkiRun => ({
    id,
    code: id,
    nameZh: id,
    nameEn: id,
    difficulty: 'advanced',
    difficultyCn: '高级道',
    isLit: false,
    metrics: {
      length3dM: lengthM,
      horizLengthM: lengthM,
      verticalDropM: 200,
      maxElevM: 2000,
      minElevM: 1800,
      avgSlopeDeg: 20,
      avgSlopePct: 36,
      maxSlopeDeg: 25,
      maxSlopePct: 47,
    },
    servedByLiftIds: [],
    segments: [{ difficulty: 'advanced', points: [[0, 100, 0, 2000, 20, 0], [0, 40, 200, 1800, 20, 210]] }],
    profile: [],
  });
  const state = (selectedRunId: string | null, nightMode = false) => ({
    filter: 'all' as const,
    selectedRunId,
    highlightedRunIds: new Set<string>(),
    nightMode,
  });
  const pulses = (trails: TrailLayer) => {
    const meshes: THREE.Mesh[] = [];
    trails.group.traverse((o) => {
      if ((o as THREE.Mesh).isMesh && (o as THREE.Mesh).renderOrder === 10) meshes.push(o as THREE.Mesh);
    });
    return meshes;
  };

  it('keeps the same markers when the visual state is reapplied, so no shader is rebuilt per frame', () => {
    const trails = new TrailLayer();
    trails.setRuns([run('a', 1600), run('b', 900)], 'difficulty', flatTrailGrid);
    trails.applyVisualState(state('a'));
    const first = pulses(trails);
    expect(first).toHaveLength(5);
    const material = first[0].material as THREE.Material;
    let disposed = 0;
    material.addEventListener('dispose', () => disposed++);

    // The sun timelapse and filters reapply the visual state many times with the same selection
    for (let i = 0; i < 30; i++) trails.applyVisualState(state('a', i % 2 === 0));
    const again = pulses(trails);
    expect(again).toHaveLength(first.length);
    expect(again.every((mesh, i) => mesh === first[i])).toBe(true);

    trails.applyVisualState(state('b'));
    const second = pulses(trails);
    expect(second).toHaveLength(3);
    expect(second[0].material).toBe(material);
    trails.applyVisualState(state(null));
    expect(pulses(trails)).toHaveLength(0);
    expect(disposed).toBe(0);
  });
});

describe('3D compass heading projection', () => {
  it('points North up when looking North, left when looking East, right when looking West, and avoids top-down gimbal lock', () => {
    const cam = new THREE.PerspectiveCamera(45, 1, 1, 5000);

    // Camera South looking North (-Z) -> North is up (0°)
    cam.position.set(0, 500, 1000);
    cam.lookAt(0, 0, 0);
    expect(computeCompassRotationDeg(cam)).toBeCloseTo(0, 1);

    // Camera West looking East (+X) -> North (-Z) is to the left (-90°)
    cam.position.set(-1000, 500, 0);
    cam.lookAt(0, 0, 0);
    expect(computeCompassRotationDeg(cam)).toBeCloseTo(-90, 1);

    // Camera East looking West (-X) -> North (-Z) is to the right (+90°)
    cam.position.set(1000, 500, 0);
    cam.lookAt(0, 0, 0);
    expect(computeCompassRotationDeg(cam)).toBeCloseTo(90, 1);

    // Camera North looking South (+Z) -> North is down (±180°)
    cam.position.set(0, 500, -1000);
    cam.lookAt(0, 0, 0);
    expect(Math.abs(computeCompassRotationDeg(cam))).toBeCloseTo(180, 1);
  });
});

describe('downhill POV camera math for profile scrubbing', () => {
  it('places camera uphill behind cursor and looks downhill without clipping terrain at start, middle, and end', () => {
    // Run descending straight North (-Z) from y=600 down to y=300
    const profile: [number, number, number, number, number, number][] = [
      [0, 2100, 15, 0, 600, 0],
      [150, 2060, 15, 0, 560, -150],
      [300, 2020, 18, 0, 520, -300],
      [450, 1980, 16, 0, 480, -450],
      [600, 1940, 12, 0, 440, -600],
    ];
    const sampler = (_x: number, z: number, fallback: number) =>
      Number.isFinite(z) ? 600 + (z / 600) * 160 : fallback;

    for (const idx of [0, 2, profile.length - 1]) {
      const pose = computeDownhillPovPose(profile, idx, sampler);
      expect(pose).not.toBeNull();
      const [cx, cy, cz] = pose!.position;
      const [tx, ty, tz] = pose!.target;
      const ptZ = profile[idx][5];

      // Camera sits uphill (+Z) behind cursor; target sits downhill (-Z) ahead of cursor
      expect(cz).toBeGreaterThan(ptZ);
      expect(tz).toBeLessThan(ptZ);
      // Camera looks downward toward target and clears terrain surface safely
      expect(cy).toBeGreaterThan(ty);
      expect(cy).toBeGreaterThanOrEqual(sampler(cx, cz, 0) + 35);
      // Distance satisfies OrbitControls minDistance (260m)
      expect(Math.hypot(tx - cx, ty - cy, tz - cz)).toBeGreaterThan(260);
    }

    // Continuous mid-segment interpolation avoids discrete vertex stepping at 60fps
    const mid = sampleProfileAtDistance(profile, 75);
    expect(mid).not.toBeNull();
    expect(mid!.elevM).toBeCloseTo(2080, 1);
    expect(mid!.z).toBeCloseTo(-75, 1);

    const pA = computeDownhillPovPoseAtDistance(profile, 70, sampler)!;
    const pB = computeDownhillPovPoseAtDistance(profile, 75, sampler)!;
    // Continuous 5m advance produces a smooth ~5m camera delta, not a 0m or 150m jump
    expect(Math.abs(pB.position[2] - pA.position[2])).toBeCloseTo(5, 1);

    // Multi-branch splice seam (dd=0 with 2000m spatial jump) must NOT twist lookahead across branches
    const splicedProfile: [number, number, number, number, number, number][] = [
      [0, 2100, 14, 0, 600, 0],
      [200, 2040, 14, 0, 540, -200],
      [400, 1980, 14, 0, 480, -400],
      // Separate branch spliced at same dist=400m, 2000m to the East (+X)
      [400, 2200, 16, 2000, 700, 0],
      [600, 2140, 16, 2000, 640, -200],
    ];
    const beforeSeam = computeDownhillPovPoseAtDistance(splicedProfile, 360, () => 480)!;
    // Lookahead must still point straight North (-Z), NOT east (+X) toward the 2000m branch
    expect(Math.abs(beforeSeam.target[0] - beforeSeam.position[0])).toBeLessThan(1);
    expect(beforeSeam.target[2]).toBeLessThan(beforeSeam.position[2]);
  });
});

describe('grooming patterns, terrain parks, halfpipes & lift mid-stations', () => {
  it('renders fewer triangles for dashed backcountry & mogul runs than solid groomed runs, and builds halfpipe 3D spots', () => {
    const pts: [number, number, number, number, number, number][] = Array.from({ length: 16 }, (_, i) => [
      0,
      500 - i * 4,
      i * 12,
      2000 - i * 4,
      18,
      i * 12,
    ]);
    const makeRun = (id: string, extra: Partial<SkiRun>): SkiRun => ({
      id,
      code: id,
      nameZh: id,
      nameEn: id,
      difficulty: 'advanced',
      difficultyCn: '高级道',
      isLit: false,
      metrics: {
        length3dM: 180,
        horizLengthM: 180,
        verticalDropM: 60,
        maxElevM: 2000,
        minElevM: 1940,
        avgSlopeDeg: 18,
        avgSlopePct: 32,
        maxSlopeDeg: 20,
        maxSlopePct: 36,
      },
      servedByLiftIds: [],
      segments: [{ difficulty: 'advanced', points: pts }],
      profile: [],
      ...extra,
    });

    const trails = new TrailLayer();
    trails.setRuns(
      [
        makeRun('solid', { grooming: 'classic' }),
        makeRun('bc', { grooming: 'backcountry' }),
        makeRun('mogul', { grooming: 'mogul' }),
        makeRun('park', { isPark: true }),
      ],
      'difficulty',
      flatTrailGrid
    );

    const solidMesh = (trails.group.getObjectByName('run_solid') as THREE.Group).children[0] as THREE.Mesh;
    const bcMesh = (trails.group.getObjectByName('run_bc') as THREE.Group).children[0] as THREE.Mesh;
    const mogulMesh = (trails.group.getObjectByName('run_mogul') as THREE.Group).children[0] as THREE.Mesh;

    const solidIdxCount = solidMesh.geometry.getIndex()!.count;
    const bcIdxCount = bcMesh.geometry.getIndex()!.count;
    const mogulIdxCount = mogulMesh.geometry.getIndex()!.count;

    expect(bcIdxCount).toBeLessThan(solidIdxCount);
    expect(mogulIdxCount).toBeLessThan(solidIdxCount);
    trails.dispose();

    const spots = new SpotLayer();
    spots.setSpots([{ id: 'hp1', kind: 'halfpipe', nameZh: 'U型池', pos: [10, 200, -30], elevM: 1800 }]);
    expect(spots.group.children).toHaveLength(1);
    spots.dispose();
    expect(spots.group.children).toHaveLength(0);
  });
});

