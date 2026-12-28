import type { TerrainHeightGrid } from './terrainDrape';
import type { TerrainHeightSampler } from './TrailLayer';

let activeSampler: TerrainHeightSampler = (_x, _z, fallbackY) => fallbackY;
let activeGrid: TerrainHeightGrid | null = null;

export function setActiveTerrainSampler(sampler: TerrainHeightSampler, grid: TerrainHeightGrid | null = null): void {
  activeSampler = sampler;
  activeGrid = grid;
}

export function sampleActiveTerrainHeight(x: number, z: number, fallbackY: number): number {
  return activeSampler(x, z, fallbackY);
}

/** Height grid of the terrain currently drawn (scene heights), or null before a resort has loaded. */
export function getActiveTerrainGrid(): TerrainHeightGrid | null {
  return activeGrid;
}
