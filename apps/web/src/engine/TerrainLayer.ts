import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { TerrainLayerMode } from '../types/resort';

export class TerrainLayer {
  public readonly group = new THREE.Group();
  private mesh: THREE.Mesh | null = null;
  private material: THREE.MeshStandardMaterial | null = null;
  private winterTex: THREE.Texture | null = null;
  private slopeTex: THREE.Texture | null = null;
  private loader = new GLTFLoader();
  private texLoader = new THREE.TextureLoader();

  constructor() {
    this.group.name = 'TerrainLayer';
  }

  public async load(
    glbUrl: string,
    albedoUrl: string,
    slopeUrl: string,
    maxAnisotropy: number
  ): Promise<void> {
    this.dispose();

    const [gltf, winterTex, slopeTex] = await Promise.all([
      this.loader.loadAsync(glbUrl),
      this.texLoader.loadAsync(albedoUrl),
      this.texLoader.loadAsync(slopeUrl),
    ]);

    const aniso = Math.min(4, maxAnisotropy);
    for (const tex of [winterTex, slopeTex]) {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.flipY = false; // glTF UV v=0 is North (top row of texture)
      tex.anisotropy = aniso;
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
      }
    });

    this.group.add(gltf.scene);
  }

  public setMode(mode: TerrainLayerMode, nightMode: boolean): void {
    if (!this.material) return;
    this.material.map = mode === 'slope' ? this.slopeTex : this.winterTex;
    if (nightMode && mode === 'winter') {
      this.material.color.setHex(0x64748b);
      this.material.roughness = 0.92;
    } else {
      this.material.color.setHex(0xffffff);
      this.material.roughness = mode === 'slope' ? 0.94 : 0.86;
    }
    this.material.needsUpdate = true;
  }

  public dispose(): void {
    this.group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        (obj as THREE.Mesh).geometry?.dispose();
      }
    });
    this.group.clear();
    this.material?.dispose();
    this.winterTex?.dispose();
    this.slopeTex?.dispose();
    this.mesh = null;
    this.material = null;
    this.winterTex = null;
    this.slopeTex = null;
  }

  public getMesh(): THREE.Mesh | null {
    return this.mesh;
  }
}
