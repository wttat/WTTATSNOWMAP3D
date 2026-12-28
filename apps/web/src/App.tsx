import { useEffect, useState } from 'react';
import { WifiOff } from 'lucide-react';
import { fetchManifest, listOfflineResorts } from './bridge/assetLoader';
import { AppNoticeToast } from './components/AppNoticeToast';
import { DetailBottomSheet } from './components/DetailBottomSheet';
import { DifficultyFilterBar } from './components/DifficultyFilterBar';
import { DirectoryDrawer } from './components/DirectoryDrawer';
import { FloatingControls } from './components/FloatingControls';
import { InfoModal } from './components/InfoModal';
import { SkiMapCanvas } from './components/SkiMapCanvas';
import { SunControlBar } from './components/SunControlBar';
import { TopHeader } from './components/TopHeader';
import { WeatherForecastDock } from './components/WeatherForecastDock';
import { getResortDisplayName } from './displayNames';
import { useSkiMapStore } from './store/useSkiMapStore';

const SKI_LOADING_QUIPS: readonly string[] = [
  '正在给雪板打蜡…',
  '正在查雪场山顶监控…',
  '正在给固定器紧螺丝…',
  '正在帮雪镜做防起雾处理…',
  '正在抢明天早上的顶门面条雪…',
  '正在问压雪车今晚压不压道…',
  '正在给雪板钢刃重新修边开刃…',
  '正在打听山顶今天吹不吹白毛风…',
  '正在确认高速箱式缆车排不排队…',
  '正在给护膝和护臀再加一层缓冲…',
  '正在拧紧雪鞋的 BOA 旋钮…',
  '正在核对双板脱离值安不安全…',
  '正在摸袖口确认雪卡还在不在…',
  '正在给手机背面贴满防冻暖宝宝…',
  '正在山顶餐厅提前占位等热奶茶…',
  '正在打听哪片树林还藏着无痕粉雪…',
  '正在催造雪机多喷点干粉雪…',
  '正在校准今天的刻滑立刃角度…',
  '正在摸排下午哪面阳坡不会变烂雪…',
  '正在拉响开板铃声，准备出发…',
];

export function App() {
  const manifest = useSkiMapStore((s) => s.manifest);
  const loading = useSkiMapStore((s) => s.loading);
  const loadProgress = useSkiMapStore((s) => s.loadProgress);
  const error = useSkiMapStore((s) => s.error);
  const currentResortId = useSkiMapStore((s) => s.currentResortId);
  const resortData = useSkiMapStore((s) => s.resortData);
  const nightMode = useSkiMapStore((s) => s.nightMode);
  const setManifest = useSkiMapStore((s) => s.setManifest);
  const setResortLoading = useSkiMapStore((s) => s.setResortLoading);
  const addOfflineResorts = useSkiMapStore((s) => s.addOfflineResorts);

  const [quipIndex, setQuipIndex] = useState(() =>
    Math.floor(Math.random() * SKI_LOADING_QUIPS.length)
  );

  useEffect(() => {
    fetchManifest()
      .then((m) => setManifest(m))
      .catch(() => {
        // Non-fatal; individual resort loader still runs
      });
  }, [setManifest]);

  // The resort picker marks the resorts that open without a network
  useEffect(() => {
    if (!manifest) return;
    let cancelled = false;
    listOfflineResorts(manifest.resorts.map((r) => r.id))
      .then((ids) => {
        if (!cancelled) addOfflineResorts(ids);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [manifest, addOfflineResorts]);

  useEffect(() => {
    if (!loading) return;
    setQuipIndex(Math.floor(Math.random() * SKI_LOADING_QUIPS.length));
    const timer = window.setInterval(() => {
      setQuipIndex((prev) => (prev + 1) % SKI_LOADING_QUIPS.length);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [loading, currentResortId]);

  const loadingResort = manifest?.resorts.find((r) => r.id === currentResortId);
  const loadingResortName = loadingResort ? getResortDisplayName(loadingResort) : '3D 雪场';
  const loadedMb = (loadProgress.loadedBytes / (1024 * 1024)).toFixed(2);
  const totalMb = (loadProgress.totalBytes / (1024 * 1024)).toFixed(2);
  const currentQuip = SKI_LOADING_QUIPS[quipIndex];

  // The loading and error overlays cover the map, but the resort picker stays on top of them, so a
  // stalled or failed load never leaves the user without a way to open another resort
  const overlay = loading || Boolean(error);

  return (
    <main className={`app-shell${overlay ? ' has-overlay' : ''}`} data-theme={nightMode ? 'night' : 'day'}>
      <SkiMapCanvas />
      <div className="top-hud-stack">
        <TopHeader />
        {!overlay && <DifficultyFilterBar />}
      </div>
      <FloatingControls />
      <AppNoticeToast />

      {!loading && resortData && <WeatherForecastDock />}
      {!loading && resortData && <SunControlBar />}

      <DetailBottomSheet />
      <DirectoryDrawer />
      <InfoModal />

      {loading && (
        <div className="loading-overlay" role="status" aria-live="polite">
          <div className="loading-card lg-surface">
            <div className="loading-card-head">
              <strong className="loading-title">{loadingResortName}</strong>
              <span className="loading-pct">{loadProgress.percent}%</span>
            </div>
            <div
              className="loading-bar-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={loadProgress.percent}
            >
              <div
                className="loading-bar-fill"
                style={{ width: `${Math.max(4, loadProgress.percent)}%` }}
              />
            </div>
            <div className="loading-card-meta">
              <span className="loading-quip">{currentQuip}</span>
              {loadProgress.totalBytes > 0 && (
                <span className="loading-bytes">
                  {loadedMb} / {totalMb} MB
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {error && (
        <div className="error-overlay" role="alert">
          <p className="error-message">{error}</p>
          <button
            type="button"
            className="primary-btn"
            onClick={() => setResortLoading(currentResortId)}
          >
            重试加载
          </button>
          <p className="error-hint">
            也可以点顶部的雪场名换一个，带 <WifiOff size={11} aria-label="离线" /> 的雪场没网也能打开
          </p>
        </div>
      )}
    </main>
  );
}

export default App;
