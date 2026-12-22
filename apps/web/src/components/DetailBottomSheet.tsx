import { useMemo } from 'react';
import { Flame, Moon, Mountain, Ruler, Shield, Sun, TrendingDown, Users, X } from 'lucide-react';
import { sampleActiveTerrainHeight } from '../engine/activeTerrainSampler';
import { DIFFICULTY_META, getLiftMeta, slopeDegToHex } from '../engine/colors';
import { computeRunSunExposure, computeSolarPosition, formatHourHHMM } from '../engine/solar';
import { getResortLocalTime } from '../resortTime';
import { useSkiMapStore } from '../store/useSkiMapStore';
import { LiftTypeIcon } from './LiftTypeIcon';
import { ProfileChart } from './ProfileChart';

export function DetailBottomSheet() {
  const resortData = useSkiMapStore((s) => s.resortData);
  const selectedRunId = useSkiMapStore((s) => s.selectedRunId);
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
  const officialAttribution = resortData?.officialRunAttribution;
  const selectedLift =
    resortData && selectedLiftId ? resortData.lifts.find((l) => l.id === selectedLiftId) ?? null : null;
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

    let solar = computeSolarPosition(
      resortData.projection.centerLat,
      resortData.projection.centerLng,
      dateIso,
      effectiveHour,
      resortData.timeZone
    );

    // If checking at night while sun simulator is off, show midday reference so skiers can plan runs
    if (!sunMode && !solar.isDaylight) {
      effectiveHour = 12.5;
      prefix = '正午参考';
      solar = computeSolarPosition(
        resortData.projection.centerLat,
        resortData.projection.centerLng,
        dateIso,
        effectiveHour,
        resortData.timeZone
      );
    }

    const res = computeRunSunExposure(selectedRun, solar, sampleActiveTerrainHeight);
    return { ...res, prefix, targetHour: effectiveHour };
  }, [resortData, selectedRun, sunMode, sunDateIso, sunHour]);

  if (!resortData || (!selectedRun && !selectedLift && !selectedGlade)) return null;

  return (
    <section className="bottom-sheet lg-surface" aria-label="雪道或缆车详情">
      <div className="sheet-handle" />

      {selectedRun && (
        <div className="sheet-content">
          <div className="sheet-head">
            <div className="sheet-title-wrap">
              <div className="badge-row">
                <span
                  className="diff-badge"
                  style={{
                    backgroundColor: (DIFFICULTY_META[selectedRun.difficulty] ?? DIFFICULTY_META.intermediate).hex,
                  }}
                >
                  {officialSpecs?.mapCoverageIncomplete && '地图分级：'}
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
                    <Sun size={11} /> {sunExposure.prefix} {sunExposure.label}
                  </button>
                )}
                {selectedRun.segments.length > 1 && (
                  <span className="seg-badge">{selectedRun.segments.length} 段组合</span>
                )}
              </div>
              <h2 className="sheet-title">{selectedRun.nameZh}</h2>
              {selectedRun.nameEn && <p className="sheet-subtitle">{selectedRun.nameEn}</p>}
            </div>
            <button type="button" className="icon-close" onClick={clearSelection} aria-label="关闭详情">
              <X size={18} />
            </button>
          </div>

          {officialSpecs && (
            <>
              <h3 className="run-metrics-heading">雪场标称</h3>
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
              <p className="run-metrics-note">
                雪场分级：{DIFFICULTY_META[officialSpecs.difficulty].short}
                {officialSpecs.mapCoverageIncomplete && '（全线）'}
              </p>
              {officialAttribution && (
                <p className="run-metrics-note">
                  参数来源：<a href={officialAttribution.metrics.url} target="_blank" rel="noopener noreferrer">
                    {officialAttribution.metrics.source}
                  </a>
                  （发布 {officialAttribution.metrics.publishedAt}，核对 {officialAttribution.metrics.checkedAt}）<br />
                  分级来源：{officialAttribution.difficulty.source}，核对 {officialAttribution.difficulty.checkedAt}
                </p>
              )}
              {officialSpecs.mapCoverageIncomplete && (
                <p className="run-metrics-note">地图线路未覆盖雪场全线；地图估算和剖面仅对应已绘制部分。</p>
              )}
              <h3 className="run-metrics-heading">地图估算</h3>
            </>
          )}

          <div className="metrics-grid">
            <div className="metric-card">
              <span className="metric-label">
                <Ruler size={12} /> 3D 长度
              </span>
              <strong className="metric-val">
                {selectedRun.metrics.length3dM >= 1000
                  ? `${(selectedRun.metrics.length3dM / 1000).toFixed(2)} km`
                  : `${selectedRun.metrics.length3dM} m`}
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
                style={{ color: slopeDegToHex(selectedRun.metrics.avgSlopeDeg) }}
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
                style={{ color: slopeDegToHex(selectedRun.metrics.maxSlopeDeg) }}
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

          {selectedRun.metrics.avgWidthM !== undefined && resortData.widthAttribution && (
            <div className="width-source-note">
              道宽来源：{resortData.widthAttribution.source}（{resortData.widthAttribution.date}）
            </div>
          )}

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
              </div>
              <h2 className="sheet-title">{selectedLift.nameZh}</h2>
              {selectedLift.nameEn && <p className="sheet-subtitle">{selectedLift.nameEn}</p>}
            </div>
            <button type="button" className="icon-close" onClick={clearSelection} aria-label="关闭详情">
              <X size={18} />
            </button>
          </div>

          <div className="metrics-grid">
            <div className="metric-card">
              <span className="metric-label">斜距长度</span>
              <strong className="metric-val">
                {selectedLift.metrics.length3dM >= 1000
                  ? `${(selectedLift.metrics.length3dM / 1000).toFixed(2)} km`
                  : `${selectedLift.metrics.length3dM} m`}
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
                {selectedLift.pylons.length > 0 ? `${selectedLift.pylons.length} 座` : '贴地魔毯'}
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
                      {run.nameZh}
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
                  if (!run) return <span key={rName} className="related-chip">{rName}</span>;
                  const diffHex = (DIFFICULTY_META[run.difficulty] ?? DIFFICULTY_META.intermediate).hex;
                  return (
                    <button
                      key={run.id}
                      type="button"
                      className="related-chip"
                      onClick={() => selectRun(run.id)}
                    >
                      <span className="chip-dot" style={{ backgroundColor: diffHex }} />
                      {run.nameZh}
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

          <div className="width-source-note">
            边界依据 Esri Z17 卫星林带与雪道净距交叉标定（示意范围），实际开放与安全边界以雪场巡逻队当日现场公告为准。
          </div>
        </div>
      )}
    </section>
  );
}
