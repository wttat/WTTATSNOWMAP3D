import { useEffect, useRef, useState } from 'react';
import { CableCar, Check, ChevronDown, ChevronRight, MapPin, Moon, Mountain, WifiOff } from 'lucide-react';
import { useSkiMapStore } from '../store/useSkiMapStore';
import type { ResortId } from '../types/resort';

interface ResortOption {
  id: ResortId;
  short: string;
  nameZh: string;
  tagline: string;
}

interface ResortRegionGroup {
  id: string;
  nameZh: string;
  subtitle: string;
  resorts: ResortOption[];
}

const RESORT_REGIONS: ResortRegionGroup[] = [
  {
    id: 'chongli',
    nameZh: '崇礼',
    subtitle: '河北张家口',
    resorts: [
      { id: 'wanlong', short: '万龙', nameZh: '万龙度假天堂', tagline: '高级道云集 · 564m落差' },
      { id: 'genting', short: '云顶', nameZh: '云顶滑雪公园', tagline: '冬奥赛场 · 加热防风缆车' },
      { id: 'thaiwoo', short: '太舞', nameZh: '太舞滑雪小镇', tagline: '玉石梁主峰 · 504m落差' },
      { id: 'fulong', short: '富龙', nameZh: '富龙滑雪场', tagline: '紧邻城区 · 招牌夜场灯光' },
    ],
  },
];

const ALL_RESORTS: ResortOption[] = RESORT_REGIONS.flatMap((g) => g.resorts);

export function TopHeader() {
  const manifest = useSkiMapStore((s) => s.manifest);
  const currentResortId = useSkiMapStore((s) => s.currentResortId);
  const resortData = useSkiMapStore((s) => s.resortData);
  const cachedResorts = useSkiMapStore((s) => s.cachedResorts);
  const setResortLoading = useSkiMapStore((s) => s.setResortLoading);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [expandedRegionId, setExpandedRegionId] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!pickerOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setPickerOpen(false);
        setExpandedRegionId(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPickerOpen(false);
        setExpandedRegionId(null);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [pickerOpen]);

  const isCached = Boolean(cachedResorts[currentResortId]);
  const currentShort =
    ALL_RESORTS.find((r) => r.id === currentResortId)?.short ?? resortData?.nameZh ?? '雪场';

  const handleTogglePicker = () => {
    setPickerOpen((open) => {
      const next = !open;
      setExpandedRegionId(null);
      return next;
    });
  };

  const handleSelectResort = (id: ResortId) => {
    setPickerOpen(false);
    setExpandedRegionId(null);
    if (id !== currentResortId) {
      setResortLoading(id);
    }
  };

  return (
    <header ref={wrapRef} className="top-header">
      {/* Collapsed Single Liquid Glass Resort Pill Button */}
      <button
        type="button"
        className={`lg-resort-pill lg-surface ${pickerOpen ? 'is-open' : ''}`}
        aria-expanded={pickerOpen}
        aria-haspopup="listbox"
        onClick={handleTogglePicker}
      >
        <span className="lg-resort-badge">
          <Mountain size={14} />
          <strong>{currentShort}</strong>
          <ChevronDown size={14} className={`lg-chevron ${pickerOpen ? 'is-rotated' : ''}`} />
        </span>

        {resortData && (
          <span className="lg-resort-stats">
            <span>{resortData.bounds.minElevM}–{resortData.bounds.maxElevM}m</span>
            <span className="meta-divider">·</span>
            <span>{resortData.summary.runCount}道 {resortData.summary.totalRunLengthKm}km</span>
            <span className="meta-divider">·</span>
            <span className="meta-item">
              <CableCar size={11} />
              {resortData.summary.aerialLiftCount}索
            </span>
          </span>
        )}

        {isCached && (
          <span className="offline-pill" title="已离线缓存，雪山无网也可打开">
            <WifiOff size={10} />
          </span>
        )}
      </button>

      {/* Two-level Collapsible Liquid Glass Region -> Resort Picker Popover */}
      {pickerOpen && (
        <div className="lg-resort-popover lg-surface" role="region" aria-label="选择雪区与雪场">
          <div className="lg-popover-head">选择雪区 · 雪场</div>
          <div className="lg-region-list">
            {RESORT_REGIONS.map((region) => {
              const isExpanded = expandedRegionId === region.id;
              const activeResort = region.resorts.find((r) => r.id === currentResortId);
              return (
                <div key={region.id} className={`lg-region-group ${isExpanded ? 'is-expanded' : ''}`}>
                  <button
                    type="button"
                    className={`lg-region-toggle ${activeResort ? 'has-active' : ''}`}
                    aria-expanded={isExpanded}
                    onClick={() => setExpandedRegionId(isExpanded ? null : region.id)}
                  >
                    <span className="lg-region-left">
                      <MapPin size={13} className="lg-region-pin" />
                      <strong className="lg-region-name">{region.nameZh}</strong>
                      <span className="lg-region-sub">{region.subtitle}</span>
                    </span>
                    <span className="lg-region-right">
                      {!isExpanded && activeResort && (
                        <span className="lg-region-current">{activeResort.short}</span>
                      )}
                      <span className="lg-region-count">{region.resorts.length}场</span>
                      <ChevronRight size={14} className={`lg-region-arrow ${isExpanded ? 'is-rotated' : ''}`} />
                    </span>
                  </button>

                  {isExpanded && (
                    <div className="lg-popover-grid" role="listbox" aria-label={`${region.nameZh}雪场列表`}>
                      {region.resorts.map((item) => {
                        const entry = manifest?.resorts.find((m) => m.id === item.id);
                        const active = item.id === currentResortId;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            role="option"
                            aria-selected={active}
                            className={`lg-resort-option ${active ? 'is-active' : ''}`}
                            onClick={() => handleSelectResort(item.id)}
                          >
                            <div className="lg-opt-top">
                              <span className="lg-opt-name">
                                {item.short}
                                {entry?.nightSkiing && <Moon size={11} className="lg-opt-moon" />}
                              </span>
                              {active && (
                                <span className="lg-opt-check">
                                  <Check size={12} />
                                </span>
                              )}
                            </div>
                            <div className="lg-opt-meta">
                              {entry
                                ? `落差 ${entry.verticalDropM}m · ${entry.runCount}道 · ${entry.aerialLiftCount}索`
                                : item.tagline}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </header>
  );
}
