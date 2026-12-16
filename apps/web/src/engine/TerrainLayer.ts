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
      }
    });

    this.group.add(gltf.scene);
    return true;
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
  }

  public dispose(): void {
    this.loadToken++;
    this.clearCurrent();
  }

  public getMesh(): THREE.Mesh | null {
    return this.mesh;
  }
}
