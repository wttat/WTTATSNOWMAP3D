import { create } from 'zustand';
import type {
  CameraPreset,
  DifficultyFilter,
  GpsPositionState,
  ManifestData,
  ResortData,
  ResortId,
  TerrainLayerMode,
  TrailColorMode,
} from '../types/resort';

export interface LoadProgressState {
  percent: number;
  stage: string;
  loadedBytes: number;
  totalBytes: number;
}

interface SkiMapState {
  manifest: ManifestData | null;
  currentResortId: ResortId;
  reloadNonce: number;
  resortData: ResortData | null;
  loading: boolean;
  loadProgress: LoadProgressState;
  error: string | null;

  trailColorMode: TrailColorMode;
  terrainLayerMode: TerrainLayerMode;
  nightMode: boolean;
  animateLifts: boolean;
  showLabels: boolean;
  difficultyFilter: DifficultyFilter;

  selectedRunId: string | null;
  selectedLiftId: string | null;
  profileCursorIndex: number | null;

  cameraPresetNonce: number;
  activeCameraPreset: CameraPreset;

  directoryOpen: boolean;
  infoOpen: boolean;
  cachedResorts: Record<string, boolean>;
  gps: GpsPositionState;

  setManifest: (manifest: ManifestData) => void;
  setResortLoading: (resortId: ResortId) => void;
  setLoadProgress: (progress: LoadProgressState) => void;
  setResortLoaded: (data: ResortData) => void;
  setResortError: (err: string) => void;

  setTrailColorMode: (mode: TrailColorMode) => void;
  setTerrainLayerMode: (mode: TerrainLayerMode) => void;
  toggleNightMode: () => void;
  toggleAnimateLifts: () => void;
  toggleShowLabels: () => void;
  setDifficultyFilter: (filter: DifficultyFilter) => void;

  selectRun: (runId: string | null) => void;
  selectLift: (liftId: string | null) => void;
  clearSelection: () => void;
  setProfileCursorIndex: (idx: number | null) => void;

  triggerCameraPreset: (preset: CameraPreset) => void;
  setDirectoryOpen: (open: boolean) => void;
  setInfoOpen: (open: boolean) => void;
  markResortCached: (resortId: ResortId, cached: boolean) => void;
  setGps: (gps: GpsPositionState) => void;
}

export const useSkiMapStore = create<SkiMapState>((set) => ({
  manifest: null,
  currentResortId: 'wanlong',
  reloadNonce: 0,
  resortData: null,
  loading: true,
  loadProgress: { percent: 0, stage: '准备加载雪场数据…', loadedBytes: 0, totalBytes: 0 },
  error: null,

  trailColorMode: 'difficulty',
  terrainLayerMode: 'winter',
  nightMode: false,
  animateLifts: true,
  showLabels: true,
  difficultyFilter: 'all',

  selectedRunId: null,
  selectedLiftId: null,
  profileCursorIndex: null,

  cameraPresetNonce: 0,
  activeCameraPreset: 'overview',

  directoryOpen: false,
  infoOpen: false,
  cachedResorts: {},
  gps: { status: 'idle' },

  setManifest: (manifest) => set({ manifest }),
  setResortLoading: (resortId) =>
    set((s) => ({
      currentResortId: resortId,
      reloadNonce: s.reloadNonce + 1,
      loading: true,
      loadProgress: { percent: 0, stage: '准备加载雪场数据…', loadedBytes: 0, totalBytes: 0 },
      error: null,
      selectedRunId: null,
      selectedLiftId: null,
      profileCursorIndex: null,
      difficultyFilter: 'all',
      nightMode: false,
      gps: { status: 'idle' },
    })),
  setLoadProgress: (loadProgress) => set({ loadProgress }),
  setResortLoaded: (data) =>
    set({
      resortData: data,
      currentResortId: data.id,
      loading: false,
      loadProgress: { percent: 100, stage: '加载完成', loadedBytes: 0, totalBytes: 0 },
      error: null,
      activeCameraPreset: 'overview',
    }),
  setResortError: (error) => set({ loading: false, error }),

  setTrailColorMode: (trailColorMode) => set({ trailColorMode }),
  setTerrainLayerMode: (terrainLayerMode) => set({ terrainLayerMode }),
  toggleNightMode: () => set((s) => ({ nightMode: !s.nightMode })),
  toggleAnimateLifts: () => set((s) => ({ animateLifts: !s.animateLifts })),
  toggleShowLabels: () => set((s) => ({ showLabels: !s.showLabels })),
  setDifficultyFilter: (difficultyFilter) =>
    set({ difficultyFilter, selectedRunId: null, selectedLiftId: null, profileCursorIndex: null }),

  selectRun: (runId) =>
    set({
      selectedRunId: runId,
      selectedLiftId: null,
      profileCursorIndex: null,
      directoryOpen: false,
    }),
  selectLift: (liftId) =>
    set({
      selectedLiftId: liftId,
      selectedRunId: null,
      profileCursorIndex: null,
      directoryOpen: false,
    }),
  clearSelection: () =>
    set({ selectedRunId: null, selectedLiftId: null, profileCursorIndex: null }),
  setProfileCursorIndex: (profileCursorIndex) => set({ profileCursorIndex }),

  triggerCameraPreset: (preset) =>
    set((s) => ({ activeCameraPreset: preset, cameraPresetNonce: s.cameraPresetNonce + 1 })),
  setDirectoryOpen: (directoryOpen) => set({ directoryOpen }),
  setInfoOpen: (infoOpen) => set({ infoOpen }),
  markResortCached: (resortId, cached) =>
    set((s) => ({ cachedResorts: { ...s.cachedResorts, [resortId]: cached } })),
  setGps: (gps) => set({ gps }),
}));
