import { useEffect, useRef } from 'react';
import {
  Compass,
  Eye,
  EyeOff,
  Flame,
  Info,
  Layers,
  List,
  LocateFixed,
  Moon,
  Sun,
} from 'lucide-react';
import { canOpenResortNow } from '../bridge/assetLoader';
import {
  requestCompassPermissionIfSupported,
  startBrowserGeolocation,
} from '../bridge/geolocation';
import { getResortShortName } from '../resortCatalog';
import { useSkiMapStore } from '../store/useSkiMapStore';
import type { CameraPreset, ResortData, ResortId, TerrainLayerMode } from '../types/resort';

const CAMERA_CYCLE: { id: CameraPreset; label: string }[] = [
  { id: 'overview', label: '全景' },
  { id: 'summit', label: '山顶' },
  { id: 'topDown', label: '俯视' },
];

export function FloatingControls() {
  const stopGeoRef = useRef<(() => void) | null>(null);
  // Set when locating found the user at another resort: locating resumes once that resort opens
  const resumeGpsForRef = useRef<ResortId | null>(null);
  // Bumped on every tap of 定位, so a check that finishes after the user tapped again is dropped
  const gpsTapRef = useRef(0);

  const resortData = useSkiMapStore((s) => s.resortData);
  const trailColorMode = useSkiMapStore((s) => s.trailColorMode);
  const terrainLayerMode = useSkiMapStore((s) => s.terrainLayerMode);
  const nightMode = useSkiMapStore((s) => s.nightMode);
  const sunMode = useSkiMapStore((s) => s.sunMode);
  const showLabels = useSkiMapStore((s) => s.showLabels);
  const activeCameraPreset = useSkiMapStore((s) => s.activeCameraPreset);
  const gps = useSkiMapStore((s) => s.gps);

  const setTrailColorMode = useSkiMapStore((s) => s.setTrailColorMode);
  const setTerrainLayerMode = useSkiMapStore((s) => s.setTerrainLayerMode);
  const toggleNightMode = useSkiMapStore((s) => s.toggleNightMode);
  const toggleSunPanel = useSkiMapStore((s) => s.toggleSunPanel);
  const toggleShowLabels = useSkiMapStore((s) => s.toggleShowLabels);
  const triggerCameraPreset = useSkiMapStore((s) => s.triggerCameraPreset);
  const setDirectoryOpen = useSkiMapStore((s) => s.setDirectoryOpen);
  const setInfoOpen = useSkiMapStore((s) => s.setInfoOpen);
  const setGps = useSkiMapStore((s) => s.setGps);
  const setResortLoading = useSkiMapStore((s) => s.setResortLoading);
  const showNotice = useSkiMapStore((s) => s.showNotice);
  const loadFailure = useSkiMapStore((s) => s.loadFailure);

  const startGps = (data: ResortData, pickNearbyResort: boolean) => {
    stopGeoRef.current?.();
    const tap = gpsTapRef.current;
    stopGeoRef.current = startBrowserGeolocation(
      data,
      (nextState) => setGps(nextState),
      pickNearbyResort
        ? {
            resorts: useSkiMapStore.getState().manifest?.resorts,
            onNearbyResort: (resortId) => {
              // The session has stopped itself; open the resort the user is at and locate there
              stopGeoRef.current = null;
              void openNearbyResort(resortId, data, tap);
            },
          }
        : {}
    );
  };

  // Offline, a resort that was never downloaded cannot open: stay and keep locating here instead
  // of leaving the user on a failed load
  const openNearbyResort = async (target: ResortId, here: ResortData, tap: number) => {
    const canOpen = await canOpenResortNow(target);
    const state = useSkiMapStore.getState();
    if (tap !== gpsTapRef.current || state.loading || state.resortData?.id !== here.id) return;
    if (canOpen) {
      resumeGpsForRef.current = target;
      setResortLoading(target);
      return;
    }
    const targetName = getResortShortName(target, state.manifest);
    showNotice(`你在${targetName}附近，但${targetName}还没离线缓存，现在没网打不开。继续在${getResortShortName(here.id, state.manifest)}定位`);
    startGps(here, false);
  };

  useEffect(() => {
    if (resortData && resumeGpsForRef.current) {
      if (resortData.id === resumeGpsForRef.current) startGps(resortData, false);
      resumeGpsForRef.current = null;
    }
    return () => {
      stopGeoRef.current?.();
      stopGeoRef.current = null;
    };
  }, [resortData?.id]);

  // The resort found by locating did not open and the map went back to the previous one: keep
  // locating there
  useEffect(() => {
    if (!loadFailure || resumeGpsForRef.current !== loadFailure.resortId) return;
    resumeGpsForRef.current = null;
    const data = useSkiMapStore.getState().resortData;
    if (data) startGps(data, false);
  }, [loadFailure]);

  const handleCycleCamera = () => {
    const idx = CAMERA_CYCLE.findIndex((c) => c.id === activeCameraPreset);
    const next = CAMERA_CYCLE[(idx + 1) % CAMERA_CYCLE.length];
    triggerCameraPreset(next.id);
  };

  const handleToggleGps = () => {
    if (!resortData) return;
    gpsTapRef.current += 1;
    if (gps.status === 'locating' || gps.status === 'active' || gps.status === 'stale') {
      stopGeoRef.current?.();
      stopGeoRef.current = null;
      setGps({ status: 'idle' });
      return;
    }
    // Request iOS Safari compass permission synchronously within tap gesture
    void requestCompassPermissionIfSupported();
    // Tapping locate at another resort opens that resort
    startGps(resortData, true);
  };

  const hasSatellite = Boolean(resortData);

  const handleCycleTerrainLayer = () => {
    const order: TerrainLayerMode[] = hasSatellite
      ? ['winter', 'satellite', 'slope']
      : ['winter', 'slope'];
    const idx = order.indexOf(terrainLayerMode);
    setTerrainLayerMode(order[(idx + 1) % order.length]);
  };

  const terrainLabel =
    terrainLayerMode === 'satellite' && hasSatellite
      ? '实景'
      : terrainLayerMode === 'slope'
        ? '坡度图'
        : '雪山';

  const currentCamLabel = CAMERA_CYCLE.find((c) => c.id === activeCameraPreset)?.label ?? '全景';

  return (
    <>
      <aside className="floating-controls" aria-label="地图图层与视角控制">
        {/* WWDC GlassEffectContainer Group 1: Map Modes & Camera */}
        <div className="lg-rail-capsule lg-surface">
          <button
            type="button"
            className={`ctrl-btn ${trailColorMode === 'slope' ? 'is-accent' : ''}`}
            onClick={() => setTrailColorMode(trailColorMode === 'difficulty' ? 'slope' : 'difficulty')}
            title="切换雪道按难度或实时坡度着色"
          >
            <Flame size={17} />
            <span>{trailColorMode === 'slope' ? '坡度' : '难度'}</span>
          </button>

          <button
            type="button"
            className={`ctrl-btn ${terrainLayerMode !== 'winter' ? 'is-accent' : ''}`}
            onClick={handleCycleTerrainLayer}
            title={hasSatellite ? '切换实景卫星 / 整山坡度热力 / 雪山底图' : '切换雪山 / 整山坡度热力底图'}
          >
            <Layers size={17} />
            <span>{terrainLabel}</span>
          </button>

          <button
            type="button"
            className="ctrl-btn"
            onClick={handleCycleCamera}
            title="切换预设 3D 视角（全景 / 山顶 / 俯视）"
          >
            <Compass size={17} />
            <span>{currentCamLabel}</span>
          </button>

          <button
            type="button"
            className={`ctrl-btn ${sunMode ? 'is-sun' : ''}`}
            onClick={toggleSunPanel}
            title="3D 太阳光影与阴阳坡模拟"
          >
            <Sun size={17} />
            <span>日照</span>
          </button>

          {resortData?.summary.nightSkiing && (
            <button
              type="button"
              className={`ctrl-btn ${nightMode ? 'is-night' : ''}`}
              onClick={toggleNightMode}
              title="切换夜场灯光氛围"
            >
              {nightMode ? <Sun size={17} /> : <Moon size={17} />}
              <span>夜场</span>
            </button>
          )}
        </div>

        {/* WWDC GlassEffectContainer Group 2: Labels, GPS, Directory & Legend */}
        <div className="lg-rail-capsule lg-surface">
          <button
            type="button"
            className={`ctrl-btn ${showLabels ? 'is-on' : ''}`}
            onClick={toggleShowLabels}
            title="显示或隐藏雪道/缆车名称标签"
          >
            {showLabels ? <Eye size={17} /> : <EyeOff size={17} />}
            <span>标注</span>
          </button>

          <button
            type="button"
            className={`ctrl-btn ${gps.status === 'active' || gps.status === 'locating' || gps.status === 'stale' ? 'is-accent' : ''}`}
            onClick={handleToggleGps}
            title="获取雪道级 GPS 位置并投影至 3D 雪场"
          >
            <LocateFixed size={17} />
            <span>定位</span>
          </button>

          <button
            type="button"
            className="ctrl-btn"
            onClick={() => setDirectoryOpen(true)}
            title="打开全部雪道与缆车列表"
          >
            <List size={17} />
            <span>清单</span>
          </button>

          <button
            type="button"
            className="ctrl-btn"
            onClick={() => setInfoOpen(true)}
            title="坡度图例、离线缓存与数据许可"
          >
            <Info size={17} />
            <span>图例</span>
          </button>
        </div>
      </aside>

      {gps.message && gps.status !== 'idle' && (
        <div className={`gps-toast lg-surface-dark is-${gps.status}`}>
          <span>{gps.message}</span>
        </div>
      )}
    </>
  );
}
