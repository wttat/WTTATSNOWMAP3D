const INTERNATIONAL_RESORT_IDS = [
  'snoqualmie',
  'stevens-pass',
  'crystal-mountain',
  'mt-baker',
  'whistler-blackcomb',
] as const;

const RESORT_IDS = [
  'wanlong',
  'genting',
  'thaiwoo',
  'fulong',
  'xueruyi',
  'jinshanling',
  'beidahu',
  'songhuahu',
  'changbaishan',
  'jikepulin',
  'koktokay',
  'jiangjunshan',
  'silkroad',
  ...INTERNATIONAL_RESORT_IDS,
] as const;

export type ResortId = (typeof RESORT_IDS)[number];

export function isResortId(value: unknown): value is ResortId {
  return RESORT_IDS.some((id) => id === value);
}

export function isInternationalResort(id: ResortId): boolean {
  return INTERNATIONAL_RESORT_IDS.some((resortId) => resortId === id);
}

export type DifficultyLevel = 'novice' | 'easy' | 'intermediate' | 'advanced' | 'expert';

export type RunGrooming = 'classic' | 'ungroomed' | 'backcountry' | 'mogul';

export type LiftType = 'gondola' | 'chair_lift' | 'mixed_lift' | 'magic_carpet' | string;

export type TrailColorMode = 'difficulty' | 'slope';
export type TerrainLayerMode = 'winter' | 'satellite' | 'slope';
export type CameraPreset = 'overview' | 'summit' | 'topDown';
export type DifficultyFilter = 'all' | 'beginner' | 'intermediate' | 'advanced' | 'expert' | 'lit';

export interface ManifestResortEntry {
  id: ResortId;
  nameZh: string;
  nameEn: string;
  tagline: string;
  minElevM: number;
  maxElevM: number;
  verticalDropM: number;
  runCount: number;
  totalRunLengthKm: number;
  liftCount: number;
  aerialLiftCount: number;
  nightSkiing: boolean;
  /** Convex hull of the runs and lifts as [lat, lng] pairs; missing in manifests built before it existed */
  footprint?: [number, number][];
  bundleBytes: number;
  files: Record<string, { bytes: number; sha256: string }>;
}

export interface ManifestData {
  schemaVersion: string;
  builtAt: string;
  attribution: string;
  resorts: ManifestResortEntry[];
}

export interface CameraPose {
  position: [number, number, number];
  target: [number, number, number];
}

export interface ResortProjection {
  utmZone: number;
  originE: number;
  originN: number;
  baseElevM: number;
  verticalExaggeration: number;
  centerLat: number;
  centerLng: number;
}

/** [x, y, z, elevM, slopeDeg, cumDist3dM] */
export type RunPoint = [number, number, number, number, number, number];

/** [distM, elevM, slopeDeg, x, y, z] */
export type ProfilePoint = [number, number, number, number, number, number];

export interface RunSegment {
  difficulty: DifficultyLevel;
  points: RunPoint[];
}

export interface RunMetrics {
  length3dM: number;
  horizLengthM: number;
  verticalDropM: number;
  maxElevM: number;
  minElevM: number;
  avgSlopeDeg: number;
  avgSlopePct: number;
  maxSlopeDeg: number;
  maxSlopePct: number;
  avgWidthM?: number;
}

export interface WidthAttribution {
  source: string;
  date: string;
  url?: string;
}

export interface OfficialRunSpecs {
  lengthM: number;
  maxSlopeDeg: number;
  verticalDropM: number;
  difficulty: DifficultyLevel;
  mapCoverageIncomplete?: boolean;
}

export interface OfficialRunAttribution {
  metrics: { source: string; url: string; publishedAt: string; checkedAt: string };
  difficulty: { source: string; checkedAt: string };
}

export interface SkiRun {
  id: string;
  code: string;
  nameZh: string;
  nameEn: string;
  difficulty: DifficultyLevel;
  difficultyCn: string;
  isLit: boolean;
  grooming?: RunGrooming;
  isPark?: boolean;
  isConnection?: boolean;
  metrics: RunMetrics;
  officialSpecs?: OfficialRunSpecs;
  servedByLiftIds: string[];
  segments: RunSegment[];
  profile: ProfilePoint[];
}

export interface LiftStation {
  pos: [number, number, number];
  elevM: number;
  dir: [number, number];
  name?: string;
  entry?: boolean;
  exit?: boolean;
}

export interface LiftMidStation {
  pos: [number, number, number];
  elevM: number;
  name?: string;
  entry?: boolean;
  exit?: boolean;
}

export interface ResortSpot {
  id: string;
  kind: 'halfpipe';
  nameZh: string;
  pos: [number, number, number];
  elevM: number;
}

export interface GladeZone {
  id: string;
  nameZh: string;
  nameEn: string;
  difficulty: DifficultyLevel;
  difficultyCn: string;
  areaHa: number;
  minElevM: number;
  maxElevM: number;
  avgSlopeDeg: number;
  maxSlopeDeg: number;
  forestCanopyPct: number;
  adjacentRuns: string[];
  entryHint: string;
  servedByLiftIds: string[];
  centroid: [number, number, number];
  polygon: [number, number, number][];
}

export interface LiftPylon {
  pos: [number, number, number];
  heightM: number;
  dir: [number, number];
}

export interface LiftMetrics {
  length3dM: number;
  verticalRiseM: number;
  minElevM: number;
  maxElevM: number;
  avgSlopeDeg: number;
}

/** OSM lifecycle of a lift that is not running (absent on operating lifts). */
export type LiftStatus = 'proposed' | 'planned' | 'construction' | 'disused' | 'abandoned';

export interface SkiLift {
  id: string;
  nameZh: string;
  nameEn: string;
  type: LiftType;
  /** Set when OSM marks the lift as not operating: drawn dashed, not counted, serves no runs. */
  status?: LiftStatus;
  occupancy: number | null;
  hasBubble: boolean;
  isHeated: boolean;
  metrics: LiftMetrics;
  servesRunIds: string[];
  bottomStation: LiftStation;
  topStation: LiftStation;
  midStations?: LiftMidStation[];
  pylons: LiftPylon[];
  cableUp: [number, number, number][];
  cableDown: [number, number, number][];
}

export interface ResortData {
  id: ResortId;
  nameZh: string;
  nameEn: string;
  tagline: string;
  region: string;
  timeZone?: string;
  /** Elevation of the "山脚" forecast when the lowest run point is not a sensible base. */
  weatherBaseElevM?: number;
  spots?: ResortSpot[];
  gladeZones?: GladeZone[];
  version: string;
  bounds: {
    minElevM: number;
    maxElevM: number;
    verticalDropM: number;
    widthM: number;
    depthM: number;
    radiusM: number;
  };
  projection: ResortProjection;
  cameras: {
    overview: CameraPose;
    summit: CameraPose;
    topDown: CameraPose;
  };
  summary: {
    runCount: number;
    totalRunLengthKm: number;
    liftCount: number;
    aerialLiftCount: number;
    nightSkiing: boolean;
    litRunCount: number;
  };
  runs: SkiRun[];
  lifts: SkiLift[];
  widthAttribution?: WidthAttribution;
  officialRunAttribution?: OfficialRunAttribution;
}

export interface GpsPositionState {
  /** stale: the signal was lost; the last position stays on the map until a new fix arrives */
  status: 'idle' | 'locating' | 'active' | 'stale' | 'out_of_bounds' | 'error';
  lat?: number;
  lng?: number;
  altitude?: number | null;
  accuracy?: number;
  localPos?: [number, number, number];
  matchedKind?: 'run' | 'lift' | 'nearby' | 'off_piste';
  matchedId?: string;
  matchedName?: string;
  matchedSlopeDeg?: number;
  distanceM?: number;
  centerNonce?: number;
  message?: string;
}

export interface ProjectedLabel {
  id: string;
  kind: 'run' | 'lift' | 'peak';
  text: string;
  subtext?: string;
  badgeColor: string;
  x: number;
  y: number;
  priority: number;
  selected: boolean;
}
