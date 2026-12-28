import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResortData } from '../types/resort';

const camera = { position: [1, 1, 1], target: [0, 0, 0] } satisfies ResortData['cameras']['overview'];
const resort: ResortData = {
  id: 'wanlong',
  nameZh: '万龙度假天堂',
  nameEn: 'Wanlong',
  tagline: '',
  region: '崇礼',
  version: 'test',
  projection: { centerLat: 40.96, centerLng: 115.39, utmZone: 50, originE: 0, originN: 0, baseElevM: 0, verticalExaggeration: 1 },
  bounds: { minElevM: 1534, maxElevM: 2105, verticalDropM: 571, widthM: 1000, depthM: 1000, radiusM: 710 },
  cameras: { overview: camera, summit: camera, topDown: camera },
  summary: { runCount: 0, totalRunLengthKm: 0, liftCount: 0, aerialLiftCount: 0, nightSkiing: false, litRunCount: 0 },
  runs: [],
  lifts: [],
};
const STORAGE_KEY = 'wttatsnowmap3d_weather_v5_wanlong_Asia/Shanghai';

/** Open-Meteo answer for 3 days from 2026-12-27, hourly temperature = day * 100 + hour, gusts 10 km/h */
function forecast(elevation: number) {
  const days = ['2026-12-27', '2026-12-28', '2026-12-29'];
  const time = days.flatMap((d) => Array.from({ length: 24 }, (_, h) => `${d}T${String(h).padStart(2, '0')}:00`));
  return {
    elevation,
    current: { temperature_2m: -99, apparent_temperature: -99, wind_gusts_10m: 80, wind_direction_10m: 0, weather_code: 75 },
    hourly: {
      time,
      weather_code: time.map(() => 0),
      temperature_2m: time.map((_, i) => Math.floor(i / 24) * 100 + (i % 24)),
      apparent_temperature: time.map(() => -5),
      wind_gusts_10m: time.map(() => 10),
      wind_direction_10m: time.map(() => 90),
    },
    daily: { time: days, weather_code: [0, 0, 0], temperature_2m_max: [1, 2, 3], temperature_2m_min: [-1, -2, -3] },
  };
}

let storage: Map<string, string>;

beforeEach(() => {
  storage = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
  });
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function saveForecastAt(isoTime: string) {
  vi.setSystemTime(new Date(isoTime));
  vi.stubGlobal('fetch', async (url: string) => Response.json(forecast(Number(new URL(url).searchParams.get('elevation')))));
  const { fetchResortWeather } = await import('./weather');
  await fetchResortWeather(resort, true);
  vi.resetModules();
  expect(storage.has(STORAGE_KEY)).toBe(true);
}

describe('weather without a network', () => {
  it('shows the last saved forecast moved on to today, with the current hour from the forecast', async () => {
    await saveForecastAt('2026-12-27T20:00:00+08:00');
    vi.setSystemTime(new Date('2026-12-28T09:30:00+08:00'));
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    const { fetchResortWeather } = await import('./weather');
    const weather = await fetchResortWeather(resort);
    expect(weather.stale).toBe(true);
    expect(weather.fetchedAt).toBe(new Date('2026-12-27T20:00:00+08:00').getTime());
    expect(weather.summit.daily.map((d) => [d.date, d.dayLabel])).toEqual([
      ['2026-12-28', '今天'],
      ['2026-12-29', '明天'],
    ]);
    // 09:00 on the second forecast day, not the conditions when it was fetched
    expect(weather.summit.tempC).toBe(109);
    expect(weather.summit.windGustBeaufort).toBe(2);
    expect(weather.base.daily[0].date).toBe('2026-12-28');
  });

  it('gives up on a request that hangs and falls back the same way', async () => {
    await saveForecastAt('2026-12-27T20:00:00+08:00');
    vi.setSystemTime(new Date('2026-12-27T23:00:00+08:00'));
    vi.stubGlobal('fetch', (_url: string, init?: RequestInit) =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      })
    );
    const { fetchResortWeather, WEATHER_TIMEOUT_MS } = await import('./weather');
    const result = fetchResortWeather(resort);
    await vi.advanceTimersByTimeAsync(WEATHER_TIMEOUT_MS + 1);
    const weather = await result;
    expect(weather.stale).toBe(true);
    expect(weather.summit.tempC).toBe(23);
  });

  it('says why when there is nothing saved to show', async () => {
    vi.setSystemTime(new Date('2026-12-28T09:30:00+08:00'));
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    const { fetchResortWeather } = await import('./weather');
    await expect(fetchResortWeather(resort)).rejects.toThrow('没有网络，也没有存过的天气');
  });

  it('drops a saved forecast that no longer covers today', async () => {
    await saveForecastAt('2026-12-27T20:00:00+08:00');
    vi.setSystemTime(new Date('2026-12-30T09:00:00+08:00'));
    vi.stubGlobal('fetch', async () => new Response('busy', { status: 503 }));
    const { fetchResortWeather } = await import('./weather');
    await expect(fetchResortWeather(resort)).rejects.toThrow('天气服务返回 503');
  });

  it('formats the age of a saved forecast', async () => {
    const { formatForecastAge } = await import('./weather');
    expect(formatForecastAge(25 * 60_000)).toBe('25 分钟');
    expect(formatForecastAge(3 * 3600_000)).toBe('3 小时');
    expect(formatForecastAge(50 * 3600_000)).toBe('2 天');
  });
});
