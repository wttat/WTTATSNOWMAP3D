import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { fetchBufferWithProgress } from '../bridge/assetLoader';
import type { TerrainLayerMode } from '../types/resort';
import type { TerrainHeightGrid } from './terrainDrape';

export class TerrainLayer {
  public readonly group = new THREE.Group();
  private mesh: THREE.Mesh | null = null;
  private material: THREE.MeshStandardMaterial | null = null;
  private winterTex: THREE.Texture | null = null;
  private slopeTex: THREE.Texture | null = null;
  private satelliteTex: THREE.Texture | null = null;
  private satelliteUrl: string | null = null;
  private satelliteLoading = false;
  private activeMode: TerrainLayerMode = 'winter';
  private activeNight = false;
  private maxAnisotropy = 4;
  private heightGrid: TerrainHeightGrid | null = null;
  private loadToken = 0;
  private loader = new GLTFLoader();
  private texLoader = new THREE.TextureLoader();

  constructor() {
    this.group.name = 'TerrainLayer';
  }

  private async loadTextureWithProgress(
    url: string,
    expectedBytes: number,
    onBytes?: (loaded: number, total: number) => void,
    signal?: AbortSignal
  ): Promise<THREE.Texture> {
    if (!onBytes) {
      return this.texLoader.loadAsync(url);
    }
    const buf = await fetchBufferWithProgress(url, expectedBytes, onBytes, signal);
    const blob = new Blob([buf], { type: 'image/webp' });
    const objUrl = URL.createObjectURL(blob);
    try {
      return await this.texLoader.loadAsync(objUrl);
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  }

  public async load(
    glbUrl: string,
    albedoUrl: string,
    slopeUrl: string,
    satelliteUrl: string | null,
    maxAnisotropy: number,
    expectedSizes?: Record<string, number>,
    onFileProgress?: (fileKey: string, loaded: number, total: number) => void,
    signal?: AbortSignal
  ): Promise<boolean> {
    const token = ++this.loadToken;

    const loadGlb = async () => {
      if (!onFileProgress) {
        return this.loader.loadAsync(glbUrl);
      }
      const buf = await fetchBufferWithProgress(
        glbUrl,
        expectedSizes?.['terrain.glb'] ?? 2_150_000,
        (l, t) => onFileProgress('terrain.glb', l, t),
        signal
      );
      return this.loader.parseAsync(buf, '');
    };

    // Everything is downloaded before the current terrain is touched, so a failed or cancelled
    // load leaves the resort on screen as it was
    const [gltf, winterTex, slopeTex] = await Promise.all([
      loadGlb(),
      this.loadTextureWithProgress(
        albedoUrl,
        expectedSizes?.['albedo.webp'] ?? 60_000,
        onFileProgress ? (l, t) => onFileProgress('albedo.webp', l, t) : undefined,
        signal
      ),
      this.loadTextureWithProgress(
        slopeUrl,
        expectedSizes?.['slope.webp'] ?? 230_000,
        onFileProgress ? (l, t) => onFileProgress('slope.webp', l, t) : undefined,
        signal
      ),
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
      return false;
    }

    this.clearCurrent();

    this.maxAnisotropy = Math.min(4, maxAnisotropy);
    this.satelliteUrl = satelliteUrl;
    for (const tex of [winterTex, slopeTex]) {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.flipY = false; // glTF UV v=0 is North (top row of texture)
      tex.anisotropy = this.maxAnisotropy;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
    }

    this.winterTex = winterTex;
    this.slopeTex = slopeTex;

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
   * Extract the regular top-surface heightfield (N x N, e.g. 193x193 or 251x251)
   * directly from terrain.glb for height sampling and exact triangle draping.
   * Total vertices with 4-edge pedestal skirt = N*N + 8*N = (N + 4)^2 - 16.
   */
  private extractHeightGrid(geometry: THREE.BufferGeometry): void {
    const pos = geometry.getAttribute('position');
    if (!pos) {
      this.heightGrid = null;
      return;
    }
    const inferredN = Math.round(Math.sqrt(pos.count + 16)) - 4;
    const gridN =
      inferredN >= 32 && inferredN * inferredN + 8 * inferredN === pos.count ? inferredN : 193;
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

  public get trailHeightGrid(): TerrainHeightGrid {
    if (!this.heightGrid) throw new Error('雪场地形缺少雪道绘制所需的高程网格');
    return this.heightGrid;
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
    this.activeMode = mode;
    this.activeNight = nightMode;
    if (!this.material) return;
    let map = this.winterTex;
    if (mode === 'satellite') {
      if (this.satelliteTex) {
        map = this.satelliteTex;
      } else {
        this.ensureSatelliteTextureLoaded();
      }
    } else if (mode === 'slope') {
      map = this.slopeTex;
    }
    // Colour and roughness are uniforms; only swapping the texture asks for a new shader program
    if (this.material.map !== map) {
      this.material.map = map;
      this.material.needsUpdate = true;
    }
    if (nightMode && mode !== 'slope') {
      this.material.color.setHex(0x64748b);
      this.material.roughness = 0.92;
    } else {
      this.material.color.setHex(0xffffff);
      this.material.roughness = mode === 'slope' ? 0.94 : 0.88;
    }
  }

  /**
   * Lazy-load 4096x4096 satellite.webp on demand when user switches to '实景' mode
   * so default '雪山' initial loads stay lightweight and instant on mobile networks.
   */
  private ensureSatelliteTextureLoaded(): void {
    if (this.satelliteTex || this.satelliteLoading || !this.satelliteUrl) return;
    const url = this.satelliteUrl;
    const token = this.loadToken;
    this.satelliteLoading = true;

    this.texLoader
      .loadAsync(url)
      .then((tex) => {
        if (token !== this.loadToken || !this.material) {
          tex.dispose();
          return;
        }
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.flipY = false;
        tex.anisotropy = this.maxAnisotropy;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        this.satelliteTex = tex;
        this.satelliteLoading = false;
        if (this.activeMode === 'satellite') {
          this.setMode('satellite', this.activeNight);
        }
      })
      .catch(() => {
        if (token === this.loadToken) {
          this.satelliteLoading = false;
        }
      });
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
    this.satelliteUrl = null;
    this.satelliteLoading = false;
    this.heightGrid = null;
  }

  public dispose(): void {
    this.loadToken++;
    this.clearCurrent();
  }

  public setShadowsEnabled(enabled: boolean): void {
    if (!this.mesh) return;
    this.mesh.castShadow = enabled;
    this.mesh.receiveShadow = enabled;
  }

  public getMesh(): THREE.Mesh | null {
    return this.mesh;
  }
}
