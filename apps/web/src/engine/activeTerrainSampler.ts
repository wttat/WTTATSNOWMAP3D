import type { TerrainHeightSampler } from './TrailLayer';

let activeSampler: TerrainHeightSampler = (_x, _z, fallbackY) => fallbackY;

export function setActiveTerrainSampler(sampler: TerrainHeightSampler): void {
  activeSampler = sampler;
}

export function sampleActiveTerrainHeight(x: number, z: number, fallbackY: number): number {
  return activeSampler(x, z, fallbackY);
}
