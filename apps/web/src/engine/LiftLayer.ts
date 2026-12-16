import * as THREE from 'three';
import type { SkiLift } from '../types/resort';
import { getLiftMeta } from './colors';

interface LiftVisualItem {
  lift: SkiLift;
  group: THREE.Group;
  cableMats: THREE.MeshStandardMaterial[];
  stationRoofMats: THREE.MeshStandardMaterial[];
}

interface MovingCabinTrack {
  liftId: string;
  isGondola: boolean;
  upPoints: THREE.Vector3[];
  downPoints: THREE.Vector3[];
  cabinCount: number;
  speedPhase: number;
  color: THREE.Color;
}

function samplePolylineAt(pts: THREE.Vector3[], t: number, outPos: THREE.Vector3): void {
  const n = pts.length;
  if (n === 0) return;
  if (n === 1) {
    outPos.copy(pts[0]);
    return;
  }
  const f = Math.max(0, Math.min(0.99999, t)) * (n - 1);
  const idx = Math.floor(f);
  const frac = f - idx;
  outPos.lerpVectors(pts[idx], pts[Math.min(n - 1, idx + 1)], frac);
}

export class LiftLayer {
  public readonly group = new THREE.Group();
  private liftItems: Map<string, LiftVisualItem> = new Map();

  // Instanced pylon meshes (all resorts towers in 2 draw calls!)
  private pylonShaftMesh: THREE.InstancedMesh | null = null;
  private pylonCrossarmMesh: THREE.InstancedMesh | null = null;

  // Instanced animated cabins/chairs (1 draw call for all moving gondolas + 1 for chairs)
  private cabinMesh: THREE.InstancedMesh | null = null;
  private cabinTracks: MovingCabinTrack[] = [];
  private animPhase = 0;
  private animateEnabled = true;

  private readonly tmpMatrix = new THREE.Matrix4();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3(1, 1, 1);

  constructor() {
    this.group.name = 'LiftLayer';
  }

  public setLifts(lifts: SkiLift[]): void {
    this.dispose();

    const allPylons: { pos: [number, number, number]; heightM: number; dir: [number, number]; liftType: string }[] = [];
    this.cabinTracks = [];

    for (const lift of lifts) {
      const meta = getLiftMeta(lift.type);
      const liftColor = new THREE.Color(meta.hex);
      const liftGroup = new THREE.Group();
      liftGroup.name = `lift_${lift.id}`;

      const cableMats: THREE.MeshStandardMaterial[] = [];
      const stationRoofMats: THREE.MeshStandardMaterial[] = [];
      const isSurface = lift.type === 'magic_carpet' || lift.type === 'platter' || lift.type === 'rope_tow';

      // 1. Bottom & Top Stations
      for (const st of [lift.bottomStation, lift.topStation]) {
        const stGroup = new THREE.Group();
        stGroup.position.set(st.pos[0], st.pos[1], st.pos[2]);
        const yaw = Math.atan2(st.dir[0], st.dir[1]);
        stGroup.rotation.y = yaw;

        if (isSurface) {
          const padGeo = new THREE.BoxGeometry(8, 3, 8);
          const padMat = new THREE.MeshStandardMaterial({ color: 0x06b6d4, roughness: 0.45 });
          const pad = new THREE.Mesh(padGeo, padMat);
          pad.position.y = 1.5;
          stGroup.add(pad);
          stationRoofMats.push(padMat);
        } else {
          const w = lift.type === 'gondola' ? 16 : 12;
          const h = lift.type === 'gondola' ? 11 : 9;
          const l = lift.type === 'gondola' ? 22 : 16;

          const baseGeo = new THREE.BoxGeometry(w, h, l);
          const baseMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.55, metalness: 0.35 });
          const base = new THREE.Mesh(baseGeo, baseMat);
          base.position.y = h / 2;

          const roofGeo = new THREE.BoxGeometry(w + 2.5, 2.8, l + 2.5);
          const roofMat = new THREE.MeshStandardMaterial({
            color: liftColor,
            emissive: liftColor,
            emissiveIntensity: 0.18,
            roughness: 0.35,
          });
          const roof = new THREE.Mesh(roofGeo, roofMat);
          roof.position.y = h + 1.2;

          stGroup.add(base, roof);
          stationRoofMats.push(roofMat);
        }
        liftGroup.add(stGroup);
      }

      // 2. Cables (catenary dual tubes for aerial lifts, glowing corridor tube for magic carpets)
      const cableRadius = isSurface ? 3.2 : lift.type === 'gondola' ? 1.8 : 1.5;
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
          emissiveIntensity: 0.25,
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

      // Collect pylons & animated cabins for instancing
      for (const pylon of lift.pylons) {
        allPylons.push({ ...pylon, liftType: lift.type });
      }

      if (!isSurface && lift.cableUp.length >= 2 && lift.cableDown.length >= 2) {
        const upVecs = lift.cableUp.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
        const downVecs = lift.cableDown.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
        const countPerSide = Math.min(12, Math.max(4, Math.floor(lift.metrics.length3dM / 185)));
        this.cabinTracks.push({
          liftId: lift.id,
          isGondola: lift.type === 'gondola' || lift.type === 'mixed_lift',
          upPoints: upVecs,
          downPoints: downVecs,
          cabinCount: countPerSide,
          speedPhase: 0.045 + (lift.type === 'gondola' ? 0.02 : 0),
          color: liftColor,
        });
      }

      this.group.add(liftGroup);
      this.liftItems.set(lift.id, { lift, group: liftGroup, cableMats, stationRoofMats });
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
      const upAxis = new THREE.Vector3(0, 1, 0);

      allPylons.forEach((p, idx) => {
        const yaw = Math.atan2(p.dir[0], p.dir[1]);
        quat.setFromAxisAngle(upAxis, yaw);

        // Tower shaft scaled to exact pylon height
        pos.set(p.pos[0], p.pos[1] - 2.0, p.pos[2]);
        scl.set(1, p.heightM + 2.0, 1);
        mat4.compose(pos, quat, scl);
        this.pylonShaftMesh!.setMatrixAt(idx, mat4);

        // T-bar crossarm mounted cleanly at top sheave height
        pos.set(p.pos[0], p.pos[1] + p.heightM, p.pos[2]);
        scl.set(p.liftType === 'gondola' ? 1.15 : 0.92, 1, 1);
        mat4.compose(pos, quat, scl);
        this.pylonCrossarmMesh!.setMatrixAt(idx, mat4);
      });

      this.pylonShaftMesh.instanceMatrix.needsUpdate = true;
      this.pylonCrossarmMesh.instanceMatrix.needsUpdate = true;
      this.group.add(this.pylonShaftMesh, this.pylonCrossarmMesh);
    }

    // 4. Build single InstancedMesh for ALL animated gondolas & chairlift carriers
    const totalCabins = this.cabinTracks.reduce((acc, t) => acc + t.cabinCount * 2, 0);
    if (totalCabins > 0) {
      const cabinGeo = new THREE.BoxGeometry(5.2, 6.2, 5.2);
      const cabinMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.3,
        metalness: 0.2,
      });
      this.cabinMesh = new THREE.InstancedMesh(cabinGeo, cabinMat, totalCabins);
      let cIdx = 0;
      for (const track of this.cabinTracks) {
        for (let i = 0; i < track.cabinCount * 2; i++) {
          this.cabinMesh.setColorAt(cIdx++, track.color);
        }
      }
      if (this.cabinMesh.instanceColor) {
        this.cabinMesh.instanceColor.needsUpdate = true;
      }
      this.group.add(this.cabinMesh);
      this.updateCabins(0);
    }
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

      let opacity = 0.94;
      let emissive = 0.25;
      if (hasAnySelection) {
        if (isSelected) {
          opacity = 1.0;
          emissive = 0.85;
        } else if (isHighlighted) {
          opacity = 0.98;
          emissive = 0.65;
        } else {
          opacity = 0.22;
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
        mat.emissiveIntensity = isSelected || isHighlighted ? 0.75 : 0.18;
      }
    }
  }

  public update(dtSec: number): void {
    if (!this.animateEnabled || !this.cabinMesh) return;
    this.animPhase += dtSec;
    this.updateCabins(this.animPhase);
  }

  private updateCabins(timeSec: number): void {
    if (!this.cabinMesh) return;
    let instanceIdx = 0;

    for (const track of this.cabinTracks) {
      const scaleVal = track.isGondola ? 1.1 : 0.72;
      this.tmpScale.set(scaleVal, scaleVal, scaleVal);
      this.tmpQuat.identity();

      for (let i = 0; i < track.cabinCount; i++) {
        // Uphill carrier
        const tUp = (i / track.cabinCount + timeSec * track.speedPhase) % 1;
        samplePolylineAt(track.upPoints, tUp, this.tmpPos);
        this.tmpPos.y -= 4.2 * scaleVal;
        this.tmpMatrix.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.cabinMesh.setMatrixAt(instanceIdx++, this.tmpMatrix);

        // Downhill carrier (reverse direction)
        const tDown = 1 - ((i / track.cabinCount + timeSec * track.speedPhase) % 1);
        samplePolylineAt(track.downPoints, tDown, this.tmpPos);
        this.tmpPos.y -= 4.2 * scaleVal;
        this.tmpMatrix.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.cabinMesh.setMatrixAt(instanceIdx++, this.tmpMatrix);
      }
    }
    this.cabinMesh.instanceMatrix.needsUpdate = true;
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

    for (const inst of [this.pylonShaftMesh, this.pylonCrossarmMesh, this.cabinMesh]) {
      if (inst) {
        inst.geometry.dispose();
        (inst.material as THREE.Material).dispose();
        this.group.remove(inst);
      }
    }
    this.pylonShaftMesh = null;
    this.pylonCrossarmMesh = null;
    this.cabinMesh = null;
    this.cabinTracks = [];
  }
}
