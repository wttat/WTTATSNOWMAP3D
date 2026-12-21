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
import { TrailLayer } from './TrailLayer';
import type { ResortData, SkiLift, SkiRun } from '../types/resort';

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
  it('picks a run within 24px touch tolerance and misses far taps', () => {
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

    const rect = { left: 0, top: 0, width: 400, height: 400 } as DOMRect;
    const hit = pickFeatureAtScreenPoint(200, 210, rect, camera, mockResort, 'all', 24);
    expect(hit?.kind).toBe('run');
    expect(hit?.id).toBe('test-run-1');

    const miss = pickFeatureAtScreenPoint(20, 20, rect, camera, mockResort, 'all', 24);
    expect(miss).toBeNull();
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

  it('keeps main trail ribbons opaque when unselected and toggles transparency only when dimmed', () => {
    const trails = new TrailLayer();
    trails.setRuns([makeRun('r1'), makeRun('r2')], 'difficulty');
    trails.applyVisualState({
      filter: 'all',
      selectedRunId: null,
      highlightedRunIds: new Set(),
      nightMode: false,
    });

    const r1Group = trails.group.getObjectByName('run_r1') as THREE.Group;
    const r2Group = trails.group.getObjectByName('run_r2') as THREE.Group;
    const r1Main = r1Group.children[1] as THREE.Mesh;
    const r2Main = r2Group.children[1] as THREE.Mesh;

    // Default unselected state keeps main ribbons opaque for Early-Z GPU culling
    expect((r1Main.material as THREE.MeshBasicMaterial).transparent).toBe(false);
    expect((r2Main.material as THREE.MeshBasicMaterial).transparent).toBe(false);

    // Distinct vertical lanes prevent coplanar Z-fighting at trail intersections
    const y1 = r1Main.geometry.getAttribute('position').getY(1);
    const y2 = r2Main.geometry.getAttribute('position').getY(1);
    expect(Math.abs(y1 - y2)).toBeGreaterThan(0.05);

    // Selecting r1 keeps r1 opaque while switching dimmed r2 to transparent
    trails.applyVisualState({
      filter: 'all',
      selectedRunId: 'r1',
      highlightedRunIds: new Set(),
      nightMode: false,
    });
    expect((r1Main.material as THREE.MeshBasicMaterial).transparent).toBe(false);
    expect((r2Main.material as THREE.MeshBasicMaterial).transparent).toBe(true);
    expect((r2Main.material as THREE.MeshBasicMaterial).opacity).toBeLessThan(0.5);

    trails.dispose();
  });

  it('keeps trail paint and its border near the same ground junction on a dense resort', () => {
    const trails = new TrailLayer();
    const runs = Array.from({ length: 577 }, (_, i) => makeRun(`r${String(i).padStart(3, '0')}`));
    const terrainHeight = 120;
    trails.setRuns(runs, 'slope', () => terrainHeight);

    for (const id of ['r576', 'r000']) {
      const [border, fill] = trails.group.getObjectByName(`run_${id}`)?.children ?? [];
      if (!(border instanceof THREE.Mesh) || !(fill instanceof THREE.Mesh)) {
        throw new Error(`Missing trail geometry for ${id}`);
      }
      const borderY = border.geometry.getAttribute('position').getY(1);
      const fillY = fill.geometry.getAttribute('position').getY(1);
      expect(borderY).toBeGreaterThan(terrainHeight);
      expect(fillY - terrainHeight).toBeLessThan(6);
      expect(fillY - borderY).toBeGreaterThan(0);
      expect(fillY - borderY).toBeLessThan(1);
    }

    trails.dispose();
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
      'difficulty'
    );

    const solidMesh = (trails.group.getObjectByName('run_solid') as THREE.Group).children[1] as THREE.Mesh;
    const bcMesh = (trails.group.getObjectByName('run_bc') as THREE.Group).children[1] as THREE.Mesh;
    const mogulMesh = (trails.group.getObjectByName('run_mogul') as THREE.Group).children[1] as THREE.Mesh;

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

