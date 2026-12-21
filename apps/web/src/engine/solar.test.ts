import { describe, expect, it } from 'vitest';
import { getResortLocalTime, resortLocalTimeToUtcMs } from '../resortTime';
import {
  computeDaySunSchedule,
  computeRunSunExposure,
  computeSolarPosition,
  formatHourHHMM,
  getSolarSkiAdvice,
} from './solar';
import type { SkiRun } from '../types/resort';

describe('astronomical solar ephemeris across China ski regions', () => {
  it('places winter solar noon due South (~180° azimuth) and reflects Jilin vs Xinjiang longitude offset', () => {
    const chongliNoon = computeSolarPosition(40.96, 115.39, '2026-12-16', 12.3);
    expect(chongliNoon.isDaylight).toBe(true);
    expect(chongliNoon.azimuthDeg).toBeGreaterThan(165);
    expect(chongliNoon.azimuthDeg).toBeLessThan(195);
    expect(chongliNoon.altitudeDeg).toBeGreaterThan(22);
    expect(chongliNoon.altitudeDeg).toBeLessThan(30);

    const beidahuSched = computeDaySunSchedule(43.41, 126.62, '2026-12-16');
    const jikepulinSched = computeDaySunSchedule(48.61, 87.55, '2026-12-16');

    // Jilin (126.6E) rises and sets ~2.5+ hours earlier in Beijing Time than Xinjiang Altay (87.5E)
    expect(beidahuSched.sunriseHour).toBeLessThan(7.5);
    expect(beidahuSched.sunsetHour).toBeLessThan(16.5);
    expect(jikepulinSched.sunriseHour).toBeGreaterThan(9.0);
    expect(jikepulinSched.sunsetHour).toBeGreaterThan(17.5);
    expect(beidahuSched.arcDirs.length).toBe(37);
  });

  describe('Washington resort local solar time', () => {
    const pacific = 'America/Los_Angeles';

    it('places Crystal Mountain winter sunrise and sunset in local time and shifts sunrise for daylight saving', () => {
      const lat = 46.933;
      const lon = -121.487;
      const winter = computeDaySunSchedule(lat, lon, '2026-12-21', pacific);
      expect(winter.sunriseHour).toBeGreaterThan(7);
      expect(winter.sunriseHour).toBeLessThan(8);
      expect(winter.sunsetHour).toBeGreaterThan(16);
      expect(winter.sunsetHour).toBeLessThan(17);
      expect(computeSolarPosition(lat, lon, '2026-12-21', 12, pacific).isDaylight).toBe(true);

      const march7 = computeDaySunSchedule(lat, lon, '2026-03-07', pacific);
      const march8 = computeDaySunSchedule(lat, lon, '2026-03-08', pacific);
      expect(march8.sunriseHour - march7.sunriseHour).toBeGreaterThan(0.9);
      expect(march8.sunriseHour - march7.sunriseHour).toBeLessThan(1.05);
    });

    it('uses the resort calendar date and resolves missing or repeated hours on DST changes', () => {
      expect(getResortLocalTime(new Date('2026-12-21T02:00:00Z'), pacific)).toEqual({
        dateIso: '2026-12-20',
        hour: 18,
      });
      expect(resortLocalTimeToUtcMs('2026-03-08', 2.5, pacific)).toBe(Date.parse('2026-03-08T10:30:00Z'));
      expect(resortLocalTimeToUtcMs('2026-11-01', 1.5, pacific)).toBe(Date.parse('2026-11-01T08:30:00Z'));
    });
  });

  it('formats fractional hours cleanly as HH:MM and generates flat-light warning under heavy clouds', () => {
    expect(formatHourHHMM(7.5)).toBe('07:30');
    expect(formatHourHHMM(16.999)).toBe('17:00');

    const flatLight = getSolarSkiAdvice({
      altitudeDeg: 22,
      cloudCoverPct: 86,
      tempC: -12,
      hour: 11,
    });
    expect(flatLight.tone).toBe('warn');
    expect(flatLight.text).toContain('平光');
  });

  it('detects sunlit vs ridge-shaded ski runs using heightfield raymarch', () => {
    const run = {
      segments: [
        {
          difficulty: 'intermediate',
          points: [
            [0, 100, 0, 1800, 12, 0],
            [0, 80, 100, 1780, 12, 102],
          ],
        },
      ],
    } as unknown as SkiRun;

    const southSun = computeSolarPosition(40.96, 115.39, '2026-12-16', 12.3);

    // Flat unobstructed plain => sunny
    const open = computeRunSunExposure(run, southSun, () => 100);
    expect(open.status).toBe('sunny');

    // Massive 900m ridge immediately South (+Z) blocks the low winter sun => shaded
    const blocked = computeRunSunExposure(run, southSun, (_x, z) => (z > 140 ? 900 : 100));
    expect(blocked.status).toBe('shaded');
  });
});
