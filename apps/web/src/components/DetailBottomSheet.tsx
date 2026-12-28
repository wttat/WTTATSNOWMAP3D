import { useId, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Flame, Moon, Mountain, Ruler, Shield, Sun, TrendingDown, Users, X } from 'lucide-react';
import { getRunDisplayNames } from '../displayNames';
import { getActiveTerrainGrid } from '../engine/activeTerrainSampler';
import { DIFFICULTY_META, getLiftMeta, getSlopeAccentColor, slopeDegToHex } from '../engine/colors';
import { trueNorthGridBearingDeg } from '../engine/projection';
import {
  computeDaySunSchedule,
  computeRunSunExposure,
  computeSolarPosition,
  createSunTerrain,
  formatHourHHMM,
  formatRunSunExposure,
} from '../engine/solar';
import { getLiftStatusLabel } from '../liftStatus';
import { getResortLocalTime } from '../resortTime';
import { useSkiMapStore } from '../store/useSkiMapStore';
import { LiftTypeIcon } from './LiftTypeIcon';
import { ProfileChart } from './ProfileChart';

export function DetailBottomSheet() {
  const selectedRunId = useSkiMapStore((s) => s.selectedRunId);
  return <SelectedDetailSheet key={selectedRunId} selectedRunId={selectedRunId} />;
}

function formatTrackLength(meters: number): string {
  return meters >= 1000 ? `${(meters / 1000).toFixed(2)} km` : `${meters} m`;
}

function SelectedDetailSheet({ selectedRunId }: { selectedRunId: string | null }) {
  const [collapsed, setCollapsed] = useState(false);
  const runDetailsId = useId();
  const runPreviewId = useId();
  const resortData = useSkiMapStore((s) => s.resortData);
  const selectedLiftId = useSkiMapStore((s) => s.selectedLiftId);
  const selectedGladeId = useSkiMapStore((s) => s.selectedGladeId);
  const sunMode = useSkiMapStore((s) => s.sunMode);
  const sunDateIso = useSkiMapStore((s) => s.sunDateIso);
  const sunHour = useSkiMapStore((s) => s.sunHour);
  const setSunMode = useSkiMapStore((s) => s.setSunMode);
  const setSunHour = useSkiMapStore((s) => s.setSunHour);
  const profileCursorIndex = useSkiMapStore((s) => s.profileCursorIndex);
  const setProfileCursorIndex = useSkiMapStore((s) => s.setProfileCursorIndex);
  const selectRun = useSkiMapStore((s) => s.selectRun);
  const selectLift = useSkiMapStore((s) => s.selectLift);
  const clearSelection = useSkiMapStore((s) => s.clearSelection);

  const selectedRun =
    resortData && selectedRunId ? resortData.runs.find((r) => r.id === selectedRunId) ?? null : null;
  const officialSpecs = selectedRun?.officialSpecs;
  const hasDifferentOfficialDifficulty =
    officialSpecs !== undefined && officialSpecs.difficulty !== selectedRun?.difficulty;
  const selectedLift =
    resortData && selectedLiftId ? resortData.lifts.find((l) => l.id === selectedLiftId) ?? null : null;
  const liftStatusLabel = selectedLift ? getLiftStatusLabel(selectedLift) : null;
  const selectedGlade =
    resortData && selectedGladeId && resortData.gladeZones
      ? resortData.gladeZones.find((g) => g.id === selectedGladeId) ?? null
      : null;

  const sunExposure = useMemo(() => {
    if (!resortData || !selectedRun) return null;
    const now = getResortLocalTime(new Date(), resortData.timeZone);
    const dateIso = sunMode ? sunDateIso : now.dateIso;
    let effectiveHour = sunMode ? sunHour : now.hour;
    let prefix = sunMode ? formatHourHHMM(effectiveHour) : '当前';

    const grid = getActiveTerrainGrid();
    if (!grid) return null;
    const { centerLat, centerLng, utmZone, verticalExaggeration } = resortData.projection;
    let solar = computeSolarPosition(centerLat, centerLng, dateIso, effectiveHour, resortData.timeZone);

    // At night with the simulator off, show the resort's own solar noon so skiers can plan runs.
    if (!sunMode && !solar.isDaylight) {
      effectiveHour = computeDaySunSchedule(centerLat, centerLng, dateIso, resortData.timeZone).solarNoonHour;
      prefix = '正午参考';
      solar = computeSolarPosition(centerLat, centerLng, dateIso, effectiveHour, resortData.timeZone);
    }

    const terrain = createSunTerrain(grid, verticalExaggeration, trueNorthGridBearingDeg(centerLat, centerLng, utmZone));
    const res = computeRunSunExposure(selectedRun, solar, terrain);
    return { ...res, text: formatRunSunExposure(res), prefix, targetHour: effectiveHour };
  }, [resortData, selectedRun, sunMode, sunDateIso, sunHour]);

  if (!resortData || (!selectedRun && !selectedLift && !selectedGlade)) return null;

  const runNames = selectedRun && getRunDisplayNames(selectedRun, resortData.id);

  return (
    <section
      className={`bottom-sheet lg-surface${selectedRun ? ' is-run' : ''}${collapsed ? ' is-collapsed' : ''}`}
      aria-label="雪道或缆车详情"
    >
      {!selectedRun && <div className="sheet-handle" />}

      {selectedRun && runNames && (
        <div className="sheet-head">
          {!collapsed && (
            <div className="sheet-title-wrap">
              <h2 className="sheet-title">{runNames.title}</h2>
              {runNames.subtitle && <p className="sheet-subtitle">{runNames.subtitle}</p>}
            </div>
          )}
          <div className="sheet-actions">
            <button
              type="button"
              className="sheet-toggle"
              onClick={() => setCollapsed((prev) => !prev)}
              aria-controls={runDetailsId}
              aria-expanded={!collapsed}
              aria-label={collapsed ? '还原雪道详情' : '收起雪道详情'}
              aria-describedby={collapsed ? runPreviewId : undefined}
              title={collapsed ? '还原雪道详情' : undefined}
            >
              <span className="sheet-preview" id={runPreviewId} hidden={!collapsed}>
                <span className="sheet-preview-heading">
                  <strong className="sheet-preview-title">{runNames.title}</strong>
                  <span className="sheet-preview-grade">
                    （{hasDifferentOfficialDifficulty && '地图分级：'}{selectedRun.difficultyCn}）
                  </span>
                </span>
                <span className="sheet-preview-stats">
                  <span className="is-length">3D 长度 <strong>{formatTrackLength(selectedRun.metrics.length3dM)}</strong></span>
                  <span className="is-max-slope">最大 <strong>{selectedRun.metrics.maxSlopeDeg}°</strong></span>
                  <span className="is-avg-slope">均坡 <strong>{selectedRun.metrics.avgSlopeDeg}°</strong></span>
                </span>
              </span>
              {collapsed ? (
                <ChevronUp size={16} aria-hidden="true" />
              ) : (
                <>
                  <ChevronDown size={16} aria-hidden="true" /> 收起
                </>
              )}
            </button>
            <button type="button" className="icon-close" onClick={clearSelection} aria-label="关闭详情">
              <X size={18} />
            </button>
          </div>
        </div>
      )}

      {/* Keep the profile mounted so minimizing does not interrupt an active flythrough. */}
      {selectedRun && (
        <div className="sheet-content" id={runDetailsId} hidden={collapsed}>
          <div className="badge-row run-badges">
            <span
              className="diff-badge"
              style={{
                backgroundColor: (DIFFICULTY_META[selectedRun.difficulty] ?? DIFFICULTY_META.intermediate).hex,
              }}
            >
              {hasDifferentOfficialDifficulty && '地图分级：'}
              {selectedRun.difficultyCn}
            </span>
            {selectedRun.isPark && <span className="park-badge">地形公园</span>}
            {selectedRun.grooming === 'ungroomed' && (
              <span className="groom-badge is-ungroomed">道内不压雪</span>
            )}
            {selectedRun.grooming === 'backcountry' && (
              <span className="groom-badge is-bc">野雪·道外</span>
            )}
            {selectedRun.grooming === 'mogul' && (
              <span className="groom-badge is-mogul">蘑菇道</span>
            )}
            {selectedRun.grooming === 'classic' && !selectedRun.isPark && (
              <span className="groom-badge is-classic">压雪道</span>
            )}
            {selectedRun.isConnection && <span className="seg-badge">连接道</span>}
            {selectedRun.isLit && (
              <span className="lit-badge">
                <Moon size={11} /> 夜场灯光
              </span>
            )}
            {sunExposure && (
              <button
                type="button"
                className={`sun-exp-badge is-${sunExposure.status}`}
                onClick={() => {
                  setSunHour(sunExposure.targetHour);
                  setSunMode(true);
                  clearSelection();
                }}
                title="点击进入 3D 太阳光影模拟"
              >
                <Sun size={11} /> {sunExposure.prefix} {sunExposure.text}
              </button>
            )}
            {selectedRun.segments.length > 1 && (
              <span className="seg-badge">{selectedRun.segments.length} 段组合</span>
            )}
          </div>
          {officialSpecs && (
            <>
              <h3 className="run-metrics-heading">全线数据</h3>
              <dl className="metrics-grid official-metrics-grid">
                <div className="metric-card">
                  <dt className="metric-label">全长</dt>
                  <dd className="metric-val">{officialSpecs.lengthM} m</dd>
                </div>
                <div className="metric-card">
                  <dt className="metric-label">垂直落差</dt>
                  <dd className="metric-val">{officialSpecs.verticalDropM} m</dd>
                </div>
                <div className="metric-card">
                  <dt className="metric-label">最大坡度</dt>
                  <dd className="metric-val">{officialSpecs.maxSlopeDeg}°</dd>
                </div>
              </dl>
              {hasDifferentOfficialDifficulty && (
                <p className="run-metrics-note">全线分级：{DIFFICULTY_META[officialSpecs.difficulty].short}</p>
              )}
              {officialSpecs.mapCoverageIncomplete && (
                <p className="run-metrics-note">地图线路未覆盖雪场全线，剖面仅显示已绘制路段。</p>
              )}
              <h3 className="run-metrics-heading">3D 线路</h3>
            </>
          )}

          <div className="metrics-grid">
            <div className="metric-card">
              <span className="metric-label">
                <Ruler size={12} /> 3D 长度
              </span>
              <strong className="metric-val">
                {formatTrackLength(selectedRun.metrics.length3dM)}
              </strong>
            </div>

            <div className="metric-card">
              <span className="metric-label">
                <TrendingDown size={12} /> 垂直落差
              </span>
              <strong className="metric-val">{selectedRun.metrics.verticalDropM} m</strong>
            </div>

            <div className="metric-card">
              <span className="metric-label">
                <Mountain size={12} /> 平均坡度
              </span>
              <strong
                className="metric-val"
                style={{ color: getSlopeAccentColor(slopeDegToHex(selectedRun.metrics.avgSlopeDeg)) }}
              >
                {selectedRun.metrics.avgSlopeDeg}°
                <small> ({selectedRun.metrics.avgSlopePct}%)</small>
              </strong>
            </div>

            <div className="metric-card">
              <span className="metric-label">
                <Flame size={12} /> 最大坡度
              </span>
              <strong
                className="metric-val"
                style={{ color: getSlopeAccentColor(slopeDegToHex(selectedRun.metrics.maxSlopeDeg)) }}
              >
                {selectedRun.metrics.maxSlopeDeg}°
                <small> ({selectedRun.metrics.maxSlopePct}%)</small>
              </strong>
            </div>
          </div>

          <div className="elev-bar">
            <span>起点海拔 {selectedRun.metrics.maxElevM}m</span>
            <span className="elev-arrow">→</span>
            <span>终点海拔 {selectedRun.metrics.minElevM}m</span>
            {selectedRun.metrics.avgWidthM !== undefined && (
              <>
                <span className="meta-divider">·</span>
                <strong className="width-inline">平均道宽 {selectedRun.metrics.avgWidthM}m</strong>
              </>
            )}
          </div>

          <ProfileChart
            profile={selectedRun.profile}
            activeIndex={profileCursorIndex}
            onChangeIndex={setProfileCursorIndex}
          />

          {selectedRun.servedByLiftIds.length > 0 && (
            <div className="related-row">
              <span className="related-label">可搭乘缆车：</span>
              <div className="related-chips">
                {selectedRun.servedByLiftIds.map((lid) => {
                  const lift = resortData.lifts.find((l) => l.id === lid);
                  if (!lift) return null;
                  const liftMeta = getLiftMeta(lift.type);
                  return (
                    <button
                      key={lid}
                      type="button"
                      className="related-chip lift"
                      style={{ color: liftMeta.badgeBg, borderColor: `${liftMeta.hex}55` }}
                      onClick={() => selectLift(lid)}
                    >
                      <LiftTypeIcon type={lift.type} size={12} />
                      {lift.nameZh.replace(/（.*）/, '')}
                      <span className="chip-type-tag">{liftMeta.short}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {selectedLift && (
        <div className="sheet-content">
          <div className="sheet-head">
            <div className="sheet-title-wrap">
              <div className="badge-row">
                <span
                  className="diff-badge"
                  style={{ backgroundColor: getLiftMeta(selectedLift.type).badgeBg }}
                >
                  <LiftTypeIcon type={selectedLift.type} size={12} /> {getLiftMeta(selectedLift.type).label}
                </span>
                {selectedLift.occupancy && (
                  <span className="seg-badge">
                    <Users size={11} /> {selectedLift.occupancy} 人座
                  </span>
                )}
                {selectedLift.hasBubble && (
                  <span className="seg-badge">
                    <Shield size={11} /> 防风罩
                  </span>
                )}
                {selectedLift.isHeated && <span className="lit-badge">座椅加热</span>}
                {liftStatusLabel && <span className="seg-badge is-idle">{liftStatusLabel}</span>}
              </div>
              <h2 className="sheet-title">{selectedLift.nameZh}</h2>
              {selectedLift.nameEn && <p className="sheet-subtitle">{selectedLift.nameEn}</p>}
              {liftStatusLabel && (
                <p className="run-metrics-note">
                  OpenStreetMap 标注为{liftStatusLabel}，目前不能乘坐：不计入缆车数，也不算作雪道的可搭乘缆车。
                </p>
              )}
            </div>
            <button type="button" className="icon-close" onClick={clearSelection} aria-label="关闭详情">
              <X size={18} />
            </button>
          </div>

          <div className="metrics-grid">
            <div className="metric-card">
              <span className="metric-label">斜距长度</span>
              <strong className="metric-val">
                {formatTrackLength(selectedLift.metrics.length3dM)}
              </strong>
            </div>
            <div className="metric-card">
              <span className="metric-label">垂直爬升</span>
              <strong className="metric-val">+{selectedLift.metrics.verticalRiseM} m</strong>
            </div>
            <div className="metric-card">
              <span className="metric-label">平均仰角</span>
              <strong className="metric-val">{selectedLift.metrics.avgSlopeDeg}°</strong>
            </div>
            <div className="metric-card">
              <span className="metric-label">支撑塔架</span>
              <strong className="metric-val">
                {liftStatusLabel
                  ? '尚未建成'
                  : selectedLift.pylons.length > 0
                    ? `${selectedLift.pylons.length} 座`
                    : '贴地魔毯'}
              </strong>
            </div>
          </div>

          <div className="station-route">
            <div className="station-stop">
              <span className="station-role">底站</span>
              <strong className="station-name">
                {selectedLift.bottomStation.name ?? `${selectedLift.bottomStation.elevM}m`}
              </strong>
              {selectedLift.bottomStation.name && (
                <span className="station-elev">{selectedLift.bottomStation.elevM}m</span>
              )}
            </div>

            {selectedLift.midStations?.map((mid, idx) => {
              const modeLabel =
                mid.entry && mid.exit
                  ? '可上下客'
                  : mid.entry
                    ? '仅上客'
                    : mid.exit
                      ? '仅下客'
                      : null;
              return (
                <div key={idx} className="station-stop-wrap">
                  <span className="elev-arrow">↗</span>
                  <div className="station-stop is-mid">
                    <span className="station-role">中转站</span>
                    <strong className="station-name">{mid.name ?? '中站'}</strong>
                    <span className="station-elev">
                      {mid.elevM}m{modeLabel ? ` · ${modeLabel}` : ''}
                    </span>
                  </div>
                </div>
              );
            })}

            <span className="elev-arrow">↗</span>
            <div className="station-stop">
              <span className="station-role">顶站</span>
              <strong className="station-name">
                {selectedLift.topStation.name ?? `${selectedLift.topStation.elevM}m`}
              </strong>
              {selectedLift.topStation.name && (
                <span className="station-elev">{selectedLift.topStation.elevM}m</span>
              )}
            </div>
          </div>

          {selectedLift.servesRunIds.length > 0 && (
            <div className="related-row">
              <span className="related-label">上站可达雪道 ({selectedLift.servesRunIds.length})：</span>
              <div className="related-chips">
                {selectedLift.servesRunIds.map((rid) => {
                  const run = resortData.runs.find((r) => r.id === rid);
                  if (!run) return null;
                  const diffHex = (DIFFICULTY_META[run.difficulty] ?? DIFFICULTY_META.intermediate).hex;
                  return (
                    <button
                      key={rid}
                      type="button"
                      className="related-chip"
                      onClick={() => selectRun(rid)}
                    >
                      <span className="chip-dot" style={{ backgroundColor: diffHex }} />
                      {getRunDisplayNames(run, resortData.id).title}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {selectedGlade && (
        <div className="sheet-content">
          <div className="sheet-head">
            <div className="sheet-title-wrap">
              <div className="badge-row">
                <span className="glade-badge">🌲 林间野雪（小树林）</span>
                <span
                  className="diff-badge"
                  style={{
                    backgroundColor: (DIFFICULTY_META[selectedGlade.difficulty] ?? DIFFICULTY_META.advanced).hex,
                  }}
                >
                  {selectedGlade.difficultyCn}
                </span>
                <span className="seg-badge">林冠覆盖 {selectedGlade.forestCanopyPct}%</span>
              </div>
              <h2 className="sheet-title">{selectedGlade.nameZh}</h2>
              {selectedGlade.nameEn && <p className="sheet-subtitle">{selectedGlade.nameEn}</p>}
            </div>
            <button type="button" className="icon-close" onClick={clearSelection} aria-label="关闭详情">
              <X size={18} />
            </button>
          </div>

          <div className="metrics-grid">
            <div className="metric-card">
              <span className="metric-label">林区面积</span>
              <strong className="metric-val">{selectedGlade.areaHa} 公顷</strong>
            </div>
            <div className="metric-card">
              <span className="metric-label">垂直落差</span>
              <strong className="metric-val">
                {Math.max(0, selectedGlade.maxElevM - selectedGlade.minElevM)} m
              </strong>
            </div>
            <div className="metric-card">
              <span className="metric-label">平均坡度</span>
              <strong
                className="metric-val"
                style={{ color: slopeDegToHex(selectedGlade.avgSlopeDeg) }}
              >
                {selectedGlade.avgSlopeDeg}°
              </strong>
            </div>
            <div className="metric-card">
              <span className="metric-label">95% 最大坡</span>
              <strong
                className="metric-val"
                style={{ color: slopeDegToHex(selectedGlade.maxSlopeDeg) }}
              >
                {selectedGlade.maxSlopeDeg}°
              </strong>
            </div>
          </div>

          <div className="elev-bar">
            <span>上沿海拔 {selectedGlade.maxElevM}m</span>
            <span className="elev-arrow">→</span>
            <span>下沿海拔 {selectedGlade.minElevM}m</span>
          </div>

          {selectedGlade.entryHint && <div className="glade-entry-note">切入参考：{selectedGlade.entryHint}</div>}

          {selectedGlade.adjacentRuns.length > 0 && (
            <div className="related-row">
              <span className="related-label">相邻衔接雪道：</span>
              <div className="related-chips">
                {selectedGlade.adjacentRuns.map((rName) => {
                  const run = resortData.runs.find((r) => r.nameZh === rName);
                  const { title } = getRunDisplayNames(run ?? { code: '', nameZh: rName, nameEn: '' }, resortData.id);
                  if (!run) return <span key={rName} className="related-chip">{title}</span>;
                  const diffHex = (DIFFICULTY_META[run.difficulty] ?? DIFFICULTY_META.intermediate).hex;
                  return (
                    <button
                      key={run.id}
                      type="button"
                      className="related-chip"
                      onClick={() => selectRun(run.id)}
                    >
                      <span className="chip-dot" style={{ backgroundColor: diffHex }} />
                      {title}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {selectedGlade.servedByLiftIds.length > 0 && (
            <div className="related-row">
              <span className="related-label">可搭乘缆车：</span>
              <div className="related-chips">
                {selectedGlade.servedByLiftIds.map((lid) => {
                  const lift = resortData.lifts.find((l) => l.id === lid);
                  if (!lift) return null;
                  const liftMeta = getLiftMeta(lift.type);
                  return (
                    <button
                      key={lid}
                      type="button"
                      className="related-chip lift"
                      style={{ color: liftMeta.badgeBg, borderColor: `${liftMeta.hex}55` }}
                      onClick={() => selectLift(lid)}
                    >
                      <LiftTypeIcon type={lift.type} size={12} />
                      {lift.nameZh.replace(/（.*）/, '')}
                      <span className="chip-type-tag">{liftMeta.short}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="glade-disclaimer">
            地图范围仅供参考，实际开放与安全边界以雪场巡逻队当日现场公告为准。
          </div>
        </div>
      )}
    </section>
  );
}
