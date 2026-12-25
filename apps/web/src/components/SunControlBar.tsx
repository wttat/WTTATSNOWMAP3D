import { useEffect, useMemo } from 'react';
import { Cloud, Pause, Play, RotateCcw, Sun, Sunrise, Sunset, X } from 'lucide-react';
import { formatUvMeta } from '../bridge/weather';
import {
  computeDaySunSchedule,
  computeSolarPosition,
  formatHourHHMM,
  getSolarSkiAdvice,
} from '../engine/solar';
import { useSkiMapStore } from '../store/useSkiMapStore';

export function SunControlBar() {
  const resortData = useSkiMapStore((s) => s.resortData);
  const resortWeather = useSkiMapStore((s) => s.resortWeather);
  const sunPanelOpen = useSkiMapStore((s) => s.sunPanelOpen);
  const sunDateIso = useSkiMapStore((s) => s.sunDateIso);
  const sunHour = useSkiMapStore((s) => s.sunHour);
  const sunPlaying = useSkiMapStore((s) => s.sunPlaying);
  const selectedRunId = useSkiMapStore((s) => s.selectedRunId);
  const selectedLiftId = useSkiMapStore((s) => s.selectedLiftId);
  const selectedGladeId = useSkiMapStore((s) => s.selectedGladeId);

  const setSunHour = useSkiMapStore((s) => s.setSunHour);
  const setSunDateIso = useSkiMapStore((s) => s.setSunDateIso);
  const setSunPlaying = useSkiMapStore((s) => s.setSunPlaying);
  const setSunMode = useSkiMapStore((s) => s.setSunMode);

  const schedule = useMemo(() => {
    if (!resortData) return null;
    return computeDaySunSchedule(
      resortData.projection.centerLat,
      resortData.projection.centerLng,
      sunDateIso,
      resortData.timeZone
    );
  }, [resortData, sunDateIso]);

  const solar = useMemo(() => {
    if (!resortData) return null;
    return computeSolarPosition(
      resortData.projection.centerLat,
      resortData.projection.centerLng,
      sunDateIso,
      sunHour,
      resortData.timeZone
    );
  }, [resortData, sunDateIso, sunHour]);

  // Smooth 8-second full-day timelapse animation across sunrise -> sunset
  useEffect(() => {
    if (!sunPlaying || !schedule) return;
    let rafId = 0;
    let last = performance.now();
    const minH = Math.max(5.5, schedule.sunriseHour - 0.6);
    const maxH = Math.min(20.5, schedule.sunsetHour + 0.8);
    const hoursPerSec = (maxH - minH) / 8.5;

    const step = (now: number) => {
      const dt = Math.min(0.08, (now - last) / 1000);
      last = now;
      const cur = useSkiMapStore.getState().sunHour;
      let next = cur + dt * hoursPerSec;
      if (next > maxH) next = minH;
      setSunHour(Number(next.toFixed(2)));
      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [sunPlaying, schedule, setSunHour]);

  if (!sunPanelOpen || !resortData || !schedule || !solar || selectedRunId || selectedLiftId || selectedGladeId) {
    return null;
  }

  // Match Open-Meteo hourly cloud cover, UV index & summit temp for this date & hour
  const matchedDay = resortWeather?.summit.daily.find((d) => d.date === sunDateIso) ?? resortWeather?.summit.daily[0];
  const roundedH = Math.max(0, Math.min(23, Math.round(sunHour)));
  const matchedHour = matchedDay?.hours.find((h) => h.hourNum === roundedH);
  const cloudPct = matchedHour ? matchedHour.cloudCoverPct : null;
  const hourTempC = matchedHour ? matchedHour.tempC : resortWeather?.summit.tempC ?? null;
  const hourUv = matchedHour ? matchedHour.uvIndex : null;
  const uvMeta = hourUv !== null ? formatUvMeta(hourUv) : null;

  const advice = getSolarSkiAdvice({
    altitudeDeg: solar.altitudeDeg,
    cloudCoverPct: cloudPct,
    tempC: hourTempC,
    uvIndex: hourUv,
    hour: sunHour,
  });

  const sliderMin = 5.5;
  const sliderMax = 20.5;
  const risePct = Math.max(4, Math.min(96, ((schedule.sunriseHour - sliderMin) / (sliderMax - sliderMin)) * 100));
  const noonPct = Math.max(18, Math.min(82, ((schedule.solarNoonHour - sliderMin) / (sliderMax - sliderMin)) * 100));
  const setPct = Math.max(4, Math.min(96, ((schedule.sunsetHour - sliderMin) / (sliderMax - sliderMin)) * 100));
  const trackGradient = `linear-gradient(90deg, #64748b 0%, #818cf8 ${Math.max(2, risePct - 5).toFixed(1)}%, #fb923c ${risePct.toFixed(1)}%, #fde68a ${noonPct.toFixed(1)}%, #fb923c ${setPct.toFixed(1)}%, #818cf8 ${Math.min(98, setPct + 5).toFixed(1)}%, #64748b 100%)`;

  const handleResetNoon = () => {
    setSunPlaying(false);
    setSunHour(Number(schedule.solarNoonHour.toFixed(2)));
  };

  const dayTabs = resortWeather?.summit.daily.slice(0, 5) ?? [];

  return (
    <section className="sun-dock lg-surface" aria-label="太阳光影与阴阳坡模拟">
      <div className="sun-head">
        <div className="sun-time-group">
          <Sun size={16} className="sun-ic" />
          <strong className="sun-clock">{formatHourHHMM(sunHour)}</strong>
          <span className="sun-alt">
            {solar.altitudeDeg > 0 ? `仰角 ${solar.altitudeDeg.toFixed(1)}°` : '地平线下'}
          </span>
          {cloudPct !== null && (
            <span className="sun-cloud-pill">
              <Cloud size={11} /> 云量 {cloudPct}%
            </span>
          )}
          {hourUv !== null && uvMeta && (
            <span
              className={`sun-uv-pill is-${solar.altitudeDeg > 0 ? uvMeta.tone : 'low'}`}
              style={{ visibility: solar.altitudeDeg > 0 ? 'visible' : 'hidden' }}
            >
              UV {hourUv.toFixed(1)} · {uvMeta.label}
            </span>
          )}
        </div>

        <div className="sun-actions">
          <button
            type="button"
            className={`sun-icon-btn ${sunPlaying ? 'is-active' : ''}`}
            onClick={() => setSunPlaying(!sunPlaying)}
            aria-label={sunPlaying ? '暂停一天日照演示' : '播放一天日照演示'}
            title={sunPlaying ? '暂停' : '快进播放一天光影'}
          >
            {sunPlaying ? <Pause size={13} /> : <Play size={13} />}
          </button>
          <button
            type="button"
            className="sun-icon-btn"
            onClick={handleResetNoon}
            aria-label="回到正午"
            title="跳到今日正午"
          >
            <RotateCcw size={13} />
          </button>
          <button
            type="button"
            className="sun-icon-btn"
            onClick={() => setSunMode(false)}
            aria-label="关闭太阳模拟"
            title="关闭太阳光影模拟"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* Day selector synced with 7-day Open-Meteo cloud cover */}
      {dayTabs.length > 0 && (
        <div className="sun-day-tabs">
          {dayTabs.map((d) => {
            const active = d.date === sunDateIso;
            return (
              <button
                key={d.date}
                type="button"
                className="sun-day-pill"
                aria-pressed={active}
                onClick={() => setSunDateIso(d.date)}
              >
                {d.dayLabel} {d.dateShort}
              </button>
            );
          })}
        </div>
      )}

      {/* Solar timeline slider with Sunrise / Solar Noon / Sunset ticks */}
      <div className="sun-slider-wrap">
        <div className="sun-ticks" aria-hidden="true">
          <span style={{ left: `${Math.max(4, Math.min(96, risePct))}%` }}>
            <Sunrise size={10} /> {formatHourHHMM(schedule.sunriseHour)}
          </span>
          <span style={{ left: `${Math.max(18, Math.min(82, noonPct))}%` }}>
            正午 {formatHourHHMM(schedule.solarNoonHour)}
          </span>
          <span style={{ left: `${Math.max(4, Math.min(96, setPct))}%` }}>
            <Sunset size={10} /> {formatHourHHMM(schedule.sunsetHour)}
          </span>
        </div>
        <input
          type="range"
          className="sun-range"
          style={{ background: trackGradient }}
          min={sliderMin}
          max={sliderMax}
          step={0.08}
          value={Math.max(sliderMin, Math.min(sliderMax, sunHour))}
          onChange={(e) => {
            if (sunPlaying) setSunPlaying(false);
            setSunHour(Number(e.target.value));
          }}
          aria-label="调节太阳时间（雪场当地时间）"
        />
      </div>

      <div className={`sun-advice is-${advice.tone}`}>{advice.text}</div>
    </section>
  );
}
