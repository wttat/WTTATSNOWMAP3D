import * as THREE from 'three';
import type { ResortSpot } from '../types/resort';
import type { TerrainHeightSampler } from './TrailLayer';

/**
 * Renders 3D freestyle feature markers on the mountain (such as Halfpipes / U型池).
 */
export class SpotLayer {
  public readonly group = new THREE.Group();

  constructor() {
    this.group.name = 'SpotLayer';
  }

  public setSpots(spots: ResortSpot[] | undefined, sampleHeight?: TerrainHeightSampler): void {
    this.dispose();
    if (!spots || spots.length === 0) return;

    const wallMat = new THREE.MeshStandardMaterial({
      color: 0xf97316,
      emissive: 0xf97316,
      emissiveIntensity: 0.35,
      roughness: 0.32,
      metalness: 0.2,
    });
    const deckMat = new THREE.MeshStandardMaterial({
      color: 0xfef3c7,
      emissive: 0xfde68a,
      emissiveIntensity: 0.22,
      roughness: 0.4,
    });

    for (const spot of spots) {
      if (spot.kind !== 'halfpipe') continue;
      const [x, rawY, z] = spot.pos;
      const y = sampleHeight ? sampleHeight(x, z, rawY) : rawY;

      const uGroup = new THREE.Group();
      uGroup.name = `spot_${spot.id}`;
      uGroup.position.set(x, y + 3, z);

      // Stylized U-shaped halfpipe channel: flat snow trough + twin curved orange coping walls
      const base = new THREE.Mesh(new THREE.BoxGeometry(22, 2.2, 34), deckMat);
      base.position.y = 1.1;

      const leftWall = new THREE.Mesh(new THREE.BoxGeometry(3.4, 9.5, 34), wallMat);
      leftWall.position.set(-10.5, 5.2, 0);
      leftWall.rotation.z = 0.24;

      const rightWall = new THREE.Mesh(new THREE.BoxGeometry(3.4, 9.5, 34), wallMat);
      rightWall.position.set(10.5, 5.2, 0);
      rightWall.rotation.z = -0.24;

      uGroup.add(base, leftWall, rightWall);
      this.group.add(uGroup);
    }
  }

  public dispose(): void {
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    this.group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const m = obj as THREE.Mesh;
        if (m.geometry) geometries.add(m.geometry);
        if (Array.isArray(m.material)) m.material.forEach((mm) => materials.add(mm));
        else if (m.material) materials.add(m.material);
      }
    });
    geometries.forEach((g) => g.dispose());
    materials.forEach((m) => m.dispose());
    this.group.clear();
  }
}
