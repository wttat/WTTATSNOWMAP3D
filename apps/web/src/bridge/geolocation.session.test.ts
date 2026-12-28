import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import manifest from '../../public/resorts/manifest.json';
import wanlongJson from '../../public/resorts/wanlong/resort.json';
import type { GpsPositionState, ManifestResortEntry, ResortData } from '../types/resort';
import { startBrowserGeolocation, subscribeGpsHeading, type GeolocationOptions } from './geolocation';

const wanlong = wanlongJson as unknown as ResortData;
const resorts = manifest.resorts as unknown as ManifestResortEntry[];
const WANLONG = [40.958366, 115.38855] as const;
const GENTING = [40.949329, 115.417987] as const;
// Magnetic north at Wanlong is 7.5 deg west of true north (WMM2025, 2027.0), and true north is
// 1.06 deg east of the scene's grid north, so a compass reading of 0 points 353.6 deg in the scene
const WANLONG_MAGNETIC_TO_SCENE = -7.5 + 1.06;

let onPosition: PositionCallback;
let onError: PositionErrorCallback;
let orientation: ((ev: unknown) => void) | null;
let cleared: number[];
let updates: GpsPositionState[];
let headings: (number | null)[];
let unsubscribe: () => void;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2027-01-01T00:00:00Z') });
  orientation = null;
  cleared = [];
  updates = [];
  headings = [];
  vi.stubGlobal('window', {
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      if (type === 'deviceorientation') orientation = fn;
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      if (type === 'deviceorientation' && orientation === fn) orientation = null;
    },
  });
  vi.stubGlobal('navigator', {
    geolocation: {
      watchPosition: (ok: PositionCallback, err: PositionErrorCallback) => {
        onPosition = ok;
        onError = err;
        return 7;
      },
      clearWatch: (id: number) => cleared.push(id),
    },
  });
  unsubscribe = subscribeGpsHeading((deg) => headings.push(deg));
});

afterEach(() => {
  unsubscribe();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const start = (options: GeolocationOptions = {}) =>
  startBrowserGeolocation(wanlong, (state) => updates.push(state), options);

function fix(lat: number, lng: number, accuracy = 6, heading: number | null = null) {
  onPosition({
    coords: { latitude: lat, longitude: lng, altitude: null, accuracy, heading, speed: null, altitudeAccuracy: null },
    timestamp: Date.now(),
  } as unknown as GeolocationPosition);
}

function fail(code: 1 | 2 | 3) {
  onError({ code, message: '', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 } as GeolocationPositionError);
}

function compass(heading: number, accuracy = 10) {
  orientation?.({ webkitCompassHeading: heading, webkitCompassAccuracy: accuracy });
}

describe('compass heading', () => {
  it('turns iOS compass readings into scene headings without updating GPS state', () => {
    const stop = start();
    fix(...WANLONG);
    const count = updates.length;

    // iOS sends 60 events a second; a jitter under 1 deg is not passed on
    for (let i = 0; i < 120; i++) compass(i % 2 ? 0.4 : 0);
    expect(updates).toHaveLength(count);
    expect(headings).toHaveLength(1);
    expect(headings[0]).toBeCloseTo(360 + WANLONG_MAGNETIC_TO_SCENE, 0);

    compass(90);
    expect(headings.at(-1)).toBeCloseTo(90 + WANLONG_MAGNETIC_TO_SCENE, 0);
    // WebKit reports heading 0 with accuracy -1 until the compass has a reading
    compass(0, -1);
    expect(headings).toHaveLength(2);

    stop();
    expect(headings.at(-1)).toBeNull();
    expect(orientation).toBeNull();
  });

  it('uses the direction of travel until a compass reading arrives', () => {
    start();
    fix(...WANLONG, 6, 90);
    // GPS course is measured from true north
    expect(headings.at(-1)).toBeCloseTo(91.06, 1);
    compass(0);
    fix(...WANLONG, 6, 180);
    expect(headings.at(-1)).toBeCloseTo(360 + WANLONG_MAGNETIC_TO_SCENE, 0);
  });
});

describe('position fixes', () => {
  it('flies the camera only on the first fix inside the resort', () => {
    start();
    fix(...WANLONG);
    fix(WANLONG[0] + 0.0002, WANLONG[1]);
    compass(30);
    fix(WANLONG[0] + 0.0004, WANLONG[1]);
    expect(updates.filter((u) => u.status === 'active').map((u) => u.centerNonce)).toEqual([1, 0, 0]);
  });

  it('keeps the last position, marked with its age, while the signal is lost', () => {
    start();
    fix(...WANLONG);
    const located = updates.at(-1)!;
    vi.advanceTimersByTime(12_000);
    fail(3);

    const stale = updates.at(-1)!;
    expect(stale).toMatchObject({ status: 'stale', centerNonce: 0, message: '信号弱 · 显示 12 秒前的位置' });
    expect(stale.localPos).toEqual(located.localPos);

    // A compass event no longer brings back the old "located" state
    const count = updates.length;
    compass(45);
    expect(updates).toHaveLength(count);

    vi.advanceTimersByTime(5_000);
    expect(updates.at(-1)!.message).toBe('信号弱 · 显示 17 秒前的位置');
    vi.advanceTimersByTime(60_000);
    expect(updates.at(-1)!.message).toBe('信号弱 · 显示 1 分钟前的位置');

    fix(...WANLONG);
    expect(updates.at(-1)!.status).toBe('active');
    const afterFix = updates.length;
    vi.advanceTimersByTime(20_000);
    expect(updates).toHaveLength(afterFix);
  });

  it('reports an error when there is no earlier fix or permission is revoked', () => {
    start();
    fail(3);
    expect(updates.at(-1)).toEqual({ status: 'error', message: '定位超时，请移步室外开阔处重试' });
    fix(...WANLONG);
    fail(1);
    expect(updates.at(-1)!.status).toBe('error');
    compass(10);
    expect(updates.at(-1)!.status).toBe('error');
  });
});

describe('locating at another resort', () => {
  it('stops and asks to open the resort on the first fix accurate enough to tell', () => {
    const onNearbyResort = vi.fn();
    start({ resorts, onNearbyResort });
    fix(...GENTING, 3000);
    expect(onNearbyResort).not.toHaveBeenCalled();

    fix(...GENTING, 20);
    expect(onNearbyResort).toHaveBeenCalledTimes(1);
    expect(onNearbyResort).toHaveBeenCalledWith('genting');
    expect(cleared).toEqual([7]);
    expect(orientation).toBeNull();

    const count = updates.length;
    fix(...GENTING, 20);
    expect(updates).toHaveLength(count);
  });

  it('decides once per tap, so walking over to a neighbour later does not switch', () => {
    const onNearbyResort = vi.fn();
    start({ resorts, onNearbyResort });
    fix(...WANLONG, 10);
    fix(...GENTING, 10);
    expect(onNearbyResort).not.toHaveBeenCalled();
    expect(updates.at(-1)!.status).not.toBe('error');
  });
});
