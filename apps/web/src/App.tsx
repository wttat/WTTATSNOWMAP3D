import { useEffect } from 'react';
import { fetchManifest } from './bridge/assetLoader';
import { DetailBottomSheet } from './components/DetailBottomSheet';
import { DifficultyFilterBar } from './components/DifficultyFilterBar';
import { DirectoryDrawer } from './components/DirectoryDrawer';
import { FloatingControls } from './components/FloatingControls';
import { InfoModal } from './components/InfoModal';
import { SkiMapCanvas } from './components/SkiMapCanvas';
import { TopHeader } from './components/TopHeader';
import { WeatherForecastDock } from './components/WeatherForecastDock';
import { useSkiMapStore } from './store/useSkiMapStore';

export function App() {
  const loading = useSkiMapStore((s) => s.loading);
  const error = useSkiMapStore((s) => s.error);
  const currentResortId = useSkiMapStore((s) => s.currentResortId);
  const resortData = useSkiMapStore((s) => s.resortData);
  const nightMode = useSkiMapStore((s) => s.nightMode);
  const setManifest = useSkiMapStore((s) => s.setManifest);
  const setResortLoading = useSkiMapStore((s) => s.setResortLoading);

  useEffect(() => {
    fetchManifest()
      .then((m) => setManifest(m))
      .catch(() => {
        // Non-fatal; individual resort loader still runs
      });
  }, [setManifest]);

  return (
    <main className="app-shell" data-theme={nightMode ? 'night' : 'day'}>
      <SkiMapCanvas />
      <div className="top-hud-stack">
        <TopHeader />
        <DifficultyFilterBar />
      </div>
      <FloatingControls />

      {!loading && resortData && <WeatherForecastDock />}

      <DetailBottomSheet />
      <DirectoryDrawer />
      <InfoModal />

      {loading && (
        <div className="loading-overlay" role="status" aria-live="polite">
          <div className="spinner" />
          <span>正在加载 3D 雪山地形与缆车结构…</span>
        </div>
      )}

      {error && (
        <div className="error-overlay" role="alert">
          <p>{error}</p>
          <button
            type="button"
            className="primary-btn"
            onClick={() => setResortLoading(currentResortId)}
          >
            重试加载
          </button>
        </div>
      )}
    </main>
  );
}

export default App;
