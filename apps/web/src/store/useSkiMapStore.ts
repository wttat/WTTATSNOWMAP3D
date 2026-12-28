import { create } from 'zustand';
import type { ResortWeatherData } from '../bridge/weather';
import { DEFAULT_RESORT_TIME_ZONE, getResortLocalTime } from '../resortTime';
import { isResortId } from '../types/resort';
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

const DEFAULT_RESORT_ID: ResortId = 'wanlong';
const LAST_RESORT_KEY = 'wttatsnowmap3d_last_resort';

function getInitialResortId(): ResortId {
  if (typeof window !== 'undefined') {
    try {
      const savedId = window.localStorage.getItem(LAST_RESORT_KEY);
      if (isResortId(savedId)) return savedId;
      if (savedId !== null) console.warn('忽略无效的上次雪场记录');
    } catch (error) {
      console.warn('无法读取上次打开的雪场', error);
    }
  }
  return DEFAULT_RESORT_ID;
}

function rememberResortId(resortId: ResortId): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LAST_RESORT_KEY, resortId);
  } catch (error) {
    console.warn('无法记住上次打开的雪场', error);
  }
}

export interface LoadProgressState {
  percent: number;
  stage: string;
  loadedBytes: number;
  totalBytes: number;
}

/** A short message shown on top of the map, such as why a resort did not open. */
export interface AppNotice {
  text: string;
  tone: 'info' | 'warn';
  nonce: number;
}

/** The resort whose load failed while another resort stayed on screen. */
export interface LoadFailure {
  resortId: ResortId;
  nonce: number;
}

let noticeSeq = 0;
let failureSeq = 0;

const LOADED_PROGRESS: LoadProgressState = { percent: 100, stage: '加载完成', loadedBytes: 0, totalBytes: 0 };

function getInitialSolarTime(timeZone?: string) {
  const { dateIso, hour } = getResortLocalTime(new Date(), timeZone);
  // Default to lively midday skiing sun if user opens at night, or real time during daylight
  return {
    sunDateIso: dateIso,
    sunHour: hour >= 7.5 && hour <= 17.5 ? Number(hour.toFixed(2)) : 11.5,
  };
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
  /** Resorts whose files, including satellite.webp, are all cached */
  cachedResorts: Record<string, boolean>;
  /** Resorts that open without a network: their required files are cached */
  offlineResorts: Record<string, boolean>;
  notice: AppNotice | null;
  loadFailure: LoadFailure | null;
  gps: GpsPositionState;

  setManifest: (manifest: ManifestData) => void;
  setResortLoading: (resortId: ResortId) => void;
  setLoadProgress: (progress: LoadProgressState) => void;
  setResortLoaded: (data: ResortData) => void;
  setResortWeather: (weather: ResortWeatherData | null) => void;
  /** No resort can be shown: the error overlay offers a retry and the resort picker. */
  setResortError: (err: string) => void;
  /**
   * Loading resortId failed while the previous resort is still on screen: go back to it and say why.
   * Ignored when another load has started since.
   */
  revertResortLoad: (resortId: ResortId, notice: string) => void;
  /** Abandons a load in progress and keeps the resort that is still on screen. */
  cancelResortLoad: () => void;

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
  markResortOffline: (resortId: ResortId, offline: boolean) => void;
  /** Adds resorts found in the offline cache; flags set since the scan started are kept. */
  addOfflineResorts: (resortIds: readonly ResortId[]) => void;
  showNotice: (text: string, tone?: AppNotice['tone']) => void;
  dismissNotice: (nonce: number) => void;
  setGps: (gps: GpsPositionState) => void;
}

export const useSkiMapStore = create<SkiMapState>((set) => ({
  manifest: null,
  currentResortId: getInitialResortId(),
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
  ...getInitialSolarTime(),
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
  offlineResorts: {},
  notice: null,
  loadFailure: null,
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
  setResortLoaded: (data) => {
    set((s) => ({
      resortData: data,
      currentResortId: data.id,
      loading: false,
      loadProgress: { percent: 100, stage: '加载完成', loadedBytes: 0, totalBytes: 0 },
      error: null,
      activeCameraPreset: 'overview',
      ...((s.resortData?.timeZone ?? DEFAULT_RESORT_TIME_ZONE) !== (data.timeZone ?? DEFAULT_RESORT_TIME_ZONE)
        ? getInitialSolarTime(data.timeZone)
        : {}),
    }));
    rememberResortId(data.id);
  },
  setResortWeather: (resortWeather) => set({ resortWeather }),
  setResortError: (error) => set({ loading: false, error }),
  revertResortLoad: (resortId, text) =>
    set((s) => {
      if (!s.loading || s.currentResortId !== resortId || !s.resortData || s.resortData.id === resortId) return {};
      return {
        currentResortId: s.resortData.id,
        loading: false,
        error: null,
        loadProgress: LOADED_PROGRESS,
        loadFailure: { resortId, nonce: ++failureSeq },
        notice: { text, tone: 'warn', nonce: ++noticeSeq },
      };
    }),
  cancelResortLoad: () =>
    set((s) => {
      if (!s.loading || !s.resortData) return {};
      return { currentResortId: s.resortData.id, loading: false, error: null, loadProgress: LOADED_PROGRESS };
    }),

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
    set((s) => ({
      selectedRunId: runId,
      selectedLiftId: null,
      selectedGladeId: null,
      profileCursorIndex: null,
      directoryOpen: false,
      // The sun bar and its pause button hide while something is selected
      sunPlaying: runId ? false : s.sunPlaying,
    })),
  selectLift: (liftId) =>
    set((s) => ({
      selectedLiftId: liftId,
      selectedRunId: null,
      selectedGladeId: null,
      profileCursorIndex: null,
      directoryOpen: false,
      // The sun bar and its pause button hide while something is selected
      sunPlaying: liftId ? false : s.sunPlaying,
    })),
  selectGlade: (gladeId) =>
    set((s) => ({
      selectedGladeId: gladeId,
      selectedRunId: null,
      selectedLiftId: null,
      profileCursorIndex: null,
      directoryOpen: false,
      // The sun bar and its pause button hide while something is selected
      sunPlaying: gladeId ? false : s.sunPlaying,
    })),
  clearSelection: () =>
    set({ selectedRunId: null, selectedLiftId: null, selectedGladeId: null, profileCursorIndex: null }),
  setProfileCursorIndex: (profileCursorIndex) => set({ profileCursorIndex }),

  triggerCameraPreset: (preset) =>
    set((s) => ({ activeCameraPreset: preset, cameraPresetNonce: s.cameraPresetNonce + 1 })),
  setDirectoryOpen: (directoryOpen) => set({ directoryOpen }),
  setInfoOpen: (infoOpen) => set({ infoOpen }),
  markResortCached: (resortId, cached) =>
    set((s) => ({ cachedResorts: { ...s.cachedResorts, [resortId]: cached } })),
  markResortOffline: (resortId, offline) =>
    set((s) => ({ offlineResorts: { ...s.offlineResorts, [resortId]: offline } })),
  addOfflineResorts: (resortIds) =>
    set((s) => ({
      offlineResorts: { ...Object.fromEntries(resortIds.map((id) => [id, true])), ...s.offlineResorts },
    })),
  showNotice: (text, tone = 'warn') => set({ notice: { text, tone, nonce: ++noticeSeq } }),
  dismissNotice: (nonce) => set((s) => (s.notice?.nonce === nonce ? { notice: null } : {})),
  setGps: (gps) => set({ gps }),
}));
