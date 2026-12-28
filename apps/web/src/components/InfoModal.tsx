import { useState } from 'react';
import { Check, Download, Share, X } from 'lucide-react';
import { cacheResortForOffline, getLoadedResortFiles, isResortAvailableOffline } from '../bridge/assetLoader';
import { getResortDisplayName } from '../displayNames';
import { getLiftMeta } from '../engine/colors';
import { useSkiMapStore } from '../store/useSkiMapStore';
import type { LiftType } from '../types/resort';
import { LiftTypeIcon } from './LiftTypeIcon';

const LIFT_LEGEND: { type: LiftType; desc: string }[] = [
  { type: 'gondola', desc: '红·封闭吊厢与双层站房' },
  { type: 'chair_lift', desc: '青·开放吊椅与敞篷站台' },
  { type: 'mixed_lift', desc: '橙·红厢/青椅交替混挂' },
  { type: 'magic_carpet', desc: '紫·贴地传送魔毯' },
];

const SLOPE_LEGEND = [
  { label: '< 9° 缓坡', color: '#22c55e' },
  { label: '9–15° 初中级', color: '#0ea5e9' },
  { label: '15–21° 中级', color: '#facc15' },
  { label: '21–27° 陡坡', color: '#f97316' },
  { label: '27–33° 黑道陡崖', color: '#e11d48' },
  { label: '> 33° 极限地形', color: '#9333ea' },
];

export function InfoModal() {
  const open = useSkiMapStore((s) => s.infoOpen);
  const manifest = useSkiMapStore((s) => s.manifest);
  const resortData = useSkiMapStore((s) => s.resortData);
  const currentResortId = useSkiMapStore((s) => s.currentResortId);
  const cachedResorts = useSkiMapStore((s) => s.cachedResorts);
  const setInfoOpen = useSkiMapStore((s) => s.setInfoOpen);
  const markResortCached = useSkiMapStore((s) => s.markResortCached);
  const markResortOffline = useSkiMapStore((s) => s.markResortOffline);

  const [caching, setCaching] = useState(false);
  const [cacheFailed, setCacheFailed] = useState(false);

  if (!open) return null;

  const isCached = Boolean(cachedResorts[currentResortId]);
  const currentEntry = manifest?.resorts.find((r) => r.id === currentResortId);
  const resort = currentEntry ?? resortData;
  const resortName = resort ? getResortDisplayName(resort) : '当前雪场';

  const handleCacheOffline = async () => {
    setCaching(true);
    // Cache the set that is on screen; the manifest is only used before the resort has opened
    const files = getLoadedResortFiles(currentResortId) ?? currentEntry?.files;
    setCacheFailed(false);
    const ok = await cacheResortForOffline(currentResortId, files);
    markResortCached(currentResortId, ok);
    markResortOffline(currentResortId, ok || (await isResortAvailableOffline(currentResortId)));
    setCacheFailed(!ok);
    setCaching(false);
  };

  return (
    <div className="modal-backdrop" onClick={() => setInfoOpen(false)}>
      <div className="info-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <h3>图例、离线缓存与数据许可</h3>
          <button type="button" className="icon-close" onClick={() => setInfoOpen(false)} aria-label="关闭弹窗">
            <X size={18} />
          </button>
        </div>

        <div className="info-section">
          <h4>索道类型与 3D 造型图例</h4>
          <div className="legend-grid">
            {LIFT_LEGEND.map((item) => {
              const meta = getLiftMeta(item.type);
              return (
                <div key={item.type} className="legend-item">
                  <span className="legend-lift-badge" style={{ backgroundColor: meta.badgeBg }}>
                    <LiftTypeIcon type={item.type} size={13} />
                  </span>
                  <span>{item.desc}</span>
                </div>
              );
            })}
            <div className="legend-item">
              <span className="legend-line is-idle-lift" />
              <span>虚线·规划中/在建/停用的缆车（不能乘坐）</span>
            </div>
          </div>
        </div>

        <div className="info-section">
          <h4>雪道形态与特色设施图例</h4>
          <div className="legend-grid">
            <div className="legend-item">
              <span className="legend-line is-solid" />
              <span>实线·常规压雪道</span>
            </div>
            <div className="legend-item">
              <span className="legend-line is-ungroomed" />
              <span>长虚线·道内不压雪</span>
            </div>
            <div className="legend-item">
              <span className="legend-line is-dashed" />
              <span>短虚线·野雪/道外路线</span>
            </div>
            <div className="legend-item">
              <span className="legend-line is-mogul" />
              <span>短点段·蘑菇道</span>
            </div>
            <div className="legend-item">
              <span className="legend-swatch" style={{ backgroundColor: '#f97316' }} />
              <span>橙色·地形公园 / U型池</span>
            </div>
            <div className="legend-item">
              <span className="legend-swatch" style={{ backgroundColor: '#f59e0b' }} />
              <span>金色站房·缆车中转站</span>
            </div>
            {resortData?.gladeZones && resortData.gladeZones.length > 0 && (
              <div className="legend-item">
                <span className="legend-swatch is-glade" />
                <span>绿斜纹·林间野雪（小树林）</span>
              </div>
            )}
          </div>
        </div>

        <div className="info-section">
          <h4>实时坡度热力图例</h4>
          <div className="legend-grid">
            {SLOPE_LEGEND.map((item) => (
              <div key={item.label} className="legend-item">
                <span className="legend-swatch" style={{ backgroundColor: item.color }} />
                <span>{item.label}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="info-section">
          <h4>雪山离线缓存（PWA）</h4>
          <p className="info-desc">
            提前缓存当前雪场的 3D 地形网格与雪道数据（约{' '}
            {currentEntry ? `${(currentEntry.bundleBytes / 1024 / 1024).toFixed(2)} MB` : '2.5 MB'}
            ），在雪场山顶信号弱时依然可秒开查看。在 iOS Safari 中点击底部 <Share size={12} /> →「添加到主屏幕」可全屏像原生 App 一样使用。
          </p>
          <button
            type="button"
            className={`primary-btn ${isCached ? 'is-done' : ''}`}
            disabled={caching}
            onClick={handleCacheOffline}
          >
            {isCached ? (
              <>
                <Check size={15} /> {resortName} 已缓存可离线使用
              </>
            ) : caching ? (
              '正在写入本地缓存…'
            ) : (
              <>
                <Download size={15} /> 离线缓存 {resortName}
              </>
            )}
          </button>
          {cacheFailed && !isCached && (
            <p className="info-warn" role="alert">
              没缓存完：网络断了或太慢。联网后再点一次，已下载的部分不用重新下。
            </p>
          )}
        </div>

        <div className="info-section">
          <h4>手势操作提示</h4>
          <ul className="tips-list">
            <li>单指拖动：360° 旋转雪山视角；双指捏合：缩放；双指拖动：平移山体。</li>
            <li>轻点任意雪道或缆车：高亮并展示 3D 长度、坡度、落差及关联换乘。</li>
            <li>在底部海拔剖面图左右滑动手指：3D 山体上同步移动立体游标查看瞬时坡度。</li>
          </ul>
        </div>

        <div className="info-section attribution">
          <h4>数据许可与署名（ODbL）</h4>
          <p>
            {manifest?.attribution ??
              'Data from OpenSkiData / OpenSkiMap.org, © OpenStreetMap contributors (ODbL), Skimap.org, Who\'s On First; Elevation via Mapterhorn (Copernicus GLO-30). U.S. orthoimagery: USDA, USGS The National Map. Contains modified Copernicus Sentinel data 2026.'}{' '}
            Satellite imagery © Esri World Imagery. Weather forecast by Open-Meteo.com (CC BY 4.0).
          </p>
        </div>
      </div>
    </div>
  );
}
