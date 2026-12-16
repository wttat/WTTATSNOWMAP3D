import { CableCar, Mountain, WifiOff } from 'lucide-react';
import { useSkiMapStore } from '../store/useSkiMapStore';
import type { ResortId } from '../types/resort';

const RESORT_TABS: { id: ResortId; label: string }[] = [
  { id: 'wanlong', label: '万龙' },
  { id: 'genting', label: '云顶' },
  { id: 'thaiwoo', label: '太舞' },
  { id: 'fulong', label: '富龙' },
];

export function TopHeader() {
  const currentResortId = useSkiMapStore((s) => s.currentResortId);
  const resortData = useSkiMapStore((s) => s.resortData);
  const cachedResorts = useSkiMapStore((s) => s.cachedResorts);
  const setResortLoading = useSkiMapStore((s) => s.setResortLoading);

  const isCached = Boolean(cachedResorts[currentResortId]);

  return (
    <header className="top-header">
      <div className="resort-segmented" role="tablist" aria-label="选择崇礼雪场">
        {RESORT_TABS.map((tab) => {
          const active = tab.id === currentResortId;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              className={`seg-btn ${active ? 'is-active' : ''}`}
              onClick={() => {
                if (!active) setResortLoading(tab.id);
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {resortData && (
        <div className="resort-meta-strip">
          <span className="meta-item">
            <Mountain size={13} />
            {resortData.bounds.minElevM}–{resortData.bounds.maxElevM}m（落差 {resortData.bounds.verticalDropM}m）
          </span>
          <span className="meta-divider">·</span>
          <span className="meta-item">
            {resortData.summary.runCount} 道 / {resortData.summary.totalRunLengthKm}km
          </span>
          <span className="meta-divider">·</span>
          <span className="meta-item">
            <CableCar size={13} />
            {resortData.summary.aerialLiftCount} 缆车
          </span>
          {isCached && (
            <span className="offline-pill" title="已离线缓存，雪山无网也可打开">
              <WifiOff size={11} /> 离线可用
            </span>
          )}
        </div>
      )}
    </header>
  );
}
