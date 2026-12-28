import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Clock,
  Cloud,
  CloudFog,
  CloudRain,
  CloudSun,
  RefreshCw,
  Snowflake,
  Sun,
  WifiOff,
  Wind,
  X,
} from 'lucide-react';
import {
  fetchResortWeather,
  formatForecastAge,
  formatUvMeta,
  type ResortWeatherData,
  type WeatherIconKind,
} from '../bridge/weather';
import { getResortDisplayName } from '../displayNames';
import { getResortLocalTime } from '../resortTime';
import { useSkiMapStore } from '../store/useSkiMapStore';

function WeatherGlyph({ icon, size = 16 }: { icon: WeatherIconKind; size?: number }) {
  switch (icon) {
    case 'sun':
      return <Sun size={size} className="wx-ic sun" />;
    case 'partly':
      return <CloudSun size={size} className="wx-ic partly" />;
    case 'cloud':
      return <Cloud size={size} className="wx-ic cloud" />;
    case 'fog':
      return <CloudFog size={size} className="wx-ic cloud" />;
    case 'snow':
      return <Snowflake size={size} className="wx-ic snow" />;
    case 'rain':
      return <CloudRain size={size} className="wx-ic rain" />;
  }
}

export function WeatherForecastDock() {
  const resortData = useSkiMapStore((s) => s.resortData);
  const selectedRunId = useSkiMapStore((s) => s.selectedRunId);
  const selectedLiftId = useSkiMapStore((s) => s.selectedLiftId);
  const selectedGladeId = useSkiMapStore((s) => s.selectedGladeId);
  const sunPanelOpen = useSkiMapStore((s) => s.sunPanelOpen);
  const setResortWeather = useSkiMapStore((s) => s.setResortWeather);

  const [weather, setWeather] = useState<ResortWeatherData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [level, setLevel] = useState<'summit' | 'base'>('summit');
  // Starts as the one-line pill so the map stays clear; tap it for the 7-day forecast.
  const [collapsed, setCollapsed] = useState(true);
  const [selectedDayIdx, setSelectedDayIdx] = useState<number | null>(null);
  const [skiHoursOnly, setSkiHoursOnly] = useState(true);
  const hourlyScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!resortData) return;
    let cancelled = false;
    setWeather(null);
    setSelectedDayIdx(null);
    setLoading(true);
    setError(null);

    fetchResortWeather(resortData)
      .then((data) => {
        if (!cancelled) {
          setWeather(data);
          setResortWeather(data);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : '天气加载失败');
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [resortData, setResortWeather]);

  useEffect(() => {
    if (selectedDayIdx === null || !hourlyScrollRef.current) return;
    const container = hourlyScrollRef.current;
    const nowEl = container.querySelector<HTMLElement>('.is-now-hour');
    if (nowEl) {
      container.scrollTo({ left: Math.max(0, nowEl.offsetLeft - 12), behavior: 'smooth' });
    } else {
      container.scrollLeft = 0;
    }
  }, [selectedDayIdx, skiHoursOnly, level]);

  // Hide dock automatically while a run/lift/glade detail sheet or solar control bar is open
  if (!resortData || selectedRunId || selectedLiftId || selectedGladeId || sunPanelOpen) return null;

  const resortName = getResortDisplayName(resortData);
  const active = weather ? weather[level] : null;
  const total7dSnow = active
    ? Number(active.daily.reduce((sum, d) => sum + d.snowfallCm, 0).toFixed(1))
    : 0;
  const selectedDay =
    active && selectedDayIdx !== null ? active.daily[selectedDayIdx] ?? null : null;
  const now = getResortLocalTime(new Date(), resortData.timeZone);
  const visibleHours = selectedDay
    ? skiHoursOnly
      ? selectedDay.hours.filter((h) => h.hourNum >= 8 && h.hourNum <= 21)
      : selectedDay.hours
    : [];

  // Shown when the forecast could not be refreshed and the last saved one is on screen
  const staleNote = weather?.stale ? `${formatForecastAge(Date.now() - weather.fetchedAt)}前的预报` : null;

  const handleRetry = () => {
    if (!resortData) return;
    setLoading(true);
    setError(null);
    fetchResortWeather(resortData, true)
      .then((d) => {
        setWeather(d);
        setResortWeather(d);
        setLoading(false);
      })
      .catch((e) => {
        setError(e instanceof Error ? e.message : '天气加载失败');
        setLoading(false);
      });
  };

  if (collapsed) {
    return (
      <div className="wx-dock-collapsed">
        <button
          type="button"
          className="wx-pill-toggle lg-surface"
          onClick={() => setCollapsed(false)}
          aria-label="展开未来7天天气预报"
        >
          {active ? (
            <>
              <WeatherGlyph icon={active.icon} size={15} />
              <span className="wx-pill-summary">
                {level === 'summit' ? '山顶' : '山脚'} {active.tempC}°C · {active.windDirZh} 阵风
                {active.windGustBeaufort}级
              </span>
              {total7dSnow > 0 && <span className="wx-snow-pill">7日雪 {total7dSnow}cm</span>}
              {staleNote && (
                <span className="wx-stale-pill" title={`没有网络，显示${staleNote}`}>
                  <WifiOff size={10} /> 离线
                </span>
              )}
            </>
          ) : (
            <span className="wx-pill-summary">未来 7 天天气预报</span>
          )}
          <ChevronUp size={15} />
        </button>
      </div>
    );
  }

  return (
    <section className="wx-dock lg-surface" aria-label={`${resortName}未来一周天气预报`}>
      <div className="wx-header">
        <div className="wx-current-summary">
          {active ? (
            <>
              <WeatherGlyph icon={active.icon} size={18} />
              <strong className="wx-temp-now">{active.tempC}°C</strong>
              <span className="wx-feels">
                {active.weatherText} · 体感 {active.apparentTempC}°C
              </span>
              <span className="wx-wind">
                <Wind size={12} /> {active.windDirZh} 阵风{active.windGustBeaufort}级
              </span>
              {active.daily[0]?.uvIndexMax >= 0.5 && (
                <span className={`wx-uv-pill is-${formatUvMeta(active.daily[0].uvIndexMax).tone}`}>
                  UV峰值 {active.daily[0].uvIndexMax.toFixed(1)}·{formatUvMeta(active.daily[0].uvIndexMax).label}
                </span>
              )}
              {total7dSnow > 0 && <span className="wx-snow-pill">7日新雪 {total7dSnow}cm</span>}
              {staleNote && (
                <button
                  type="button"
                  className="wx-stale-pill"
                  onClick={handleRetry}
                  disabled={loading}
                  title="没有网络，显示的是上次存下的预报。点击重新获取"
                >
                  <WifiOff size={10} /> 离线 · {staleNote}
                </button>
              )}
            </>
          ) : loading ? (
            <span className="wx-status">正在获取 {resortName} 气象…</span>
          ) : (
            <button type="button" className="wx-retry-btn" onClick={handleRetry}>
              <RefreshCw size={12} /> {error ?? '天气暂不可用'}，点击重试
            </button>
          )}
        </div>

        <div className="wx-header-actions">
          {weather && (
            <div className="wx-elev-switch" role="group" aria-label="切换山顶与山脚海拔预报">
              <button
                type="button"
                className={`wx-elev-btn ${level === 'summit' ? 'is-active' : ''}`}
                onClick={() => setLevel('summit')}
              >
                山顶 {weather.summit.elevationM}m
              </button>
              <button
                type="button"
                className={`wx-elev-btn ${level === 'base' ? 'is-active' : ''}`}
                onClick={() => setLevel('base')}
              >
                山脚 {weather.base.elevationM}m
              </button>
            </div>
          )}
          <button
            type="button"
            className="wx-collapse-btn"
            onClick={() => {
              setSelectedDayIdx(null);
              setCollapsed(true);
            }}
            aria-label="收起天气预报"
            title="收起天气预报"
          >
            <ChevronDown size={15} />
          </button>
        </div>
      </div>

      {active && (
        <div className="wx-week-strip" role="tablist" aria-label="点选日期查看逐小时天气">
          {active.daily.map((day, idx) => {
            const isSelected = selectedDayIdx === idx;
            return (
              <button
                key={day.date}
                type="button"
                role="tab"
                aria-selected={isSelected}
                className={`wx-day-card ${isSelected ? 'is-selected' : ''} ${day.snowfallCm > 0 ? 'has-snow' : ''} ${day.isHighWind ? 'has-wind' : ''}`}
                onClick={() => setSelectedDayIdx(isSelected ? null : idx)}
                title={`点击查看 ${day.dayLabel} (${day.dateShort}) 逐小时预报`}
              >
                <div className="wx-day-top">
                  <span className="wx-day-name">{day.dayLabel}</span>
                  <span className="wx-day-date">{day.dateShort}</span>
                </div>
                <WeatherGlyph icon={day.icon} size={17} />
                <div className="wx-day-temps">
                  <span className="t-max">{day.tempMaxC}°</span>
                  <span className="t-sep">/</span>
                  <span className="t-min">{day.tempMinC}°</span>
                </div>
                <div className="wx-day-extra">
                  {day.snowfallCm > 0 ? (
                    <span className="wx-day-snow">❄{day.snowfallCm}cm</span>
                  ) : day.isHighWind ? (
                    <span className="wx-day-gust warn">{day.windDirZh.replace('风', '')}{day.windGustBeaufort}级</span>
                  ) : (
                    <span className="wx-day-gust">{day.windDirZh.replace('风', '')}{day.windGustBeaufort}级</span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {selectedDay && visibleHours.length > 0 && (
        <div className="wx-hourly-panel">
          <div className="wx-hourly-head">
            <span className="wx-hourly-title">
              <Clock size={12} />
              {selectedDay.dayLabel} {selectedDay.dateShort} 逐小时
            </span>
            <div className="wx-hourly-actions">
              <div className="wx-elev-switch">
                <button
                  type="button"
                  className={`wx-elev-btn ${skiHoursOnly ? 'is-active' : ''}`}
                  onClick={() => setSkiHoursOnly(true)}
                >
                  滑雪 08–21
                </button>
                <button
                  type="button"
                  className={`wx-elev-btn ${!skiHoursOnly ? 'is-active' : ''}`}
                  onClick={() => setSkiHoursOnly(false)}
                >
                  全天 24h
                </button>
              </div>
              <button
                type="button"
                className="wx-collapse-btn"
                onClick={() => setSelectedDayIdx(null)}
                aria-label="关闭逐小时预报"
                title="关闭逐小时预报"
              >
                <X size={13} />
              </button>
            </div>
          </div>

          <div ref={hourlyScrollRef} className="wx-hourly-strip">
            {visibleHours.map((hr) => {
              const isNow = selectedDay.date === now.dateIso && hr.hourNum === Math.floor(now.hour);
              return (
                <div
                  key={hr.isoTime}
                  className={`wx-hour-card ${isNow ? 'is-now-hour' : ''} ${hr.snowfallCm > 0 ? 'has-snow' : ''} ${hr.isHighWind ? 'has-wind' : ''}`}
                >
                  <span className="wx-hour-time">{isNow ? '现在' : hr.hourLabel}</span>
                  <WeatherGlyph icon={hr.icon} size={15} />
                  <strong className="wx-hour-temp">{Math.round(hr.tempC)}°</strong>
                  <span className="wx-hour-feel">体{hr.apparentTempC}°</span>
                  {hr.uvIndex >= 0.5 && (
                    <span className={`wx-hour-uv is-${formatUvMeta(hr.uvIndex).tone}`}>
                      UV {hr.uvIndex.toFixed(1)}
                    </span>
                  )}
                  {hr.snowfallCm > 0 ? (
                    <span className="wx-day-snow">❄{hr.snowfallCm}cm</span>
                  ) : (
                    <span className={`wx-day-gust ${hr.isHighWind ? 'warn' : ''}`}>
                      {hr.windDirZh.replace('风', '')}{hr.windGustBeaufort}级
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
