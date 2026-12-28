import { useMemo, useState } from 'react';
import { Moon, Search, X } from 'lucide-react';
import { getResortDisplayName, getRunDisplayNames } from '../displayNames';
import { DIFFICULTY_META, getLiftMeta, slopeDegToHex } from '../engine/colors';
import { getLiftStatusLabel, isLiftOperating } from '../liftStatus';
import { useSkiMapStore } from '../store/useSkiMapStore';
import { LiftTypeIcon } from './LiftTypeIcon';

type SortKey = 'length' | 'maxSlope' | 'drop' | 'difficulty';

export function DirectoryDrawer() {
  const open = useSkiMapStore((s) => s.directoryOpen);
  const resortData = useSkiMapStore((s) => s.resortData);
  const setDirectoryOpen = useSkiMapStore((s) => s.setDirectoryOpen);
  const selectRun = useSkiMapStore((s) => s.selectRun);
  const selectLift = useSkiMapStore((s) => s.selectLift);

  const [tab, setTab] = useState<'runs' | 'lifts'>('runs');
  const [query, setQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('length');

  const filteredRuns = useMemo(() => {
    if (!resortData) return [];
    const q = query.trim().toLowerCase();
    const list = resortData.runs.filter((r) => {
      if (!q) return true;
      const tags = [
        r.isPark ? '公园 地形公园 park' : '',
        r.grooming === 'ungroomed' ? '不压雪 道内不压雪 野雪 ungroomed' : '',
        r.grooming === 'backcountry' ? '野雪 道外 backcountry' : '',
        r.grooming === 'mogul' ? '蘑菇 mogul' : '',
        r.grooming === 'classic' ? '压雪' : '',
      ].join(' ');
      return (
        r.nameZh.toLowerCase().includes(q) ||
        r.nameEn.toLowerCase().includes(q) ||
        r.code.toLowerCase().includes(q) ||
        getRunDisplayNames(r, resortData.id).title.toLowerCase().includes(q) ||
        tags.includes(q)
      );
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'length') return b.metrics.length3dM - a.metrics.length3dM;
      if (sortBy === 'maxSlope') return b.metrics.maxSlopeDeg - a.metrics.maxSlopeDeg;
      if (sortBy === 'drop') return b.metrics.verticalDropM - a.metrics.verticalDropM;
      return (
        (DIFFICULTY_META[b.difficulty]?.order ?? 2) - (DIFFICULTY_META[a.difficulty]?.order ?? 2)
      );
    });
  }, [resortData, query, sortBy]);

  const filteredLifts = useMemo(() => {
    if (!resortData) return [];
    const q = query.trim().toLowerCase();
    // Working lifts first; proposed or disused ones follow in their original order.
    const ordered = [...resortData.lifts].sort((a, b) => Number(!isLiftOperating(a)) - Number(!isLiftOperating(b)));
    return ordered.filter((l) => {
      if (!q) return true;
      const stationNames = [
        l.bottomStation.name ?? '',
        l.topStation.name ?? '',
        ...(l.midStations?.map((m) => m.name ?? '中站 中转站') ?? []),
      ]
        .join(' ')
        .toLowerCase();
      return (
        l.nameZh.toLowerCase().includes(q) ||
        l.nameEn.toLowerCase().includes(q) ||
        stationNames.includes(q)
      );
    });
  }, [resortData, query]);

  if (!open || !resortData) return null;

  return (
    <div className="modal-backdrop" onClick={() => setDirectoryOpen(false)}>
      <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <div>
            <h3>{getResortDisplayName(resortData)} · 雪道与缆车清单</h3>
            <p className="drawer-sub">{resortData.tagline}</p>
          </div>
          <button type="button" className="icon-close" onClick={() => setDirectoryOpen(false)} aria-label="关闭清单">
            <X size={18} />
          </button>
        </div>

        <div className="drawer-toolbar">
          <div className="sub-tabs">
            <button
              type="button"
              className={`sub-tab ${tab === 'runs' ? 'is-active' : ''}`}
              onClick={() => setTab('runs')}
            >
              雪道 ({resortData.runs.length})
            </button>
            <button
              type="button"
              className={`sub-tab ${tab === 'lifts' ? 'is-active' : ''}`}
              onClick={() => setTab('lifts')}
            >
              缆车/魔毯 ({resortData.summary.liftCount})
            </button>
          </div>

          <div className="search-box">
            <Search size={14} />
            <input
              type="search"
              placeholder="搜索道名、编号或缆车…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          {tab === 'runs' && (
            <div className="sort-row">
              <span>排序：</span>
              {(
                [
                  ['length', '3D 长度'],
                  ['maxSlope', '最大坡度'],
                  ['drop', '落差'],
                  ['difficulty', '难度'],
                ] as [SortKey, string][]
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`sort-pill ${sortBy === key ? 'is-active' : ''}`}
                  onClick={() => setSortBy(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="drawer-list">
          {tab === 'runs'
            ? filteredRuns.map((run) => {
                const meta = DIFFICULTY_META[run.difficulty] ?? DIFFICULTY_META.intermediate;
                return (
                  <button
                    key={run.id}
                    type="button"
                    className="dir-item"
                    onClick={() => selectRun(run.id)}
                  >
                    <span
                      className="dir-dot"
                      style={{ backgroundColor: run.isPark ? '#f97316' : meta.hex }}
                    />
                    <div className="dir-main">
                      <div className="dir-name">
                        {getRunDisplayNames(run, resortData.id).title}
                        {run.isPark && <span className="dir-tag is-park">公园</span>}
                        {run.grooming === 'ungroomed' && <span className="dir-tag is-ungroomed">不压雪</span>}
                        {run.grooming === 'backcountry' && <span className="dir-tag is-bc">野雪</span>}
                        {run.grooming === 'mogul' && <span className="dir-tag is-mogul">蘑菇</span>}
                        {run.isLit && <Moon size={12} className="lit-inline" />}
                      </div>
                      <div className="dir-meta">
                        {meta.label} · 落差 {run.metrics.verticalDropM}m
                        {run.metrics.avgWidthM !== undefined ? ` · 宽 ${run.metrics.avgWidthM}m` : ''} · 均坡{' '}
                        {run.metrics.avgSlopeDeg}° · 最大{' '}
                        <span style={{ color: slopeDegToHex(run.metrics.maxSlopeDeg), fontWeight: 600 }}>
                          {run.metrics.maxSlopeDeg}°
                        </span>
                      </div>
                    </div>
                    <span className="dir-right">
                      {run.metrics.length3dM >= 1000
                        ? `${(run.metrics.length3dM / 1000).toFixed(2)}km`
                        : `${run.metrics.length3dM}m`}
                    </span>
                  </button>
                );
              })
            : filteredLifts.map((lift) => {
                const meta = getLiftMeta(lift.type);
                const statusLabel = getLiftStatusLabel(lift);
                return (
                  <button
                    key={lift.id}
                    type="button"
                    className={`dir-item${statusLabel ? ' is-idle' : ''}`}
                    onClick={() => selectLift(lift.id)}
                  >
                    <span className="dir-lift-icon" style={{ backgroundColor: meta.badgeBg }}>
                      <LiftTypeIcon type={lift.type} size={14} />
                    </span>
                    <div className="dir-main">
                      <div className="dir-name">
                        {lift.nameZh}
                        {statusLabel && <span className="dir-tag is-idle">{statusLabel}</span>}
                        {lift.midStations && lift.midStations.length > 0 && (
                          <span className="dir-tag is-mid">含中站</span>
                        )}
                      </div>
                      <div className="dir-meta">
                        {meta.label} · 爬升 +{lift.metrics.verticalRiseM}m ·{' '}
                        {statusLabel ? '暂不能乘坐' : `可达 ${lift.servesRunIds.length} 道`}
                        {lift.bottomStation.name || lift.topStation.name
                          ? ` · ${lift.bottomStation.name ?? '底站'} → ${lift.topStation.name ?? '顶站'}`
                          : ''}
                      </div>
                    </div>
                    <span className="dir-right">{lift.metrics.length3dM}m</span>
                  </button>
                );
              })}
        </div>
      </div>
    </div>
  );
}
