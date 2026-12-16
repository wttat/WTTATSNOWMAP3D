import { useEffect } from 'react';
import { fetchManifest } from './bridge/assetLoader';
import { DetailBottomSheet } from './components/DetailBottomSheet';
import { DifficultyFilterBar } from './components/DifficultyFilterBar';
import { DirectoryDrawer } from './components/DirectoryDrawer';
import { FloatingControls } from './components/FloatingControls';
import { InfoModal } from './components/InfoModal';
import { SkiMapCanvas } from './components/SkiMapCanvas';
import { TopHeader } from './components/TopHeader';
import { useSkiMapStore } from './store/useSkiMapStore';

export function App() {
  const loading = useSkiMapStore((s) => s.loading);
  const error = useSkiMapStore((s) => s.error);
  const currentResortId = useSkiMapStore((s) => s.currentResortId);
  const resortData = useSkiMapStore((s) => s.resortData);
  const selectedRunId = useSkiMapStore((s) => s.selectedRunId);
  const selectedLiftId = useSkiMapStore((s) => s.selectedLiftId);
  const setManifest = useSkiMapStore((s) => s.setManifest);
  const setResortLoading = useSkiMapStore((s) => s.setResortLoading);

  useEffect(() => {
    fetchManifest()
      .then((m) => setManifest(m))
      .catch(() => {
        // Non-fatal; individual resort loader still runs
      });
  }, [setManifest]);

  const hasSelection = Boolean(selectedRunId || selectedLiftId);

  return (
    <main className="app-shell">
      <SkiMapCanvas />
      <TopHeader />
      <DifficultyFilterBar />
      <FloatingControls />

      {!hasSelection && !loading && resortData && (
        <div className="bottom-hint-pill">
          轻点雪道查看坡度与海拔剖面 · 轻点缆车查看可达雪道
        </div>
      )}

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
