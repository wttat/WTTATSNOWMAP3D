import { DEFAULT_RESORT_TIME_ZONE } from '../resortTime';
import type { ResortData } from '../types/resort';

export type WeatherIconKind = 'sun' | 'partly' | 'cloud' | 'fog' | 'snow' | 'rain';

export interface HourlyForecast {
  isoTime: string;
  hourNum: number;
  hourLabel: string;
  weatherCode: number;
  weatherText: string;
  icon: WeatherIconKind;
  tempC: number;
  apparentTempC: number;
  snowfallCm: number;
  windSpeedKmh: number;
  windGustsKmh: number;
  windGustBeaufort: number;
  windDirZh: string;
  isHighWind: boolean;
  cloudCoverPct: number;
  directRadiationWm2: number;
  uvIndex: number;
}

export interface DailyForecast {
  date: string;
  dayLabel: string;
  dateShort: string;
  weatherCode: number;
  weatherText: string;
  icon: WeatherIconKind;
  tempMaxC: number;
  tempMinC: number;
  snowfallCm: number;
  windGustMaxKmh: number;
  windGustBeaufort: number;
  windDirZh: string;
  isHighWind: boolean;
  uvIndexMax: number;
  hours: HourlyForecast[];
}

export interface ElevationSnapshot {
  elevationM: number;
  tempC: number;
  apparentTempC: number;
  windSpeedKmh: number;
  windGustsKmh: number;
  windGustBeaufort: number;
  windDirDeg: number;
  windDirZh: string;
  weatherCode: number;
  weatherText: string;
  icon: WeatherIconKind;
  daily: DailyForecast[];
}

export interface ResortWeatherData {
  resortId: string;
  fetchedAt: number;
  summit: ElevationSnapshot;
  base: ElevationSnapshot;
}

const COMPASS_8 = ['北风', '东北风', '东风', '东南风', '南风', '西南风', '西风', '西北风'];

export function windDegToCompassZh(deg: number): string {
  const normalized = ((deg % 360) + 360) % 360;
  const idx = Math.round(normalized / 45) % 8;
  return COMPASS_8[idx];
}

/** Standard WMO Beaufort wind force scale (0–12) from wind speed in km/h. */
const BEAUFORT_MAX_KMH = [1, 6, 12, 20, 29, 39, 50, 62, 75, 89, 103, 118];

export function kmhToBeaufort(kmh: number): number {
  const v = Math.max(0, kmh);
  for (let i = 0; i < BEAUFORT_MAX_KMH.length; i++) {
    if (v < BEAUFORT_MAX_KMH[i]) return i;
  }
  return 12;
}

export type UvTone = 'low' | 'mod' | 'high' | 'extreme';

/** Classify WMO UV Index into Chinese risk level and UI tone. */
export function formatUvMeta(uv: number): { label: string; tone: UvTone } {
  const v = Math.max(0, uv);
  if (v < 0.5) return { label: '无', tone: 'low' };
  if (v < 3) return { label: '低', tone: 'low' };
  if (v < 6) return { label: '中等', tone: 'mod' };
  if (v < 8) return { label: '强', tone: 'high' };
  if (v < 11) return { label: '很强', tone: 'extreme' };
  return { label: '极强', tone: 'extreme' };
}

export function wmoCodeToMeta(code: number): { text: string; icon: DailyForecast['icon'] } {
  if (code === 0) return { text: '晴朗', icon: 'sun' };
  if (code === 1 || code === 2) return { text: '多云', icon: 'partly' };
  if (code === 3) return { text: '阴天', icon: 'cloud' };
  if (code === 45 || code === 48) return { text: '雾凇/大雾', icon: 'fog' };
  if ([71, 73, 75, 77, 85, 86].includes(code)) {
    if (code === 75 || code === 86) return { text: '大雪', icon: 'snow' };
    if (code === 73) return { text: '中雪', icon: 'snow' };
    return { text: '小雪', icon: 'snow' };
  }
  if ([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82].includes(code)) {
    return { text: '雨夹雪', icon: 'rain' };
  }
  return { text: '多云', icon: 'partly' };
}

const WEEKDAYS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function formatDayLabel(isoDate: string, idx: number): { dayLabel: string; dateShort: string } {
  const parts = isoDate.split('-').map(Number);
  const dt = new Date(parts[0], (parts[1] || 1) - 1, parts[2] || 1);
  const dateShort = `${parts[1]}/${parts[2]}`;
  if (idx === 0) return { dayLabel: '今天', dateShort };
  if (idx === 1) return { dayLabel: '明天', dateShort };
  return { dayLabel: WEEKDAYS_ZH[dt.getDay()] ?? dateShort, dateShort };
}

interface OpenMeteoRaw {
  elevation?: number;
  current?: {
    temperature_2m?: number;
    apparent_temperature?: number;
    wind_speed_10m?: number;
    wind_gusts_10m?: number;
    wind_direction_10m?: number;
    weather_code?: number;
  };
  hourly?: {
    time?: string[];
    weather_code?: number[];
    temperature_2m?: number[];
    apparent_temperature?: number[];
    snowfall?: number[];
    wind_speed_10m?: number[];
    wind_gusts_10m?: number[];
    wind_direction_10m?: number[];
    cloud_cover?: number[];
    direct_radiation?: number[];
    uv_index?: number[];
  };
  daily?: {
    time?: string[];
    weather_code?: number[];
    temperature_2m_max?: number[];
    temperature_2m_min?: number[];
    snowfall_sum?: number[];
    wind_gusts_10m_max?: number[];
    wind_direction_10m_dominant?: number[];
    uv_index_max?: number[];
  };
}

export function parseElevationSnapshot(raw: OpenMeteoRaw, fallbackElevM: number): ElevationSnapshot {
  const cur = raw.current ?? {};
  const wCode = Number(cur.weather_code ?? 2);
  const wMeta = wmoCodeToMeta(wCode);
  const wDir = Number(cur.wind_direction_10m ?? 0);

  const hoursByDate = new Map<string, HourlyForecast[]>();
  const h = raw.hourly ?? {};
  const hTimes = h.time ?? [];
  for (let i = 0; i < hTimes.length; i++) {
    const iso = hTimes[i];
    const [datePart, timePart = '00:00'] = iso.split('T');
    const hourNum = Number(timePart.slice(0, 2)) || 0;
    const hCode = Number(h.weather_code?.[i] ?? 2);
    const hMeta = wmoCodeToMeta(hCode);
    const gustKmh = Math.round(Number(h.wind_gusts_10m?.[i] ?? 0));
    const gustBf = kmhToBeaufort(gustKmh);
    const item: HourlyForecast = {
      isoTime: iso,
      hourNum,
      hourLabel: `${String(hourNum).padStart(2, '0')}:00`,
      weatherCode: hCode,
      weatherText: hMeta.text,
      icon: hMeta.icon,
      tempC: Number(Number(h.temperature_2m?.[i] ?? 0).toFixed(1)),
      apparentTempC: Math.round(Number(h.apparent_temperature?.[i] ?? h.temperature_2m?.[i] ?? 0)),
      snowfallCm: Number(Number(h.snowfall?.[i] ?? 0).toFixed(1)),
      windSpeedKmh: Math.round(Number(h.wind_speed_10m?.[i] ?? 0)),
      windGustsKmh: gustKmh,
      windGustBeaufort: gustBf,
      windDirZh: windDegToCompassZh(Number(h.wind_direction_10m?.[i] ?? 0)),
      isHighWind: gustBf >= 6,
      cloudCoverPct: Math.round(Number(h.cloud_cover?.[i] ?? 25)),
      directRadiationWm2: Math.round(Number(h.direct_radiation?.[i] ?? 0)),
      uvIndex: Number(Math.max(0, Number(h.uv_index?.[i] ?? 0)).toFixed(1)),
    };
    const arr = hoursByDate.get(datePart);
    if (arr) arr.push(item);
    else hoursByDate.set(datePart, [item]);
  }

  const d = raw.daily ?? {};
  const times = d.time ?? [];
  const daily: DailyForecast[] = times.map((dateStr, idx) => {
    const code = Number(d.weather_code?.[idx] ?? 2);
    const meta = wmoCodeToMeta(code);
    const { dayLabel, dateShort } = formatDayLabel(dateStr, idx);
    const gustMax = Math.round(Number(d.wind_gusts_10m_max?.[idx] ?? 0));
    const gustBf = kmhToBeaufort(gustMax);
    const snowCm = Number(Number(d.snowfall_sum?.[idx] ?? 0).toFixed(1));
    const dayHours = hoursByDate.get(dateStr) ?? [];
    const fallbackUvMax = dayHours.reduce((m, hr) => Math.max(m, hr.uvIndex), 0);
    const uvIndexMax = Number(
      Math.max(0, Number(d.uv_index_max?.[idx] ?? fallbackUvMax)).toFixed(1)
    );
    return {
      date: dateStr,
      dayLabel,
      dateShort,
      weatherCode: code,
      weatherText: meta.text,
      icon: meta.icon,
      tempMaxC: Math.round(Number(d.temperature_2m_max?.[idx] ?? 0)),
      tempMinC: Math.round(Number(d.temperature_2m_min?.[idx] ?? 0)),
      snowfallCm: snowCm,
      windGustMaxKmh: gustMax,
      windGustBeaufort: gustBf,
      windDirZh: windDegToCompassZh(Number(d.wind_direction_10m_dominant?.[idx] ?? 0)),
      isHighWind: gustBf >= 6,
      uvIndexMax,
      hours: dayHours,
    };
  });

  const curGust = Math.round(Number(cur.wind_gusts_10m ?? 0));
  return {
    elevationM: Math.round(raw.elevation ?? fallbackElevM),
    tempC: Number(Number(cur.temperature_2m ?? 0).toFixed(1)),
    apparentTempC: Number(Number(cur.apparent_temperature ?? cur.temperature_2m ?? 0).toFixed(1)),
    windSpeedKmh: Math.round(Number(cur.wind_speed_10m ?? 0)),
    windGustsKmh: curGust,
    windGustBeaufort: kmhToBeaufort(curGust),
    windDirDeg: Math.round(wDir),
    windDirZh: windDegToCompassZh(wDir),
    weatherCode: wCode,
    weatherText: wMeta.text,
    icon: wMeta.icon,
    daily,
  };
}

const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const memCache = new Map<string, ResortWeatherData>();

function buildUrl(lat: number, lng: number, elevationM: number, timeZone: string): string {
  const params = new URLSearchParams({
    latitude: lat.toFixed(4),
    longitude: lng.toFixed(4),
    elevation: String(Math.round(elevationM)),
    current: 'temperature_2m,apparent_temperature,wind_speed_10m,wind_gusts_10m,wind_direction_10m,weather_code',
    hourly: 'weather_code,temperature_2m,apparent_temperature,snowfall,wind_speed_10m,wind_gusts_10m,wind_direction_10m,cloud_cover,direct_radiation,uv_index',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,snowfall_sum,wind_gusts_10m_max,wind_direction_10m_dominant,uv_index_max',
    forecast_days: '7',
    timezone: timeZone,
  });
  return `https://api.open-meteo.com/v1/forecast?${params.toString()}`;
}

export async function fetchResortWeather(resort: ResortData, forceRefresh = false): Promise<ResortWeatherData> {
  const timeZone = resort.timeZone ?? DEFAULT_RESORT_TIME_ZONE;
  const cacheKey = `${resort.id}_${timeZone}`;
  const storageKey = `wttatsnowmap3d_weather_v5_${cacheKey}`;
  const now = Date.now();

  if (!forceRefresh) {
    const inMem = memCache.get(cacheKey);
    if (inMem && now - inMem.fetchedAt < CACHE_TTL_MS) {
      return inMem;
    }
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved) as ResortWeatherData;
        if (
          parsed &&
          now - parsed.fetchedAt < CACHE_TTL_MS &&
          parsed.summit?.daily?.length === 7 &&
          parsed.summit.daily[0]?.hours?.length > 0
        ) {
          memCache.set(cacheKey, parsed);
          return parsed;
        }
      }
    } catch {
      // ignore storage failures in private browsing
    }
  }

  const { centerLat, centerLng } = resort.projection;
  const summitUrl = buildUrl(centerLat, centerLng, resort.bounds.maxElevM, timeZone);
  const baseUrl = buildUrl(centerLat, centerLng, resort.bounds.minElevM, timeZone);

  const [resSummit, resBase] = await Promise.all([fetch(summitUrl), fetch(baseUrl)]);
  if (!resSummit.ok || !resBase.ok) {
    throw new Error(`Open-Meteo 气象服务响应异常 (${resSummit.status}/${resBase.status})`);
  }

  const [rawSummit, rawBase] = (await Promise.all([resSummit.json(), resBase.json()])) as [
    OpenMeteoRaw,
    OpenMeteoRaw,
  ];

  const weather: ResortWeatherData = {
    resortId: resort.id,
    fetchedAt: now,
    summit: parseElevationSnapshot(rawSummit, resort.bounds.maxElevM),
    base: parseElevationSnapshot(rawBase, resort.bounds.minElevM),
  };

  memCache.set(cacheKey, weather);
  try {
    localStorage.setItem(storageKey, JSON.stringify(weather));
  } catch {
    // non-fatal
  }

  return weather;
}
