import { describe, expect, it, vi } from 'vitest';
import type { ResortData } from '../types/resort';
import {
  fetchResortWeather,
  formatDayLabel,
  getWeatherBaseElevM,
  formatUvMeta,
  kmhToBeaufort,
  parseElevationSnapshot,
  windDegToCompassZh,
  wmoCodeToMeta,
} from './weather';

describe('Open-Meteo weather helpers', () => {
  it('converts wind speed in km/h to standard Beaufort scale (0-12)', () => {
    expect(kmhToBeaufort(0)).toBe(0);
    expect(kmhToBeaufort(19)).toBe(3);
    expect(kmhToBeaufort(42)).toBe(6);
    expect(kmhToBeaufort(53)).toBe(7);
    expect(kmhToBeaufort(130)).toBe(12);
  });

  it('maps wind degrees to 8-point Chinese compass directions', () => {
    expect(windDegToCompassZh(0)).toBe('北风');
    expect(windDegToCompassZh(301)).toBe('西北风');
    expect(windDegToCompassZh(135)).toBe('东南风');
    expect(windDegToCompassZh(-45)).toBe('西北风');
  });

  it('maps WMO weather codes including snow codes', () => {
    expect(wmoCodeToMeta(0)).toEqual({ text: '晴朗', icon: 'sun' });
    expect(wmoCodeToMeta(73)).toEqual({ text: '中雪', icon: 'snow' });
    expect(wmoCodeToMeta(75)).toEqual({ text: '大雪', icon: 'snow' });
  });

  it('parses 7-day elevation snapshot and groups hourly forecasts by date', () => {
    const snap = parseElevationSnapshot(
      {
        elevation: 2102,
        current: {
          temperature_2m: -12.7,
          apparent_temperature: -17.5,
          wind_speed_10m: 8.2,
          wind_gusts_10m: 19.4,
          wind_direction_10m: 301,
          weather_code: 3,
        },
        hourly: {
          time: ['2026-12-16T09:00', '2026-12-16T14:00', '2026-12-17T10:00'],
          weather_code: [73, 0, 75],
          temperature_2m: [-14.2, -9.8, -16.1],
          apparent_temperature: [-19.4, -14.1, -22.8],
          snowfall: [0.6, 0, 1.4],
          wind_speed_10m: [18, 12, 26],
          wind_gusts_10m: [47, 21, 52],
          wind_direction_10m: [315, 270, 300],
          uv_index: [1.4, 4.8, 6.7],
        },
        daily: {
          time: ['2026-12-16', '2026-12-17'],
          weather_code: [73, 0],
          temperature_2m_max: [-8.2, -5.1],
          temperature_2m_min: [-17.4, -14.8],
          snowfall_sum: [4.24, 0],
          wind_gusts_10m_max: [48.6, 22.1],
          wind_direction_10m_dominant: [315, 270],
          uv_index_max: [4.8, 6.7],
        },
      },
      2100
    );

    expect(snap.elevationM).toBe(2102);
    expect(snap.windDirZh).toBe('西北风');
    expect(snap.daily).toHaveLength(2);
    expect(snap.daily[0].hours).toHaveLength(2);
    expect(snap.daily[0].hours[0].hourLabel).toBe('09:00');
    expect(snap.daily[0].hours[0].snowfallCm).toBe(0.6);
    expect(snap.daily[0].hours[0].uvIndex).toBe(1.4);
    expect(snap.daily[0].hours[1].uvIndex).toBe(4.8);
    expect(snap.daily[0].uvIndexMax).toBe(4.8);
    expect(snap.daily[1].uvIndexMax).toBe(6.7);
    expect(formatUvMeta(1.4)).toEqual({ label: '低', tone: 'low' });
    expect(formatUvMeta(4.8)).toEqual({ label: '中等', tone: 'mod' });
    expect(formatUvMeta(6.7)).toEqual({ label: '强', tone: 'high' });
    expect(formatUvMeta(9.2)).toEqual({ label: '很强', tone: 'extreme' });
    expect(snap.daily[0].hours[0].isHighWind).toBe(true);
    expect(snap.daily[0].hours[1].isHighWind).toBe(false);
    expect(snap.daily[1].hours).toHaveLength(1);
    expect(snap.daily[1].hours[0].weatherText).toBe('大雪');
    expect(formatDayLabel('2026-12-18', 2).dateShort).toBe('12/18');
  });

  it('requests both elevations in the resort time zone and does not reuse forecasts from another zone', async () => {
    const camera = { position: [1, 1, 1], target: [0, 0, 0] } satisfies ResortData['cameras']['overview'];
    const resort: ResortData = {
      id: 'snoqualmie',
      nameZh: '斯诺夸尔米',
      nameEn: 'The Summit at Snoqualmie',
      tagline: '',
      region: '华盛顿州',
      version: 'test',
      timeZone: 'America/Los_Angeles',
      projection: { centerLat: 47.42, centerLng: -121.42, utmZone: 10, originE: 0, originN: 0, baseElevM: 0, verticalExaggeration: 1 },
      bounds: { minElevM: 800, maxElevM: 1600, verticalDropM: 800, widthM: 1000, depthM: 1000, radiusM: 710 },
      cameras: { overview: camera, summit: camera, topDown: camera },
      summary: { runCount: 0, totalRunLengthKm: 0, liftCount: 0, aerialLiftCount: 0, nightSkiing: false, litRunCount: 0 },
      runs: [],
      lifts: [],
    };
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}));
    try {
      await fetchResortWeather(resort, true);
      await fetchResortWeather({ ...resort, timeZone: undefined });
      expect(fetchMock.mock.calls.map(([url]) => {
        const params = new URL(String(url)).searchParams;
        return [params.get('timezone'), params.get('elevation')];
      })).toEqual([
        ['America/Los_Angeles', '1600'], ['America/Los_Angeles', '800'],
        ['Asia/Shanghai', '1600'], ['Asia/Shanghai', '800'],
      ]);
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("uses the resort's own base elevation and refetches forecasts made for another one", async () => {
    const camera = { position: [1, 1, 1], target: [0, 0, 0] } satisfies ResortData['cameras']['overview'];
    const resort: ResortData = {
      id: 'jikepulin',
      nameZh: '吉克普林',
      nameEn: 'Jikepulin',
      tagline: '',
      region: '新疆',
      version: 'test',
      timeZone: 'Asia/Shanghai',
      projection: { centerLat: 48.6, centerLng: 87.52, utmZone: 45, originE: 0, originN: 0, baseElevM: 0, verticalExaggeration: 1 },
      bounds: { minElevM: 1182, maxElevM: 2763, verticalDropM: 1581, widthM: 1000, depthM: 1000, radiusM: 710 },
      cameras: { overview: camera, summit: camera, topDown: camera },
      summary: { runCount: 0, totalRunLengthKm: 0, liftCount: 0, aerialLiftCount: 0, nightSkiing: false, litRunCount: 0 },
      runs: [],
      lifts: [],
    };
    expect(getWeatherBaseElevM(resort)).toBe(1182);
    expect(getWeatherBaseElevM({ ...resort, weatherBaseElevM: 1385 })).toBe(1385);

    const forecast = (elevation: number) => ({
      elevation,
      current: { temperature_2m: -14, weather_code: 0 },
      daily: { time: ['2026-12-28'] },
      hourly: { time: ['2026-12-28T10:00'], temperature_2m: [-14] },
    });
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) =>
      Response.json(forecast(Number(new URL(String(url)).searchParams.get('elevation'))))
    );
    try {
      const before = await fetchResortWeather(resort, true);
      expect(before.base.elevationM).toBe(1182);
      // The saved forecast is fresh, but it was made for the old base elevation: fetch again.
      const after = await fetchResortWeather({ ...resort, weatherBaseElevM: 1385 });
      expect(after.base.elevationM).toBe(1385);
      expect(after.summit.elevationM).toBe(2763);
      expect(fetchMock.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('elevation'))).toEqual([
        '2763', '1182', '2763', '1385',
      ]);
      // Same elevations again: served from the cache.
      await fetchResortWeather({ ...resort, weatherBaseElevM: 1385 });
      expect(fetchMock).toHaveBeenCalledTimes(4);
    } finally {
      fetchMock.mockRestore();
    }
  });
});
