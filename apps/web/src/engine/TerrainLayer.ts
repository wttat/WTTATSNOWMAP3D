import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { TerrainLayerMode } from '../types/resort';

export class TerrainLayer {
  public readonly group = new THREE.Group();
  private mesh: THREE.Mesh | null = null;
  private material: THREE.MeshStandardMaterial | null = null;
  private winterTex: THREE.Texture | null = null;
  private slopeTex: THREE.Texture | null = null;
  private satelliteTex: THREE.Texture | null = null;
  private heightGrid: {
    size: number;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    ys: Float32Array;
  } | null = null;
  private loadToken = 0;
  private loader = new GLTFLoader();
  private texLoader = new THREE.TextureLoader();

  constructor() {
    this.group.name = 'TerrainLayer';
  }

  public async load(
    glbUrl: string,
    albedoUrl: string,
    slopeUrl: string,
    satelliteUrl: string | null,
    maxAnisotropy: number
  ): Promise<boolean> {
    const token = ++this.loadToken;

    const [gltf, winterTex, slopeTex, satTex] = await Promise.all([
      this.loader.loadAsync(glbUrl),
      this.texLoader.loadAsync(albedoUrl),
      this.texLoader.loadAsync(slopeUrl),
      satelliteUrl ? this.texLoader.loadAsync(satelliteUrl).catch(() => null) : Promise.resolve(null),
    ]);

    // Guard against rapid resort switching race: discard superseded assets without mutating active scene
    if (token !== this.loadToken) {
      gltf.scene.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          (obj as THREE.Mesh).geometry?.dispose();
        }
      });
      winterTex.dispose();
      slopeTex.dispose();
      satTex?.dispose();
      return false;
    }

    this.clearCurrent();

    const aniso = Math.min(4, maxAnisotropy);
    for (const tex of [winterTex, slopeTex, satTex]) {
      if (!tex) continue;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.flipY = false; // glTF UV v=0 is North (top row of texture)
      tex.anisotropy = aniso;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
    }

    this.winterTex = winterTex;
    this.slopeTex = slopeTex;
    this.satelliteTex = satTex;

    const mat = new THREE.MeshStandardMaterial({
      map: winterTex,
      roughness: 0.88,
      metalness: 0.04,
      side: THREE.FrontSide,
    });
    this.material = mat;

    gltf.scene.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const m = obj as THREE.Mesh;
        m.material = mat;
        m.receiveShadow = false;
        m.castShadow = false;
        this.mesh = m;
        this.extractHeightGrid(m.geometry);
      }
    });

    this.group.add(gltf.scene);
    return true;
  }

  /**
   * Extract the regular top-surface heightfield (193x193) directly from terrain.glb
   * so trail ribbons can sample exact terrain surface Y at left/center/right edges in O(1).
   */
  private extractHeightGrid(geometry: THREE.BufferGeometry): void {
    const pos = geometry.getAttribute('position');
    if (!pos) {
      this.heightGrid = null;
      return;
    }
    const gridN = 193;
    const expectedTopVerts = gridN * gridN;
    if (pos.count < expectedTopVerts) {
      this.heightGrid = null;
      return;
    }
    const ys = new Float32Array(expectedTopVerts);
    for (let i = 0; i < expectedTopVerts; i++) {
      ys[i] = pos.getY(i);
    }
    this.heightGrid = {
      size: gridN,
      minX: pos.getX(0),
      maxX: pos.getX(gridN - 1),
      minZ: pos.getZ(0),
      maxZ: pos.getZ((gridN - 1) * gridN),
      ys,
    };
  }

  public sampleHeightAt(x: number, z: number, fallbackY: number): number {
    const g = this.heightGrid;
    if (!g) return fallbackY;
    const spanX = g.maxX - g.minX;
    const spanZ = g.maxZ - g.minZ;
    if (spanX <= 0 || spanZ <= 0) return fallbackY;

    const u = Math.max(0, Math.min(g.size - 1.0001, ((x - g.minX) / spanX) * (g.size - 1)));
    const v = Math.max(0, Math.min(g.size - 1.0001, ((z - g.minZ) / spanZ) * (g.size - 1)));
    const i0 = Math.floor(u);
    const j0 = Math.floor(v);
    const i1 = Math.min(g.size - 1, i0 + 1);
    const j1 = Math.min(g.size - 1, j0 + 1);
    const fu = u - i0;
    const fv = v - j0;

    const row0 = j0 * g.size;
    const row1 = j1 * g.size;
    const h00 = g.ys[row0 + i0];
    const h10 = g.ys[row0 + i1];
    const h01 = g.ys[row1 + i0];
    const h11 = g.ys[row1 + i1];

    return (h00 * (1 - fu) + h10 * fu) * (1 - fv) + (h01 * (1 - fu) + h11 * fu) * fv;
  }

  public setMode(mode: TerrainLayerMode, nightMode: boolean): void {
    if (!this.material) return;
    if (mode === 'satellite' && this.satelliteTex) {
      this.material.map = this.satelliteTex;
    } else if (mode === 'slope') {
      this.material.map = this.slopeTex;
    } else {
      this.material.map = this.winterTex;
    }
    if (nightMode && mode !== 'slope') {
      this.material.color.setHex(0x64748b);
      this.material.roughness = 0.92;
    } else {
      this.material.color.setHex(0xffffff);
      this.material.roughness = mode === 'slope' ? 0.94 : 0.88;
    }
    this.material.needsUpdate = true;
  }

  private clearCurrent(): void {
    this.group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        (obj as THREE.Mesh).geometry?.dispose();
      }
    });
    this.group.clear();
    this.material?.dispose();
    this.winterTex?.dispose();
    this.slopeTex?.dispose();
    this.satelliteTex?.dispose();
    this.mesh = null;
    this.material = null;
    this.winterTex = null;
    this.slopeTex = null;
    this.satelliteTex = null;
    this.heightGrid = null;
  }

  public dispose(): void {
    this.loadToken++;
    this.clearCurrent();
  }

  public getMesh(): THREE.Mesh | null {
    return this.mesh;
  }
}
