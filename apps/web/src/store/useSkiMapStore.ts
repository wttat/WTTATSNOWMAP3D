import { create } from 'zustand';
import type { ResortWeatherData } from '../bridge/weather';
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

function getDefaultSolarDateIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getInitialSolarHour(): number {
  const d = new Date();
  const h = d.getHours() + d.getMinutes() / 60;
  // Default to lively midday skiing sun if user opens at night, or real time during daylight
  return h >= 7.5 && h <= 17.5 ? Number(h.toFixed(2)) : 11.5;
}

interface SkiMapState {
  manifest: ManifestData | null;
  currentResortId: ResortId;
  reloadNonce: number;
  resortData: ResortData | null;
  resortWeather: ResortWeatherData | null;
  loading: boolean;
  loadProgress: LoadProgressState;
  error: string | null;

  trailColorMode: TrailColorMode;
  terrainLayerMode: TerrainLayerMode;
  nightMode: boolean;
  animateLifts: boolean;
  showLabels: boolean;
  difficultyFilter: DifficultyFilter;

  sunMode: boolean;
  sunPanelOpen: boolean;
  sunDateIso: string;
  sunHour: number;
  sunPlaying: boolean;

  selectedRunId: string | null;
  selectedLiftId: string | null;
  selectedGladeId: string | null;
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
  setResortWeather: (weather: ResortWeatherData | null) => void;
  setResortError: (err: string) => void;

  setTrailColorMode: (mode: TrailColorMode) => void;
  setTerrainLayerMode: (mode: TerrainLayerMode) => void;
  toggleNightMode: () => void;
  toggleAnimateLifts: () => void;
  toggleShowLabels: () => void;
  setDifficultyFilter: (filter: DifficultyFilter) => void;

  toggleSunPanel: () => void;
  setSunPanelOpen: (open: boolean) => void;
  setSunMode: (enabled: boolean) => void;
  setSunDateIso: (dateIso: string) => void;
  setSunHour: (hour: number) => void;
  setSunPlaying: (playing: boolean) => void;

  selectRun: (runId: string | null) => void;
  selectLift: (liftId: string | null) => void;
  selectGlade: (gladeId: string | null) => void;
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
  resortWeather: null,
  loading: true,
  loadProgress: { percent: 0, stage: '准备加载雪场数据…', loadedBytes: 0, totalBytes: 0 },
  error: null,

  trailColorMode: 'difficulty',
  terrainLayerMode: 'winter',
  nightMode: false,
  animateLifts: true,
  showLabels: true,
  difficultyFilter: 'all',

  sunMode: false,
  sunPanelOpen: false,
  sunDateIso: getDefaultSolarDateIso(),
  sunHour: getInitialSolarHour(),
  sunPlaying: false,

  selectedRunId: null,
  selectedLiftId: null,
  selectedGladeId: null,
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
      resortWeather: null,
      loading: true,
      loadProgress: { percent: 0, stage: '准备加载雪场数据…', loadedBytes: 0, totalBytes: 0 },
      error: null,
      selectedRunId: null,
      selectedLiftId: null,
      selectedGladeId: null,
      profileCursorIndex: null,
      difficultyFilter: 'all',
      nightMode: false,
      sunPlaying: false,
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
  setResortWeather: (resortWeather) => set({ resortWeather }),
  setResortError: (error) => set({ loading: false, error }),

  setTrailColorMode: (trailColorMode) => set({ trailColorMode }),
  setTerrainLayerMode: (terrainLayerMode) => set({ terrainLayerMode }),
  toggleNightMode: () =>
    set((s) => ({
      nightMode: !s.nightMode,
      sunMode: !s.nightMode ? false : s.sunMode,
      sunPanelOpen: !s.nightMode ? false : s.sunPanelOpen,
      sunPlaying: false,
    })),
  toggleAnimateLifts: () => set((s) => ({ animateLifts: !s.animateLifts })),
  toggleShowLabels: () => set((s) => ({ showLabels: !s.showLabels })),
  setDifficultyFilter: (difficultyFilter) =>
    set({ difficultyFilter, selectedRunId: null, selectedLiftId: null, selectedGladeId: null, profileCursorIndex: null }),

  toggleSunPanel: () =>
    set((s) => {
      const nextOpen = !s.sunPanelOpen;
      return {
        sunPanelOpen: nextOpen,
        sunMode: nextOpen ? true : false,
        sunPlaying: false,
        nightMode: nextOpen ? false : s.nightMode,
        selectedRunId: nextOpen ? null : s.selectedRunId,
        selectedLiftId: nextOpen ? null : s.selectedLiftId,
        selectedGladeId: nextOpen ? null : s.selectedGladeId,
      };
    }),
  setSunPanelOpen: (sunPanelOpen) =>
    set((s) => ({
      sunPanelOpen,
      sunMode: sunPanelOpen ? true : s.sunMode,
      sunPlaying: sunPanelOpen ? s.sunPlaying : false,
    })),
  setSunMode: (sunMode) =>
    set((s) => ({
      sunMode,
      sunPanelOpen: sunMode ? s.sunPanelOpen : false,
      sunPlaying: sunMode ? s.sunPlaying : false,
    })),
  setSunDateIso: (sunDateIso) => set({ sunDateIso }),
  setSunHour: (sunHour) => set({ sunHour }),
  setSunPlaying: (sunPlaying) => set({ sunPlaying }),

  selectRun: (runId) =>
    set({
      selectedRunId: runId,
      selectedLiftId: null,
      selectedGladeId: null,
      profileCursorIndex: null,
      directoryOpen: false,
    }),
  selectLift: (liftId) =>
    set({
      selectedLiftId: liftId,
      selectedRunId: null,
      selectedGladeId: null,
      profileCursorIndex: null,
      directoryOpen: false,
    }),
  selectGlade: (gladeId) =>
    set({
      selectedGladeId: gladeId,
      selectedRunId: null,
      selectedLiftId: null,
      profileCursorIndex: null,
      directoryOpen: false,
    }),
  clearSelection: () =>
    set({ selectedRunId: null, selectedLiftId: null, selectedGladeId: null, profileCursorIndex: null }),
  setProfileCursorIndex: (profileCursorIndex) => set({ profileCursorIndex }),

  triggerCameraPreset: (preset) =>
    set((s) => ({ activeCameraPreset: preset, cameraPresetNonce: s.cameraPresetNonce + 1 })),
  setDirectoryOpen: (directoryOpen) => set({ directoryOpen }),
  setInfoOpen: (infoOpen) => set({ infoOpen }),
  markResortCached: (resortId, cached) =>
    set((s) => ({ cachedResorts: { ...s.cachedResorts, [resortId]: cached } })),
  setGps: (gps) => set({ gps }),
}));
