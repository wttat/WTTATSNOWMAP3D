import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { isLiftOperating } from '../liftStatus';
import type { SkiLift } from '../types/resort';
import { getLiftMeta, isSurfaceLiftType, LIFT_TYPE_META } from './colors';

interface LiftVisualItem {
  lift: SkiLift;
  group: THREE.Group;
  cableMats: THREE.MeshStandardMaterial[];
  stationRoofMats: THREE.MeshStandardMaterial[];
  /** Proposed, under construction or disused: drawn as a faint dashed line. */
  idle: boolean;
}

const IDLE_LIFT_OPACITY = 0.62;
const IDLE_LIFT_DASH_M = 40;
const IDLE_LIFT_GAP_M = 28;

interface CarrierTrack {
  upPoints: THREE.Vector3[];
  downPoints: THREE.Vector3[];
  speedPhase: number;
}

interface CarrierInstanceSlot {
  track: CarrierTrack;
  direction: 'up' | 'down';
  phaseOffset: number;
  color: THREE.Color;
}

function mergeParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  for (const part of parts) {
    part.dispose();
  }
  if (!merged) {
    throw new Error('Failed to merge lift carrier geometry parts');
  }
  return merged;
}

/**
 * Enclosed Alpine gondola cabin body (elongated capsule along +Z, chamfered roof & lower hull,
 * with 4 corner pillars framing the recessed panoramic window band).
 * Local origin (0, 0, 0) sits on the overhead cable grip.
 */
function createGondolaBodyGeometry(): THREE.BufferGeometry {
  const roofCrown = new THREE.BoxGeometry(4.4, 0.9, 6.2);
  roofCrown.translate(0, -2.55, 0);

  const roofCap = new THREE.BoxGeometry(5.2, 0.9, 7.2);
  roofCap.translate(0, -3.35, 0);

  const lowerHull = new THREE.BoxGeometry(5.4, 2.5, 7.4);
  lowerHull.translate(0, -6.55, 0);

  const keel = new THREE.BoxGeometry(4.4, 0.55, 6.2);
  keel.translate(0, -8.05, 0);

  const parts: THREE.BufferGeometry[] = [roofCrown, roofCap, lowerHull, keel];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const pillar = new THREE.BoxGeometry(0.65, 1.9, 0.65);
      pillar.translate(sx * 2.35, -4.55, sz * 3.35);
      parts.push(pillar);
    }
  }
  return mergeParts(parts);
}

/**
 * Dark reflective panoramic glass band + steel cable grip & hanger arm for gondola cabins.
 */
function createGondolaDetailGeometry(): THREE.BufferGeometry {
  const clamp = new THREE.BoxGeometry(1.0, 0.9, 1.6);

  const hanger = new THREE.BoxGeometry(0.65, 2.3, 0.65);
  hanger.translate(0, -1.15, 0);

  const roofBar = new THREE.BoxGeometry(2.6, 0.4, 1.4);
  roofBar.translate(0, -2.1, 0);

  const windowBand = new THREE.BoxGeometry(5.05, 1.9, 7.05);
  windowBand.translate(0, -4.55, 0);

  return mergeParts([clamp, hanger, roofBar, windowBand]);
}

/**
 * Wide open L-shaped chairlift bench (wider perpendicular to cable along X, shallow along Z,
 * clearly open in front to contrast with enclosed gondola cabins).
 */
function createChairSeatGeometry(): THREE.BufferGeometry {
  const bench = new THREE.BoxGeometry(5.3, 1.15, 2.5);
  bench.translate(0, -5.85, 0.3);

  const backrest = new THREE.BoxGeometry(5.3, 2.8, 0.9);
  backrest.translate(0, -4.35, -0.8);

  return mergeParts([bench, backrest]);
}

/**
 * Dark steel overhead hanger J-arm, cross-bail bar, open side armrests, and footrest bar for chairlifts.
 */
function createChairFrameGeometry(): THREE.BufferGeometry {
  const clamp = new THREE.BoxGeometry(0.8, 0.8, 1.15);

  const upperLink = new THREE.BoxGeometry(0.5, 0.5, 0.95);
  upperLink.translate(0, -0.25, -0.2);

  const stem = new THREE.BoxGeometry(0.5, 3.3, 0.5);
  stem.translate(0, -1.65, -0.4);

  const bailBar = new THREE.BoxGeometry(5.1, 0.5, 0.5);
  bailBar.translate(0, -3.25, -0.4);

  const footStem = new THREE.BoxGeometry(0.4, 1.25, 0.4);
  footStem.translate(0, -6.65, 1.05);

  const footBar = new THREE.BoxGeometry(4.9, 0.38, 0.4);
  footBar.translate(0, -7.25, 1.05);

  const parts: THREE.BufferGeometry[] = [clamp, upperLink, stem, bailBar, footStem, footBar];
  for (const sx of [-1, 1]) {
    const strut = new THREE.BoxGeometry(0.45, 2.55, 0.45);
    strut.translate(sx * 2.45, -4.55, -0.4);
    const armrest = new THREE.BoxGeometry(0.45, 0.4, 1.85);
    armrest.translate(sx * 2.45, -5.05, 0.5);
    parts.push(strut, armrest);
  }
  return mergeParts(parts);
}

/**
 * A tube along `points` broken into dashes, for lifts that cannot be ridden. Returns null when the
 * route is too short to draw.
 */
export function createDashedTubeGeometry(
  points: [number, number, number][],
  radius: number,
  dashM = IDLE_LIFT_DASH_M,
  gapM = IDLE_LIFT_GAP_M
): THREE.BufferGeometry | null {
  if (points.length < 2) return null;
  const curve = new THREE.CatmullRomCurve3(
    points.map((p) => new THREE.Vector3(p[0], p[1], p[2])),
    false,
    'catmullrom',
    0.15
  );
  const length = curve.getLength();
  const parts: THREE.BufferGeometry[] = [];
  for (let start = 0; start < length; start += dashM + gapM) {
    const end = Math.min(length, start + dashM);
    if (end - start < 2) break;
    const steps = Math.max(1, Math.ceil((end - start) / 10));
    const dash: THREE.Vector3[] = [];
    for (let i = 0; i <= steps; i++) dash.push(curve.getPointAt((start + ((end - start) * i) / steps) / length));
    parts.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(dash), steps, radius, 4, false));
  }
  return parts.length > 0 ? mergeParts(parts) : null;
}

function samplePolylinePose(
  pts: THREE.Vector3[],
  t: number,
  reverseDir: boolean,
  outPos: THREE.Vector3,
  outDir: THREE.Vector3
): void {
  const n = pts.length;
  if (n === 0) return;
  if (n === 1) {
    outPos.copy(pts[0]);
    outDir.set(0, 0, 1);
    return;
  }
  const f = Math.max(0, Math.min(0.99999, t)) * (n - 1);
  const idx = Math.floor(f);
  const nextIdx = Math.min(n - 1, idx + 1);
  const frac = f - idx;
  outPos.lerpVectors(pts[idx], pts[nextIdx], frac);
  if (reverseDir) {
    outDir.subVectors(pts[idx], pts[nextIdx]);
  } else {
    outDir.subVectors(pts[nextIdx], pts[idx]);
  }
}

export class LiftLayer {
  public readonly group = new THREE.Group();
  private liftItems: Map<string, LiftVisualItem> = new Map();

  // Instanced pylon meshes (all resort towers in 2 draw calls)
  private pylonShaftMesh: THREE.InstancedMesh | null = null;
  private pylonCrossarmMesh: THREE.InstancedMesh | null = null;

  // Distinct instanced animated 3D carriers: enclosed gondolas (2 draw calls) + open chairlifts (2 draw calls)
  private gondolaBodyMesh: THREE.InstancedMesh | null = null;
  private gondolaDetailMesh: THREE.InstancedMesh | null = null;
  private chairSeatMesh: THREE.InstancedMesh | null = null;
  private chairFrameMesh: THREE.InstancedMesh | null = null;

  private gondolaSlots: CarrierInstanceSlot[] = [];
  private chairSlots: CarrierInstanceSlot[] = [];
  private animPhase = 0;
  private animateEnabled = true;

  private readonly tmpMatrix = new THREE.Matrix4();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3(1, 1, 1);
  private readonly upAxis = new THREE.Vector3(0, 1, 0);

  constructor() {
    this.group.name = 'LiftLayer';
  }

  public setLifts(lifts: SkiLift[]): void {
    this.dispose();

    const allPylons: { pos: [number, number, number]; heightM: number; dir: [number, number]; liftType: string }[] = [];
    this.gondolaSlots = [];
    this.chairSlots = [];

    const gondolaColor = new THREE.Color(LIFT_TYPE_META.gondola.hex);
    const chairColor = new THREE.Color(LIFT_TYPE_META.chair_lift.hex);
    const chairCarrierColor = new THREE.Color('#22d3ee');

    for (const lift of lifts) {
      const meta = getLiftMeta(lift.type);
      const liftColor = new THREE.Color(meta.hex);
      const liftGroup = new THREE.Group();
      liftGroup.name = `lift_${lift.id}`;

      const cableMats: THREE.MeshStandardMaterial[] = [];
      const stationRoofMats: THREE.MeshStandardMaterial[] = [];
      const isSurface = isSurfaceLiftType(lift.type);

      if (!isLiftOperating(lift)) {
        // Not built or out of use: only a faint dashed line along the route, no stations, towers or cabins.
        const dashMat = new THREE.MeshStandardMaterial({
          color: liftColor,
          emissive: liftColor,
          emissiveIntensity: 0.28,
          roughness: 0.4,
          metalness: 0.2,
          transparent: true,
          opacity: IDLE_LIFT_OPACITY,
        });
        const dashGeo = createDashedTubeGeometry(lift.cableUp, isSurface ? 2.4 : 1.6);
        if (dashGeo) {
          const dashMesh = new THREE.Mesh(dashGeo, dashMat);
          dashMesh.renderOrder = 6;
          liftGroup.add(dashMesh);
        }
        cableMats.push(dashMat);
        this.group.add(liftGroup);
        this.liftItems.set(lift.id, { lift, group: liftGroup, cableMats, stationRoofMats, idle: true });
        continue;
      }

      // 1. Distinct Bottom & Top Stations per lift type
      for (const st of [lift.bottomStation, lift.topStation]) {
        const stGroup = new THREE.Group();
        stGroup.position.set(st.pos[0], st.pos[1], st.pos[2]);
        const yaw = Math.atan2(st.dir[0], st.dir[1]);
        stGroup.rotation.y = yaw;

        if (isSurface) {
          const padGeo = new THREE.BoxGeometry(8, 3, 8);
          const padMat = new THREE.MeshStandardMaterial({
            color: liftColor,
            emissive: liftColor,
            emissiveIntensity: 0.2,
            roughness: 0.4,
          });
          const pad = new THREE.Mesh(padGeo, padMat);
          pad.position.y = 1.5;
          stGroup.add(pad);
          stationRoofMats.push(padMat);
        } else if (lift.type === 'gondola') {
          // Large enclosed gondola terminal building with dark panoramic glass stripe & stepped red roof
          const w = 18;
          const h = 11.5;
          const l = 25;

          const base = new THREE.Mesh(
            new THREE.BoxGeometry(w, h, l),
            new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.52, metalness: 0.35 })
          );
          base.position.y = h / 2;

          const glassBand = new THREE.Mesh(
            new THREE.BoxGeometry(w + 0.5, 3.2, l + 0.5),
            new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.14, metalness: 0.8 })
          );
          glassBand.position.y = 6.8;

          const roofMat = new THREE.MeshStandardMaterial({
            color: liftColor,
            emissive: liftColor,
            emissiveIntensity: 0.22,
            roughness: 0.32,
          });
          const roofLower = new THREE.Mesh(new THREE.BoxGeometry(w + 2.8, 2.4, l + 2.8), roofMat);
          roofLower.position.y = h + 1.1;

          const roofUpper = new THREE.Mesh(new THREE.BoxGeometry(w - 3.5, 1.6, l - 3.5), roofMat);
          roofUpper.position.y = h + 2.9;

          stGroup.add(base, glassBand, roofLower, roofUpper);
          stationRoofMats.push(roofMat);
        } else if (lift.type === 'mixed_lift') {
          // Hybrid terminal: semi-enclosed building + amber roof + dual red/cyan accent bands
          const w = 16;
          const h = 10.5;
          const l = 21;

          const base = new THREE.Mesh(
            new THREE.BoxGeometry(w, h, l),
            new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.5, metalness: 0.38 })
          );
          base.position.y = h / 2;

          const roofMat = new THREE.MeshStandardMaterial({
            color: liftColor,
            emissive: liftColor,
            emissiveIntensity: 0.22,
            roughness: 0.34,
          });
          const roof = new THREE.Mesh(new THREE.BoxGeometry(w + 2.5, 2.4, l + 2.5), roofMat);
          roof.position.y = h + 1.1;

          const redTrim = new THREE.Mesh(
            new THREE.BoxGeometry(w + 2.8, 0.75, 4.5),
            new THREE.MeshStandardMaterial({ color: gondolaColor, emissive: gondolaColor, emissiveIntensity: 0.25 })
          );
          redTrim.position.set(0, h + 2.6, 4.5);

          const cyanTrim = new THREE.Mesh(
            new THREE.BoxGeometry(w + 2.8, 0.75, 4.5),
            new THREE.MeshStandardMaterial({ color: chairColor, emissive: chairColor, emissiveIntensity: 0.25 })
          );
          cyanTrim.position.set(0, h + 2.6, -4.5);

          stGroup.add(base, roof, redTrim, cyanTrim);
          stationRoofMats.push(roofMat);
        } else {
          // Chairlift open-air canopy drive station: 4 slim steel columns + exposed bullwheel + cyan overhanging canopy
          const w = 12.5;
          const h = 8.4;
          const l = 15.5;

          const steelMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.45, metalness: 0.65 });
          const deck = new THREE.Mesh(new THREE.BoxGeometry(w, 1.4, l), steelMat);
          deck.position.y = 0.7;
          stGroup.add(deck);

          for (const sx of [-1, 1]) {
            for (const sz of [-1, 1]) {
              const col = new THREE.Mesh(new THREE.BoxGeometry(1.1, h, 1.1), steelMat);
              col.position.set(sx * (w * 0.42), h / 2 + 0.7, sz * (l * 0.4));
              stGroup.add(col);
            }
          }

          const bullwheel = new THREE.Mesh(
            new THREE.CylinderGeometry(4.2, 4.2, 1.3, 16),
            new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.35, metalness: 0.75 })
          );
          bullwheel.position.y = h - 0.6;
          stGroup.add(bullwheel);

          const roofMat = new THREE.MeshStandardMaterial({
            color: liftColor,
            emissive: liftColor,
            emissiveIntensity: 0.22,
            roughness: 0.32,
          });
          const canopy = new THREE.Mesh(new THREE.BoxGeometry(w + 2.6, 1.9, l + 2.6), roofMat);
          canopy.position.y = h + 1.2;

          stGroup.add(canopy);
          stationRoofMats.push(roofMat);
        }
        liftGroup.add(stGroup);
      }

      // 1b. Intermediate Mid-Station terminals (gold-trimmed platform along the lift line)
      if (lift.midStations && lift.midStations.length > 0) {
        const yaw = Math.atan2(lift.bottomStation.dir[0], lift.bottomStation.dir[1]);
        for (const mid of lift.midStations) {
          const midGroup = new THREE.Group();
          midGroup.position.set(mid.pos[0], mid.pos[1], mid.pos[2]);
          midGroup.rotation.y = yaw;

          const body = new THREE.Mesh(
            new THREE.BoxGeometry(14, 9.5, 18),
            new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.48, metalness: 0.4 })
          );
          body.position.y = 4.75;

          const midRoofMat = new THREE.MeshStandardMaterial({
            color: 0xf59e0b,
            emissive: 0xf59e0b,
            emissiveIntensity: 0.28,
            roughness: 0.3,
          });
          const roof = new THREE.Mesh(new THREE.BoxGeometry(16.5, 2.1, 20.5), midRoofMat);
          roof.position.y = 10.4;

          const ring = new THREE.Mesh(
            new THREE.BoxGeometry(14.6, 1.4, 18.6),
            new THREE.MeshStandardMaterial({ color: liftColor, emissive: liftColor, emissiveIntensity: 0.25 })
          );
          ring.position.y = 7.4;

          midGroup.add(body, ring, roof);
          stationRoofMats.push(midRoofMat);
          liftGroup.add(midGroup);
        }
      }

      // 2. Cables (thick bold tubes for gondolas, slimmer crisp tubes for chairlifts, glowing corridor for magic carpets)
      const cableRadius = isSurface ? 3.2 : lift.type === 'gondola' ? 2.1 : lift.type === 'mixed_lift' ? 1.85 : 1.45;
      const curves: [number, number, number][][] = isSurface
        ? [lift.cableUp]
        : [lift.cableUp, lift.cableDown];

      for (const rawPts of curves) {
        if (rawPts.length < 2) continue;
        const vecs = rawPts.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
        const curve = new THREE.CatmullRomCurve3(vecs, false, 'catmullrom', 0.15);
        const tubularSegments = Math.min(64, Math.max(16, rawPts.length * 2));
        const tubeGeo = new THREE.TubeGeometry(curve, tubularSegments, cableRadius, 4, false);
        const tubeMat = new THREE.MeshStandardMaterial({
          color: liftColor,
          emissive: liftColor,
          emissiveIntensity: 0.28,
          roughness: 0.35,
          metalness: 0.4,
          transparent: false,
          opacity: 1,
        });
        const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
        tubeMesh.renderOrder = 6;
        liftGroup.add(tubeMesh);
        cableMats.push(tubeMat);
      }

      // Collect pylons & animated carriers for instancing
      for (const pylon of lift.pylons) {
        allPylons.push({ ...pylon, liftType: lift.type });
      }

      if (!isSurface && lift.cableUp.length >= 2 && lift.cableDown.length >= 2) {
        const track: CarrierTrack = {
          upPoints: lift.cableUp.map((p) => new THREE.Vector3(p[0], p[1], p[2])),
          downPoints: lift.cableDown.map((p) => new THREE.Vector3(p[0], p[1], p[2])),
          speedPhase: 0.045 + (lift.type === 'gondola' ? 0.022 : lift.type === 'mixed_lift' ? 0.012 : 0),
        };
        const countPerSide = Math.min(12, Math.max(4, Math.floor(lift.metrics.length3dM / 185)));

        for (let i = 0; i < countPerSide; i++) {
          const phaseOffset = i / countPerSide;
          const isMixedGondola = lift.type === 'mixed_lift' && i % 3 === 0;
          const useGondola = lift.type === 'gondola' || isMixedGondola;
          const carrierColor =
            lift.type === 'mixed_lift'
              ? useGondola
                ? gondolaColor
                : chairCarrierColor
              : useGondola
                ? liftColor
                : chairCarrierColor;

          const targetSlots = useGondola ? this.gondolaSlots : this.chairSlots;
          targetSlots.push(
            { track, direction: 'up', phaseOffset, color: carrierColor },
            { track, direction: 'down', phaseOffset, color: carrierColor }
          );
        }
      }

      this.group.add(liftGroup);
      this.liftItems.set(lift.id, { lift, group: liftGroup, cableMats, stationRoofMats, idle: false });
    }

    // 3. Build single InstancedMesh pair for ALL pylons (shaft + T-crossarm)
    if (allPylons.length > 0) {
      const shaftGeo = new THREE.CylinderGeometry(1.1, 1.9, 1, 6);
      shaftGeo.translate(0, 0.5, 0);
      const shaftMat = new THREE.MeshStandardMaterial({
        color: 0x334155,
        roughness: 0.5,
        metalness: 0.65,
      });
      this.pylonShaftMesh = new THREE.InstancedMesh(shaftGeo, shaftMat, allPylons.length);

      const armGeo = new THREE.BoxGeometry(10.5, 1.8, 2.2);
      const armMat = new THREE.MeshStandardMaterial({
        color: 0x475569,
        roughness: 0.45,
        metalness: 0.7,
      });
      this.pylonCrossarmMesh = new THREE.InstancedMesh(armGeo, armMat, allPylons.length);

      const mat4 = new THREE.Matrix4();
      const quat = new THREE.Quaternion();
      const pos = new THREE.Vector3();
      const scl = new THREE.Vector3();

      allPylons.forEach((p, idx) => {
        const yaw = Math.atan2(p.dir[0], p.dir[1]);
        quat.setFromAxisAngle(this.upAxis, yaw);

        // Tower shaft scaled to exact pylon height
        pos.set(p.pos[0], p.pos[1] - 2.0, p.pos[2]);
        scl.set(1, p.heightM + 2.0, 1);
        mat4.compose(pos, quat, scl);
        this.pylonShaftMesh!.setMatrixAt(idx, mat4);

        // T-bar crossarm mounted cleanly at top sheave height (wider for gondolas)
        pos.set(p.pos[0], p.pos[1] + p.heightM, p.pos[2]);
        scl.set(p.liftType === 'gondola' ? 1.24 : p.liftType === 'mixed_lift' ? 1.12 : 0.88, 1, 1);
        mat4.compose(pos, quat, scl);
        this.pylonCrossarmMesh!.setMatrixAt(idx, mat4);
      });

      this.pylonShaftMesh.instanceMatrix.needsUpdate = true;
      this.pylonCrossarmMesh.instanceMatrix.needsUpdate = true;
      this.group.add(this.pylonShaftMesh, this.pylonCrossarmMesh);
    }

    // 4a. Build InstancedMesh pair for ALL enclosed 3D gondola cabins
    if (this.gondolaSlots.length > 0) {
      const bodyGeo = createGondolaBodyGeometry();
      const bodyMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.28,
        metalness: 0.18,
      });
      this.gondolaBodyMesh = new THREE.InstancedMesh(bodyGeo, bodyMat, this.gondolaSlots.length);

      const detailGeo = createGondolaDetailGeometry();
      const detailMat = new THREE.MeshStandardMaterial({
        color: 0x0f172a,
        roughness: 0.15,
        metalness: 0.78,
      });
      this.gondolaDetailMesh = new THREE.InstancedMesh(detailGeo, detailMat, this.gondolaSlots.length);

      this.gondolaSlots.forEach((slot, idx) => {
        this.gondolaBodyMesh!.setColorAt(idx, slot.color);
      });
      if (this.gondolaBodyMesh.instanceColor) {
        this.gondolaBodyMesh.instanceColor.needsUpdate = true;
      }
      this.group.add(this.gondolaBodyMesh, this.gondolaDetailMesh);
    }

    // 4b. Build InstancedMesh pair for ALL open 3D chairlift benches
    if (this.chairSlots.length > 0) {
      const seatGeo = createChairSeatGeometry();
      const seatMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.34,
        metalness: 0.15,
      });
      this.chairSeatMesh = new THREE.InstancedMesh(seatGeo, seatMat, this.chairSlots.length);

      const frameGeo = createChairFrameGeometry();
      const frameMat = new THREE.MeshStandardMaterial({
        color: 0x1e293b,
        roughness: 0.38,
        metalness: 0.72,
      });
      this.chairFrameMesh = new THREE.InstancedMesh(frameGeo, frameMat, this.chairSlots.length);

      this.chairSlots.forEach((slot, idx) => {
        this.chairSeatMesh!.setColorAt(idx, slot.color);
      });
      if (this.chairSeatMesh.instanceColor) {
        this.chairSeatMesh.instanceColor.needsUpdate = true;
      }
      this.group.add(this.chairSeatMesh, this.chairFrameMesh);
    }

    this.updateCabins(0);
  }

  public setAnimate(enabled: boolean): void {
    this.animateEnabled = enabled;
  }

  public applyVisualState(params: {
    selectedLiftId: string | null;
    highlightedLiftIds: Set<string>;
    hasAnySelection: boolean;
  }): void {
    const { selectedLiftId, highlightedLiftIds, hasAnySelection } = params;

    for (const item of this.liftItems.values()) {
      const isSelected = item.lift.id === selectedLiftId;
      const isHighlighted = highlightedLiftIds.has(item.lift.id);

      let opacity = item.idle ? IDLE_LIFT_OPACITY : 0.94;
      let emissive = 0.28;
      if (hasAnySelection) {
        if (isSelected) {
          opacity = 1.0;
          emissive = 0.85;
        } else if (isHighlighted) {
          opacity = 0.98;
          emissive = 0.65;
        } else {
          opacity = item.idle ? 0.14 : 0.22;
          emissive = 0.05;
        }
      }

      for (const mat of item.cableMats) {
        const needsAlpha = opacity < 0.99;
        if (mat.transparent !== needsAlpha) {
          mat.transparent = needsAlpha;
          mat.needsUpdate = true;
        }
        mat.opacity = opacity;
        mat.emissiveIntensity = emissive;
      }
      for (const mat of item.stationRoofMats) {
        mat.emissiveIntensity = isSelected || isHighlighted ? 0.75 : 0.22;
      }
    }
  }

  public update(dtSec: number): void {
    if (!this.animateEnabled || (!this.gondolaBodyMesh && !this.chairSeatMesh)) return;
    this.animPhase += dtSec;
    this.updateCabins(this.animPhase);
  }

  private updateCarrierGroup(
    slots: CarrierInstanceSlot[],
    primaryMesh: THREE.InstancedMesh | null,
    secondaryMesh: THREE.InstancedMesh | null,
    timeSec: number
  ): void {
    if (!primaryMesh || !secondaryMesh || slots.length === 0) return;
    this.tmpScale.set(1, 1, 1);

    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      const phase = (slot.phaseOffset + timeSec * slot.track.speedPhase) % 1;
      const isDown = slot.direction === 'down';
      const t = isDown ? 1 - phase : phase;
      const pts = isDown ? slot.track.downPoints : slot.track.upPoints;

      samplePolylinePose(pts, t, isDown, this.tmpPos, this.tmpDir);
      const yaw = Math.atan2(this.tmpDir.x, this.tmpDir.z);
      this.tmpQuat.setFromAxisAngle(this.upAxis, yaw);
      this.tmpMatrix.compose(this.tmpPos, this.tmpQuat, this.tmpScale);

      primaryMesh.setMatrixAt(i, this.tmpMatrix);
      secondaryMesh.setMatrixAt(i, this.tmpMatrix);
    }

    primaryMesh.instanceMatrix.needsUpdate = true;
    secondaryMesh.instanceMatrix.needsUpdate = true;
  }

  private updateCabins(timeSec: number): void {
    this.updateCarrierGroup(this.gondolaSlots, this.gondolaBodyMesh, this.gondolaDetailMesh, timeSec);
    this.updateCarrierGroup(this.chairSlots, this.chairSeatMesh, this.chairFrameMesh, timeSec);
  }

  public dispose(): void {
    for (const item of this.liftItems.values()) {
      item.group.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          m.geometry?.dispose();
          if (Array.isArray(m.material)) {
            m.material.forEach((mm) => mm.dispose());
          } else {
            m.material?.dispose();
          }
        }
      });
      this.group.remove(item.group);
    }
    this.liftItems.clear();

    for (const inst of [
      this.pylonShaftMesh,
      this.pylonCrossarmMesh,
      this.gondolaBodyMesh,
      this.gondolaDetailMesh,
      this.chairSeatMesh,
      this.chairFrameMesh,
    ]) {
      if (inst) {
        inst.geometry.dispose();
        (inst.material as THREE.Material).dispose();
        this.group.remove(inst);
      }
    }
    this.pylonShaftMesh = null;
    this.pylonCrossarmMesh = null;
    this.gondolaBodyMesh = null;
    this.gondolaDetailMesh = null;
    this.chairSeatMesh = null;
    this.chairFrameMesh = null;
    this.gondolaSlots = [];
    this.chairSlots = [];
  }
}
