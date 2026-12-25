import { useEffect, useId, useRef, useState } from 'react';
import { CableCar, Check, ChevronDown, ChevronRight, MapPin, Moon, Mountain, WifiOff } from 'lucide-react';
import { getResortDisplayName } from '../displayNames';
import { useSkiMapStore } from '../store/useSkiMapStore';
import { isInternationalResort, type ResortId } from '../types/resort';

interface ResortOption {
  id: ResortId;
  short: string;
  nameZh: string;
  tagline: string;
}

const RESORT_COUNTRIES = [
  { id: 'cn', nameZh: '中国' },
  { id: 'us', nameZh: '美国' },
  { id: 'ca', nameZh: '加拿大' },
] as const;

type ResortCountryId = (typeof RESORT_COUNTRIES)[number]['id'];

interface ResortRegionGroup {
  id: string;
  countryId: ResortCountryId;
  nameZh: string;
  subtitle: string;
  resorts: ResortOption[];
}

const RESORT_REGIONS: ResortRegionGroup[] = [
  {
    id: 'chongli',
    countryId: 'cn',
    nameZh: '崇礼',
    subtitle: '河北张家口',
    resorts: [
      { id: 'wanlong', short: '万龙', nameZh: '万龙度假天堂', tagline: '高级道云集 · 564m落差' },
      { id: 'genting', short: '云顶', nameZh: '云顶滑雪公园', tagline: '冬奥赛场 · 加热防风缆车' },
      { id: 'thaiwoo', short: '太舞', nameZh: '太舞滑雪小镇', tagline: '玉石梁主峰 · 504m落差' },
      { id: 'fulong', short: '富龙', nameZh: '富龙滑雪场', tagline: '紧邻城区 · 招牌夜场灯光' },
      { id: 'xueruyi', short: '雪如意', nameZh: '雪如意滑雪场', tagline: '冬奥跳台地标 · 31km超长雪道' },
    ],
  },
  {
    id: 'chengde',
    countryId: 'cn',
    nameZh: '承德',
    subtitle: '河北滦平 · 京郊',
    resorts: [
      { id: 'jinshanling', short: '金山岭', nameZh: '金山岭滑雪场', tagline: '517m落差 · 银河高级道群' },
    ],
  },
  {
    id: 'jilin',
    countryId: 'cn',
    nameZh: '吉林',
    subtitle: '雾凇粉雪带',
    resorts: [
      { id: 'beidahu', short: '北大湖', nameZh: '北大湖滑雪度假区', tagline: '889m超大落差 · 竞赛级粉雪' },
      { id: 'songhuahu', short: '松花湖', nameZh: '中旅松花湖度假区', tagline: '593m落差 · 罗曼蒂克大道' },
      { id: 'changbaishan', short: '长白山', nameZh: '长白山国际度假区', tagline: '港湾无风雪场 · 9索森林粉雪' },
    ],
  },
  {
    id: 'xinjiang',
    countryId: 'cn',
    nameZh: '新疆',
    subtitle: '阿勒泰 · 天山',
    resorts: [
      { id: 'jikepulin', short: '吉克普林', nameZh: '禾木吉克普林', tagline: '1380m落差 · 禾木粉雪天堂' },
      { id: 'koktokay', short: '可可托海', nameZh: '可可托海国际雪场', tagline: '3077m海拔 · 超长雪季' },
      { id: 'jiangjunshan', short: '将军山', nameZh: '阿勒泰将军山', tagline: '城市中心高山 · 绝美夕阳' },
      { id: 'silkroad', short: '丝绸之路', nameZh: '乌鲁木齐丝绸之路', tagline: '天山阳光雪场 · 艾文大道' },
    ],
  },
  {
    id: 'washington',
    countryId: 'us',
    nameZh: '华盛顿州',
    subtitle: '喀斯喀特山脉',
    resorts: [
      { id: 'snoqualmie', short: 'The Summit at Snoqualmie', nameZh: '斯诺夸尔米滑雪场', tagline: '阿尔彭塔尔与三大雪区 · 山口夜滑' },
      { id: 'stevens-pass', short: 'Stevens Pass', nameZh: '史蒂文斯山口滑雪场', tagline: '喀斯喀特山口 · 双侧地形与夜滑' },
      { id: 'crystal-mountain', short: 'Crystal Mountain', nameZh: '水晶山滑雪场', tagline: '雷尼尔山东侧 · 山顶观景缆车' },
      { id: 'mt-baker', short: 'Mt. Baker Ski Area', nameZh: '贝克山滑雪场', tagline: '北喀斯喀特 · 深雪与山脊地形' },
    ],
  },
  {
    id: 'british-columbia',
    countryId: 'ca',
    nameZh: '不列颠哥伦比亚省',
    subtitle: '海岸山脉',
    resorts: [
      { id: 'whistler-blackcomb', short: 'Whistler Blackcomb', nameZh: '惠斯勒黑梳山', tagline: '惠斯勒与黑梳两座山 · PEAK 2 PEAK 跨谷缆车' },
    ],
  },
];

const DEFAULT_READY_IDS = new Set<ResortId>(['wanlong', 'genting', 'thaiwoo', 'fulong']);

export function TopHeader() {
  const manifest = useSkiMapStore((s) => s.manifest);
  const currentResortId = useSkiMapStore((s) => s.currentResortId);
  const resortData = useSkiMapStore((s) => s.resortData);
  const cachedResorts = useSkiMapStore((s) => s.cachedResorts);
  const setResortLoading = useSkiMapStore((s) => s.setResortLoading);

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
        aria-controls={pickerOpen ? pickerId : undefined}
        onClick={handleTogglePicker}
      >
        <span className="lg-resort-badge">
          <Mountain size={14} />
          <strong title={currentName}>{currentName}</strong>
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

      {pickerOpen && (
        <div id={pickerId} className="lg-resort-popover lg-surface" role="region" aria-label="选择国家、雪区与雪场">
          <div className="lg-popover-head">国家 · 雪区 · 雪场</div>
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
                        return (
                          <button
                            key={item.id}
                            type="button"
                            role="option"
                            aria-selected={active}
                            disabled={!isReady}
                            className={`lg-resort-option ${active ? 'is-active' : ''} ${!isReady ? 'is-pending' : ''}`}
                            onClick={() => isReady && handleSelectResort(item.id)}
                          >
                            <div className="lg-opt-top">
                              <span className="lg-opt-name">
                                {entry && isInternationalResort(item.id) ? getResortDisplayName(entry) : item.short}
                                {entry?.nightSkiing && <Moon size={11} className="lg-opt-moon" />}
                              </span>
                              {active ? (
                                <span className="lg-opt-check">
                                  <Check size={12} />
                                </span>
                              ) : !isReady ? (
                                <span className="lg-opt-pending">待构建</span>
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
