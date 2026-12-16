import * as THREE from 'three';
import type { DaySunSchedule, SolarPosition } from './solar';

function createSunGlowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(255, 255, 245, 1)');
    grad.addColorStop(0.22, 'rgba(255, 238, 170, 0.92)');
    grad.addColorStop(0.5, 'rgba(253, 186, 116, 0.36)');
    grad.addColorStop(1, 'rgba(253, 186, 116, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Renders the 3D celestial sun orb + soft radial halo sprite and optional dashed
 * daily sun-path trajectory arc across the alpine sky dome.
 */
export class SunLayer {
  public readonly group = new THREE.Group();

  private glowTex: THREE.CanvasTexture;
  private sunSprite: THREE.Sprite;
  private sunCore: THREE.Mesh;
  private arcLine: THREE.Line | null = null;
  private domeRadius = 5200;

  constructor() {
    this.group.name = 'SunLayer';

    this.glowTex = createSunGlowTexture();
    const spriteMat = new THREE.SpriteMaterial({
      map: this.glowTex,
      color: 0xfff3c4,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    });
    this.sunSprite = new THREE.Sprite(spriteMat);
    this.sunSprite.scale.set(920, 920, 1);
    this.sunSprite.renderOrder = 2;

    const coreGeo = new THREE.SphereGeometry(110, 18, 18);
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xfffbeb,
      fog: false,
      toneMapped: false,
    });
    this.sunCore = new THREE.Mesh(coreGeo, coreMat);
    this.sunCore.renderOrder = 3;

    this.group.add(this.sunCore, this.sunSprite);
    this.group.visible = false;
  }

  public setSchedule(schedule: DaySunSchedule, resortRadiusM: number): void {
    this.domeRadius = Math.max(3800, resortRadiusM * 2.15);
    this.clearArc();

    if (schedule.arcDirs.length < 2) return;
    const pts = schedule.arcDirs.map(
      ([dx, dy, dz]) =>
        new THREE.Vector3(
          dx * (this.domeRadius * 1.03),
          Math.max(0, dy) * (this.domeRadius * 1.03) + 120,
          dz * (this.domeRadius * 1.03)
        )
    );
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineDashedMaterial({
      color: 0xfef08a,
      dashSize: 120,
      gapSize: 90,
      transparent: true,
      opacity: 0.72,
      fog: false,
      toneMapped: false,
    });
    const line = new THREE.Line(geo, mat);
    line.computeLineDistances();
    line.renderOrder = 1;
    this.arcLine = line;
    this.group.add(line);
  }

  public update(params: {
    visible: boolean;
    showArc: boolean;
    solar: SolarPosition;
    cloudCoverPct: number | null;
  }): void {
    const { visible, showArc, solar, cloudCoverPct } = params;
    this.group.visible = visible;
    if (!visible) return;

    if (this.arcLine) {
      this.arcLine.visible = showArc;
    }

    const [dx, dy, dz] = solar.sunDir;
    const aboveHorizon = solar.altitudeDeg > -1.5;
    this.sunCore.visible = aboveHorizon;
    this.sunSprite.visible = aboveHorizon;

    if (!aboveHorizon) return;

    const px = dx * this.domeRadius;
    const py = dy * this.domeRadius + 120;
    const pz = dz * this.domeRadius;
    this.sunCore.position.set(px, py, pz);
    this.sunSprite.position.set(px, py, pz);

    // Warm golden tint near sunrise/sunset, crisp luminous sun-white at higher angles
    const warmth = Math.max(0, Math.min(1, 1 - solar.altitudeDeg / 18));
    const coreMat = this.sunCore.material as THREE.MeshBasicMaterial;
    const spriteMat = this.sunSprite.material as THREE.SpriteMaterial;

    coreMat.color.setRGB(1.0, 0.99 - warmth * 0.28, 0.92 - warmth * 0.52);
    spriteMat.color.setRGB(1.0, 0.94 - warmth * 0.3, 0.78 - warmth * 0.45);

    const cloudFactor = cloudCoverPct !== null ? Math.max(0.28, 1 - (cloudCoverPct / 100) * 0.68) : 1;
    spriteMat.opacity = 0.95 * cloudFactor;
    const haloScale = (860 + warmth * 260) * (0.85 + 0.15 * cloudFactor);
    this.sunSprite.scale.set(haloScale, haloScale, 1);
  }

  private clearArc(): void {
    if (this.arcLine) {
      this.arcLine.geometry.dispose();
      (this.arcLine.material as THREE.Material).dispose();
      this.group.remove(this.arcLine);
      this.arcLine = null;
    }
  }

  public dispose(): void {
    this.clearArc();
    this.sunCore.geometry.dispose();
    (this.sunCore.material as THREE.Material).dispose();
    (this.sunSprite.material as THREE.Material).dispose();
    this.glowTex.dispose();
    this.group.clear();
  }
}
