import { useEffect, useId, useRef, useState } from 'react';
import { CableCar, Check, ChevronDown, ChevronRight, MapPin, Moon, Mountain, WifiOff } from 'lucide-react';
import { getResortDisplayName } from '../displayNames';
import { useSkiMapStore } from '../store/useSkiMapStore';
import { isInternationalResort, type ResortId } from '../types/resort';
import { DEFAULT_READY_IDS, RESORT_COUNTRIES, RESORT_REGIONS, type ResortCountryId } from '../resortCatalog';
import { useOnlineStatus } from '../useOnlineStatus';

export function TopHeader() {
  const manifest = useSkiMapStore((s) => s.manifest);
  const currentResortId = useSkiMapStore((s) => s.currentResortId);
  const resortData = useSkiMapStore((s) => s.resortData);
  const loading = useSkiMapStore((s) => s.loading);
  const cachedResorts = useSkiMapStore((s) => s.cachedResorts);
  const offlineResorts = useSkiMapStore((s) => s.offlineResorts);
  const setResortLoading = useSkiMapStore((s) => s.setResortLoading);
  const cancelResortLoad = useSkiMapStore((s) => s.cancelResortLoad);
  const online = useOnlineStatus();

  const [pickerOpen, setPickerOpen] = useState(false);
  const [browsingCountryId, setBrowsingCountryId] = useState<ResortCountryId | null>(null);
  const [expandedRegionId, setExpandedRegionId] = useState<string | null>(null);
  const pickerId = useId();
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!pickerOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setPickerOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPickerOpen(false);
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
  const currentRegion = RESORT_REGIONS.find((region) => region.resorts.some((r) => r.id === currentResortId));
  const countryId = browsingCountryId ?? currentRegion?.countryId ?? RESORT_COUNTRIES[0].id;
  const visibleRegions = RESORT_REGIONS.filter((region) => region.countryId === countryId);
  const currentOption = currentRegion?.resorts.find((r) => r.id === currentResortId);
  const currentEntry = resortData?.id === currentResortId
    ? resortData
    : manifest?.resorts.find((r) => r.id === currentResortId);
  const currentName = currentEntry && isInternationalResort(currentResortId)
    ? getResortDisplayName(currentEntry)
    : currentOption?.short ?? (currentEntry ? getResortDisplayName(currentEntry) : '雪场');
  const readyResortIds = manifest
    ? new Set<ResortId>(manifest.resorts.map((m) => m.id))
    : DEFAULT_READY_IDS;

  const handleTogglePicker = () => {
    if (!pickerOpen) {
      setBrowsingCountryId(null);
      setExpandedRegionId(null);
    }
    setPickerOpen(!pickerOpen);
  };

  const handleSelectResort = (id: ResortId) => {
    setPickerOpen(false);
    if (id === currentResortId) return;
    // Choosing the resort that is still on screen while another one loads stops that load
    if (loading && id === resortData?.id) {
      cancelResortLoad();
      return;
    }
    setResortLoading(id);
  };

  return (
    <header ref={wrapRef} className="top-header">
      {/* Collapsed Single Liquid Glass Resort Pill Button */}
      <button
        type="button"
        className={`lg-resort-pill lg-surface ${pickerOpen ? 'is-open' : ''}`}
        aria-expanded={pickerOpen}
        aria-controls={pickerOpen ? pickerId : undefined}
        onClick={handleTogglePicker}
      >
        <span className="lg-resort-badge">
          <Mountain size={14} />
          <strong title={currentName}>{currentName}</strong>
          <ChevronDown size={14} className={`lg-chevron ${pickerOpen ? 'is-rotated' : ''}`} />
        </span>

        {resortData && resortData.id === currentResortId && (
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

      {pickerOpen && (
        <div id={pickerId} className="lg-resort-popover lg-surface" role="region" aria-label="选择国家、雪区与雪场">
          <div className="lg-popover-head">国家 · 雪区 · 雪场</div>
          {!online && (
            <div className="lg-popover-offline-note">
              <WifiOff size={11} /> 现在没有网络，只能打开已离线缓存的雪场
            </div>
          )}
          <div className="lg-country-tabs" role="group" aria-label="选择国家">
            {RESORT_COUNTRIES.map((country) => (
              <button
                key={country.id}
                type="button"
                className="lg-country-tab"
                aria-pressed={countryId === country.id}
                onClick={() => {
                  if (country.id === countryId) return;
                  setBrowsingCountryId(country.id);
                  setExpandedRegionId(null);
                }}
              >
                {country.nameZh}
              </button>
            ))}
          </div>
          <div className="lg-region-list">
            {visibleRegions.map((region) => {
              const isExpanded = expandedRegionId === region.id;
              const activeResort = region.resorts.find((r) => r.id === currentResortId);
              const readyCount = region.resorts.filter((r) => readyResortIds.has(r.id)).length;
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
                        <span className="lg-region-current" title={currentName}>{currentName}</span>
                      )}
                      <span className="lg-region-count">
                        {readyCount === region.resorts.length
                          ? `${region.resorts.length}场`
                          : `${readyCount}/${region.resorts.length}场`}
                      </span>
                      <ChevronRight size={14} className={`lg-region-arrow ${isExpanded ? 'is-rotated' : ''}`} />
                    </span>
                  </button>

                  {isExpanded && (
                    <div className="lg-popover-grid" role="listbox" aria-label={`${region.nameZh}雪场列表`}>
                      {region.resorts.map((item) => {
                        const entry = manifest?.resorts.find((m) => m.id === item.id);
                        const isReady = readyResortIds.has(item.id);
                        const active = item.id === currentResortId;
                        const isOffline = Boolean(offlineResorts[item.id]);
                        const needsNetwork = !online && !isOffline && !active;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            role="option"
                            aria-selected={active}
                            disabled={!isReady}
                            className={`lg-resort-option ${active ? 'is-active' : ''} ${!isReady ? 'is-pending' : ''} ${needsNetwork ? 'is-needs-network' : ''}`}
                            onClick={() => isReady && handleSelectResort(item.id)}
                          >
                            <div className="lg-opt-top">
                              <span className="lg-opt-name">
                                {entry && isInternationalResort(item.id) ? getResortDisplayName(entry) : item.short}
                                {entry?.nightSkiing && <Moon size={11} className="lg-opt-moon" />}
                                {isOffline && (
                                  <span className="lg-opt-offline" title="已离线缓存，没网也能打开">
                                    <WifiOff size={11} aria-label="已离线缓存" />
                                  </span>
                                )}
                              </span>
                              {active ? (
                                <span className="lg-opt-check">
                                  <Check size={12} />
                                </span>
                              ) : !isReady ? (
                                <span className="lg-opt-pending">待构建</span>
                              ) : needsNetwork ? (
                                <span className="lg-opt-pending">需联网</span>
                              ) : null}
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
