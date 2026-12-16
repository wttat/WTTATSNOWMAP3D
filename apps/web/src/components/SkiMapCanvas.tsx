import { useEffect, useRef } from 'react';
import {
  fetchResortData,
  getResortAssetUrls,
  isResortCachedOffline,
} from '../bridge/assetLoader';
import { SceneManager } from '../engine/SceneManager';
import { useSkiMapStore } from '../store/useSkiMapStore';

export function SkiMapCanvas() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const labelHostRef = useRef<HTMLDivElement | null>(null);
  const managerRef = useRef<SceneManager | null>(null);

  const currentResortId = useSkiMapStore((s) => s.currentResortId);
  const reloadNonce = useSkiMapStore((s) => s.reloadNonce);
  const resortData = useSkiMapStore((s) => s.resortData);
  const trailColorMode = useSkiMapStore((s) => s.trailColorMode);
  const terrainLayerMode = useSkiMapStore((s) => s.terrainLayerMode);
  const nightMode = useSkiMapStore((s) => s.nightMode);
  const animateLifts = useSkiMapStore((s) => s.animateLifts);
  const showLabels = useSkiMapStore((s) => s.showLabels);
  const difficultyFilter = useSkiMapStore((s) => s.difficultyFilter);
  const selectedRunId = useSkiMapStore((s) => s.selectedRunId);
  const selectedLiftId = useSkiMapStore((s) => s.selectedLiftId);
  const profileCursorIndex = useSkiMapStore((s) => s.profileCursorIndex);
  const activeCameraPreset = useSkiMapStore((s) => s.activeCameraPreset);
  const cameraPresetNonce = useSkiMapStore((s) => s.cameraPresetNonce);
  const gps = useSkiMapStore((s) => s.gps);

  const setResortLoaded = useSkiMapStore((s) => s.setResortLoaded);
  const setResortError = useSkiMapStore((s) => s.setResortError);
  const markResortCached = useSkiMapStore((s) => s.markResortCached);
  const selectRun = useSkiMapStore((s) => s.selectRun);
  const selectLift = useSkiMapStore((s) => s.selectLift);
  const clearSelection = useSkiMapStore((s) => s.clearSelection);

  // Initialize Three.js SceneManager once
  useEffect(() => {
    const el = containerRef.current;
    const labelHost = labelHostRef.current;
    if (!el || !labelHost) return;

    const mgr = new SceneManager(el, labelHost, {
      onSelectRun: (id) => selectRun(id),
      onSelectLift: (id) => selectLift(id),
      onClearSelection: () => clearSelection(),
    });
    managerRef.current = mgr;

    return () => {
      mgr.dispose();
      managerRef.current = null;
    };
  }, [selectRun, selectLift, clearSelection]);

  // Load resort bundle whenever currentResortId changes or user retries loading
  useEffect(() => {
    let cancelled = false;
    const mgr = managerRef.current;
    if (!mgr) return;

    (async () => {
      try {
        const data = await fetchResortData(currentResortId);
        if (cancelled) return;
        const urls = getResortAssetUrls(currentResortId);
        const state = useSkiMapStore.getState();
        const applied = await mgr.loadResort(data, urls, {
          trailColorMode: state.trailColorMode,
          terrainLayerMode: state.terrainLayerMode,
          nightMode: state.nightMode,
          animateLifts: state.animateLifts,
        });
        if (cancelled || !applied) return;
        setResortLoaded(data);
        const cached = await isResortCachedOffline(currentResortId);
        if (!cancelled) markResortCached(currentResortId, cached);
      } catch (err) {
        if (!cancelled) {
          setResortError(err instanceof Error ? err.message : '加载雪场 3D 场景失败');
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [currentResortId, reloadNonce, setResortLoaded, setResortError, markResortCached]);

  // Sync render options without rebuilding scene
  useEffect(() => {
    managerRef.current?.setTrailColorMode(trailColorMode);
  }, [trailColorMode]);

  useEffect(() => {
    managerRef.current?.setEnvironment(terrainLayerMode, nightMode);
  }, [terrainLayerMode, nightMode]);

  useEffect(() => {
    managerRef.current?.setAnimateLifts(animateLifts);
  }, [animateLifts]);

  useEffect(() => {
    managerRef.current?.setShowLabels(showLabels);
  }, [showLabels]);

  useEffect(() => {
    managerRef.current?.setDifficultyFilter(difficultyFilter);
  }, [difficultyFilter]);

  useEffect(() => {
    managerRef.current?.setSelection(selectedRunId, selectedLiftId, true);
  }, [selectedRunId, selectedLiftId]);

  useEffect(() => {
    if (cameraPresetNonce === 0) return;
    managerRef.current?.flyToPreset(activeCameraPreset);
  }, [activeCameraPreset, cameraPresetNonce]);

  // Sync 3D profile scrubber cursor
  useEffect(() => {
    if (!resortData || !selectedRunId || profileCursorIndex === null) {
      managerRef.current?.setProfileCursor(null);
      return;
    }
    const run = resortData.runs.find((r) => r.id === selectedRunId);
    const pt = run?.profile[profileCursorIndex];
    if (pt) {
      managerRef.current?.setProfileCursor([pt[3], pt[4], pt[5]]);
    } else {
      managerRef.current?.setProfileCursor(null);
    }
  }, [resortData, selectedRunId, profileCursorIndex]);

  // Sync GPS beacon & compass cone on 3D mountain (only fly camera on initial lock or manual recenter)
  useEffect(() => {
    if (gps.status === 'active' && gps.localPos) {
      managerRef.current?.setGpsLocalPosition(
        gps.localPos,
        gps.headingDeg,
        Boolean(gps.centerNonce && gps.centerNonce > 0)
      );
    } else {
      managerRef.current?.setGpsLocalPosition(null);
    }
  }, [gps]);

  return (
    <div className="canvas-wrapper">
      <div ref={containerRef} className="webgl-host" />
      <div ref={labelHostRef} className="labels-layer" />
    </div>
  );
}
