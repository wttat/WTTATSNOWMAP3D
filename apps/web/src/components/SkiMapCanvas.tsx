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
  const compassDialRef = useRef<HTMLDivElement | null>(null);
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
    mgr.setCompassDialElement(compassDialRef.current);
    managerRef.current = mgr;

    return () => {
      mgr.setCompassDialElement(null);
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
      <button
        type="button"
        className="lg-compass lg-surface"
        onClick={() => managerRef.current?.alignNorth()}
        aria-label="指南针，点击正北对齐"
        title="指南针 · 点击恢复上北下南"
      >
        <div ref={compassDialRef} className="lg-compass-dial">
          <svg width="44" height="44" viewBox="0 0 44 44" aria-hidden="true">
            {/* Subtle intercardinal ticks */}
            <line x1="34.2" y1="9.8" x2="32.4" y2="11.6" stroke="currentColor" strokeOpacity="0.24" strokeWidth="1" />
            <line x1="34.2" y1="34.2" x2="32.4" y2="32.4" stroke="currentColor" strokeOpacity="0.24" strokeWidth="1" />
            <line x1="9.8" y1="34.2" x2="11.6" y2="32.4" stroke="currentColor" strokeOpacity="0.24" strokeWidth="1" />
            <line x1="9.8" y1="9.8" x2="11.6" y2="11.6" stroke="currentColor" strokeOpacity="0.24" strokeWidth="1" />
            {/* Four Chinese cardinal labels */}
            <text
              x="22"
              y="10.2"
              textAnchor="middle"
              fill="#ef4444"
              fontSize="8.2"
              fontWeight="800"
              fontFamily="-apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif"
            >
              北
            </text>
            <text
              x="36"
              y="24.8"
              textAnchor="middle"
              fill="currentColor"
              fillOpacity="0.78"
              fontSize="7.6"
              fontWeight="700"
              fontFamily="-apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif"
            >
              东
            </text>
            <text
              x="22"
              y="39.6"
              textAnchor="middle"
              fill="currentColor"
              fillOpacity="0.78"
              fontSize="7.6"
              fontWeight="700"
              fontFamily="-apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif"
            >
              南
            </text>
            <text
              x="8"
              y="24.8"
              textAnchor="middle"
              fill="currentColor"
              fillOpacity="0.78"
              fontSize="7.6"
              fontWeight="700"
              fontFamily="-apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif"
            >
              西
            </text>
            {/* Red North needle & muted South tail */}
            <polygon points="22,13.2 24.8,22 22,20.5 19.2,22" fill="#ef4444" />
            <polygon points="22,30.8 24.5,22 22,23.5 19.5,22" fill="currentColor" fillOpacity="0.38" />
            <circle cx="22" cy="22" r="1.6" fill="#ffffff" stroke="currentColor" strokeOpacity="0.35" strokeWidth="0.8" />
          </svg>
        </div>
      </button>
    </div>
  );
}
