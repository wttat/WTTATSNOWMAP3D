import { describe, expect, it } from 'vitest';
import { decimalYear, magneticDeclinationDeg } from './magneticDeclination';
import { trueNorthGridBearingDeg } from './projection';
import { WMM2025_TEST_VALUES } from './wmm2025TestValues';

describe('WMM2025 magnetic declination', () => {
  it('matches all 100 NOAA test values', () => {
    let worst = 0;
    for (const [year, altitudeKm, lat, lon, declination] of WMM2025_TEST_VALUES) {
      worst = Math.max(worst, Math.abs(magneticDeclinationDeg(lat, lon, altitudeKm, year) - declination));
    }
    // The published values are rounded to 0.01 deg
    expect(worst).toBeLessThan(0.006);
  });

  it('gives about 15.5 deg east at Whistler and 7.5 deg west at Wanlong in 2027', () => {
    expect(magneticDeclinationDeg(50.080743, -122.926184, 1.5, 2027)).toBeCloseTo(15.5, 1);
    expect(magneticDeclinationDeg(40.958366, 115.38855, 1.8, 2027)).toBeCloseTo(-7.5, 1);
  });

  it('converts dates to decimal years', () => {
    expect(decimalYear(new Date(Date.UTC(2027, 0, 1)))).toBe(2027);
    expect(decimalYear(new Date(Date.UTC(2026, 6, 2, 12)))).toBeCloseTo(2026.5, 2);
  });
});

describe('true north in scene coordinates', () => {
  it('points east of UTM grid north west of the central meridian, and west of it east of the meridian', () => {
    // Wanlong is 1.6 deg west of zone 50's central meridian (117E), Beidahu 2.4 deg west of zone 52's
    expect(trueNorthGridBearingDeg(40.958366, 115.38855, 50)).toBeCloseTo(1.06, 1);
    expect(trueNorthGridBearingDeg(43.411292, 126.613169, 52)).toBeCloseTo(1.64, 1);
    // Mt Baker is 1.3 deg east of zone 10's central meridian (123W)
    expect(trueNorthGridBearingDeg(48.854774, -121.66648, 10)).toBeCloseTo(-1.0, 1);
    expect(Math.abs(trueNorthGridBearingDeg(50.080743, -122.926184, 10))).toBeLessThan(0.1);
  });
});
