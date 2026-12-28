import { useEffect, useRef } from 'react';
import {
  createByteProgressTracker,
  describeLoadError,
  fetchResortData,
  isResortAvailableOffline,
  loadManifest,
  planResortLoad,
  rememberLoadedBundle,
  type ResortBundle,
} from '../bridge/assetLoader';
import { subscribeGpsHeading } from '../bridge/geolocation';
import { registerProfileFlythroughController } from '../engine/profileFlythroughBridge';
import { SceneManager } from '../engine/SceneManager';
import { getResortShortName } from '../resortCatalog';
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
  const sunMode = useSkiMapStore((s) => s.sunMode);
  const sunPanelOpen = useSkiMapStore((s) => s.sunPanelOpen);
  const sunDateIso = useSkiMapStore((s) => s.sunDateIso);
  const sunHour = useSkiMapStore((s) => s.sunHour);
  const sunPlaying = useSkiMapStore((s) => s.sunPlaying);
  const resortWeather = useSkiMapStore((s) => s.resortWeather);
  const animateLifts = useSkiMapStore((s) => s.animateLifts);
  const showLabels = useSkiMapStore((s) => s.showLabels);
  const difficultyFilter = useSkiMapStore((s) => s.difficultyFilter);
  const selectedRunId = useSkiMapStore((s) => s.selectedRunId);
  const selectedLiftId = useSkiMapStore((s) => s.selectedLiftId);
  const selectedGladeId = useSkiMapStore((s) => s.selectedGladeId);
  const activeCameraPreset = useSkiMapStore((s) => s.activeCameraPreset);
  const cameraPresetNonce = useSkiMapStore((s) => s.cameraPresetNonce);
  const gps = useSkiMapStore((s) => s.gps);

  const setManifest = useSkiMapStore((s) => s.setManifest);
  const setSunHour = useSkiMapStore((s) => s.setSunHour);
  const setLoadProgress = useSkiMapStore((s) => s.setLoadProgress);
  const setResortLoaded = useSkiMapStore((s) => s.setResortLoaded);
  const setResortError = useSkiMapStore((s) => s.setResortError);
  const revertResortLoad = useSkiMapStore((s) => s.revertResortLoad);
  const markResortCached = useSkiMapStore((s) => s.markResortCached);
  const markResortOffline = useSkiMapStore((s) => s.markResortOffline);
  const selectRun = useSkiMapStore((s) => s.selectRun);
  const selectLift = useSkiMapStore((s) => s.selectLift);
  const selectGlade = useSkiMapStore((s) => s.selectGlade);
  const clearSelection = useSkiMapStore((s) => s.clearSelection);

  // Initialize Three.js SceneManager once
  useEffect(() => {
    const el = containerRef.current;
    const labelHost = labelHostRef.current;
    if (!el || !labelHost) return;

    const mgr = new SceneManager(el, labelHost, {
      onSelectRun: (id) => selectRun(id),
      onSelectLift: (id) => selectLift(id),
      onSelectGlade: (id) => selectGlade(id),
      onClearSelection: () => clearSelection(),
    });
    mgr.setCompassDialElement(compassDialRef.current);
    managerRef.current = mgr;
    registerProfileFlythroughController({
      scrubDistance: (profile, distM) => mgr.scrubProfileDistance(profile, distM),
      startFlythrough: (profile, startDistM, onTick, onStop) =>
        mgr.startRunFlythrough(profile, startDistM, onTick, onStop),
      stopFlythrough: () => mgr.stopRunFlythrough(),
    });

    return () => {
      registerProfileFlythroughController(null);
      mgr.setCompassDialElement(null);
      mgr.dispose();
      managerRef.current = null;
    };
  }, [selectRun, selectLift, selectGlade, clearSelection]);

  // Load resort bundle whenever currentResortId changes or user retries loading
  useEffect(() => {
    const mgr = managerRef.current;
    if (!mgr) return;
    // A failed or cancelled switch goes back to the resort that never left the screen
    const start = useSkiMapStore.getState();
    if (!start.loading && start.resortData?.id === currentResortId && mgr.loadedResortId === currentResortId) return;

    let cancelled = false;
    // Aborted when another resort is chosen, so its download does not compete with the new one
    const abort = new AbortController();

    // Loads resort.json, terrain and textures from one file set so trails and lifts always match
    // the terrain they were built against. Returns false when a newer load superseded this one.
    const loadBundle = async (bundle: ResortBundle): Promise<boolean> => {
      const files = bundle.files;
      const expectedSizes: Record<string, number> = {
        'resort.json': files?.['resort.json']?.bytes ?? 220_000,
        'terrain.glb': files?.['terrain.glb']?.bytes ?? 2_150_000,
        'albedo.webp': files?.['albedo.webp']?.bytes ?? 60_000,
        'slope.webp': files?.['slope.webp']?.bytes ?? 230_000,
      };

      const tracker = createByteProgressTracker(expectedSizes, (percent, loadedBytes, totalBytes, stage) => {
        if (!cancelled) {
          setLoadProgress({ percent, loadedBytes, totalBytes, stage });
        }
      });

      tracker.setStage('拉取雪道与缆车数据…');
      const data = await fetchResortData(
        bundle.urls.json,
        expectedSizes['resort.json'],
        (loaded, total) => tracker.update('resort.json', loaded, total),
        abort.signal
      );
      if (cancelled) return false;
      if (data.id !== currentResortId) {
        throw new Error(`雪场数据不匹配 (${data.id})`);
      }

      tracker.setStage('加载 3D 山体网格与贴图…');
      const latestState = useSkiMapStore.getState();
      const applied = await mgr.loadResort(
        data,
        bundle.urls,
        {
          trailColorMode: latestState.trailColorMode,
          terrainLayerMode: latestState.terrainLayerMode,
          nightMode: latestState.nightMode,
          animateLifts: latestState.animateLifts,
        },
        expectedSizes,
        (fileKey, loaded, total) => tracker.update(fileKey, loaded, total),
        (stage) => {
          tracker.finishDownloads();
          if (!cancelled) {
            setLoadProgress({
              percent: 97,
              stage,
              loadedBytes: Object.values(expectedSizes).reduce((a, b) => a + b, 0),
              totalBytes: Object.values(expectedSizes).reduce((a, b) => a + b, 0),
            });
          }
        },
        abort.signal
      );
      if (cancelled || !applied) return false;
      setResortLoaded(data);
      return true;
    };

    // With the previous resort still on screen, go back to it and say why; otherwise show the
    // error overlay, which keeps the resort picker usable
    const reportFailure = async (err: unknown) => {
      const availableOffline = await isResortAvailableOffline(currentResortId).catch(() => false);
      if (cancelled) return;
      const state = useSkiMapStore.getState();
      const failedName = getResortShortName(currentResortId, state.manifest);
      const reason = describeLoadError(err, availableOffline);
      const shown = state.resortData;
      if (shown && shown.id !== currentResortId && mgr.loadedResortId === shown.id) {
        const shownName = getResortShortName(shown.id, state.manifest);
        revertResortLoad(currentResortId, `${failedName}打不开：${reason}。继续显示${shownName}`);
      } else {
        setResortError(`${failedName}打不开：${reason}`);
      }
    };

    (async () => {
      try {
        const manifest = await loadManifest();
        if (cancelled) return;
        if (manifest && manifest !== useSkiMapStore.getState().manifest) setManifest(manifest);
        const manifestFiles = manifest?.resorts.find((r) => r.id === currentResortId)?.files ?? null;
        const plan = await planResortLoad(currentResortId, manifestFiles);
        if (cancelled) return;

        let loaded = plan.primary;
        try {
          if (!(await loadBundle(plan.primary))) return;
        } catch (err) {
          // The current set could not be loaded (usually offline before it was downloaded):
          // open the last complete set kept in the offline cache instead.
          if (cancelled || !plan.fallback) throw err;
          loaded = plan.fallback;
          if (!(await loadBundle(plan.fallback))) return;
        }

        // Record the set as soon as it is on screen: a page closed right after loading should still
        // find it as the offline fallback next time. The resort stays marked for offline use even
        // if a later switch cancels this effect, since the files are already cached.
        const cached = await rememberLoadedBundle(currentResortId, loaded.files);
        markResortOffline(currentResortId, await isResortAvailableOffline(currentResortId));
        if (!cancelled) markResortCached(currentResortId, cached);
      } catch (err) {
        if (!cancelled) await reportFailure(err);
      }
    })();

    return () => {
      cancelled = true;
      abort.abort();
    };
  }, [
    currentResortId,
    reloadNonce,
    setManifest,
    setLoadProgress,
    setResortLoaded,
    setResortError,
    revertResortLoad,
    markResortCached,
    markResortOffline,
  ]);

  // Sync render options without rebuilding scene
  useEffect(() => {
    managerRef.current?.setTrailColorMode(trailColorMode);
  }, [trailColorMode]);

  useEffect(() => {
    managerRef.current?.setEnvironment(terrainLayerMode, nightMode);
  }, [terrainLayerMode, nightMode]);

  useEffect(() => {
    const matchedDay =
      resortWeather?.summit.daily.find((d) => d.date === sunDateIso) ??
      resortWeather?.summit.daily[0];
    const roundedH = Math.max(0, Math.min(23, Math.round(sunHour)));
    const cloudCoverPct =
      matchedDay?.hours.find((h) => h.hourNum === roundedH)?.cloudCoverPct ?? null;

    managerRef.current?.setSolarSimulation({
      enabled: sunMode && !nightMode,
      showArc: sunPanelOpen,
      dateIso: sunDateIso,
      hour: sunHour,
      cloudCoverPct,
    });
  }, [sunMode, sunPanelOpen, sunDateIso, sunHour, nightMode, resortWeather, resortData]);

  // The day timelapse runs in the render loop; the store hour follows it ten times a second for the
  // clock and slider instead of every frame
  useEffect(() => {
    const mgr = managerRef.current;
    if (!mgr || !sunPlaying) return;
    let reported = useSkiMapStore.getState().sunHour;
    mgr.startSunTimelapse((hour) => {
      reported = hour;
      setSunHour(hour);
    });
    return () => {
      const hour = mgr.stopSunTimelapse();
      // Pausing keeps the frame on screen, unless the slider has just set another hour
      if (hour !== null && useSkiMapStore.getState().sunHour === reported) {
        setSunHour(Math.round(hour * 100) / 100);
      }
    };
  }, [sunPlaying, setSunHour]);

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
    managerRef.current?.setSelection(selectedRunId, selectedLiftId, true, selectedGladeId);
  }, [selectedRunId, selectedLiftId, selectedGladeId]);

  useEffect(() => {
    if (cameraPresetNonce === 0) return;
    managerRef.current?.flyToPreset(activeCameraPreset);
  }, [activeCameraPreset, cameraPresetNonce]);

  // Clear 3D profile cursor & stop any active flythrough when run selection changes
  useEffect(() => {
    if (!resortData || !selectedRunId) {
      managerRef.current?.setProfileCursor(null);
    }
  }, [resortData, selectedRunId]);

  // Compass headings arrive up to 60 times a second; they turn the beacon wedge without React
  useEffect(() => subscribeGpsHeading((deg) => managerRef.current?.setGpsHeading(deg)), []);

  // Place the GPS beacon on each position fix; only the first fix of a session flies the camera
  useEffect(() => {
    if ((gps.status === 'active' || gps.status === 'stale') && gps.localPos) {
      managerRef.current?.setGpsLocalPosition(
        gps.localPos,
        Boolean(gps.centerNonce && gps.centerNonce > 0),
        gps.status === 'stale'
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
