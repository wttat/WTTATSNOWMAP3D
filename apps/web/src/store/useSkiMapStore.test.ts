import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CameraPose, ResortData } from '../types/resort';
import { useSkiMapStore } from './useSkiMapStore';

describe('useSkiMapStore resort loading & GPS reset', () => {
  it('increments reloadNonce on retry of the same resort and clears stale GPS state', () => {
    useSkiMapStore.setState({
      currentResortId: 'wanlong',
      reloadNonce: 0,
      error: 'network timeout',
      gps: { status: 'active', message: '正在滑 · 长龙道', localPos: [0, 100, 0] },
    });

    // Retry same resort must bump reloadNonce so SkiMapCanvas useEffect re-runs
    useSkiMapStore.getState().setResortLoading('wanlong');
    const afterRetry = useSkiMapStore.getState();
    expect(afterRetry.reloadNonce).toBe(1);
    expect(afterRetry.loading).toBe(true);
    expect(afterRetry.error).toBeNull();
    expect(afterRetry.gps.status).toBe('idle');

    // Switch to another resort also clears GPS and increments nonce
    useSkiMapStore.setState({ gps: { status: 'locating', message: '正在定位' } });
    useSkiMapStore.getState().setResortLoading('beidahu');
    const afterSwitch = useSkiMapStore.getState();
    expect(afterSwitch.currentResortId).toBe('beidahu');
    expect(afterSwitch.reloadNonce).toBe(2);
    expect(afterSwitch.gps.status).toBe('idle');
  });
});

describe('sun timelapse and selection', () => {
  it('pauses the timelapse when a run, lift or glade is selected, since its pause button hides', () => {
    const store = useSkiMapStore.getState();
    for (const select of [
      () => store.selectRun('run-1'),
      () => store.selectLift('lift-1'),
      () => store.selectGlade('glade-1'),
    ]) {
      useSkiMapStore.setState({ sunPlaying: true });
      select();
      expect(useSkiMapStore.getState().sunPlaying).toBe(false);
    }

    useSkiMapStore.setState({ sunPlaying: true });
    store.selectRun(null);
    store.clearSelection();
    expect(useSkiMapStore.getState().sunPlaying).toBe(true);
  });
});

describe('remembering the last opened resort', () => {
  async function reopenStore() {
    vi.resetModules();
    return (await import('./useSkiMapStore')).useSkiMapStore.getState();
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('restores a successful load rather than a later failed switch', async () => {
    const saved = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => saved.get(key) ?? null,
        setItem: (key: string, value: string) => saved.set(key, value),
      },
    });
    const camera: CameraPose = { position: [1, 1, 1], target: [0, 0, 0] };
    const resort: ResortData = {
      id: 'crystal-mountain',
      nameZh: '水晶山',
      nameEn: 'Crystal Mountain',
      tagline: '',
      region: '华盛顿州',
      version: 'test',
      timeZone: 'America/Los_Angeles',
      bounds: { minElevM: 1200, maxElevM: 2100, verticalDropM: 900, widthM: 1000, depthM: 1000, radiusM: 710 },
      projection: { centerLat: 46.93, centerLng: -121.49, utmZone: 10, originE: 0, originN: 0, baseElevM: 0, verticalExaggeration: 1 },
      cameras: { overview: camera, summit: camera, topDown: camera },
      summary: { runCount: 0, totalRunLengthKm: 0, liftCount: 0, aerialLiftCount: 0, nightSkiing: false, litRunCount: 0 },
      runs: [],
      lifts: [],
    };

    const first = await reopenStore();
    expect(first.currentResortId).toBe('wanlong');
    first.setResortLoading(resort.id);
    first.setResortLoaded(resort);

    const reopened = await reopenStore();
    expect(reopened.currentResortId).toBe(resort.id);
    reopened.setResortLoading('beidahu');
    reopened.setResortError('network timeout');
    expect((await reopenStore()).currentResortId).toBe(resort.id);
  });

  it('falls back to Wanlong when the saved resort no longer exists', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('window', { localStorage: { getItem: () => 'removed-resort' } });
    expect((await reopenStore()).currentResortId).toBe('wanlong');
  });
});

describe('a resort that does not open', () => {
  const camera: CameraPose = { position: [1, 1, 1], target: [0, 0, 0] };
  const wanlong: ResortData = {
    id: 'wanlong',
    nameZh: '万龙',
    nameEn: 'Wanlong',
    tagline: '',
    region: '崇礼',
    version: 'test',
    bounds: { minElevM: 1500, maxElevM: 2100, verticalDropM: 600, widthM: 1000, depthM: 1000, radiusM: 710 },
    projection: { centerLat: 40.96, centerLng: 115.39, utmZone: 50, originE: 0, originN: 0, baseElevM: 0, verticalExaggeration: 1 },
    cameras: { overview: camera, summit: camera, topDown: camera },
    summary: { runCount: 0, totalRunLengthKm: 0, liftCount: 0, aerialLiftCount: 0, nightSkiing: false, litRunCount: 0 },
    runs: [],
    lifts: [],
  };

  function showWanlong() {
    const store = useSkiMapStore.getState();
    store.setResortLoading('wanlong');
    store.setResortLoaded(wanlong);
  }

  it('goes back to the resort still on screen and says why', () => {
    showWanlong();
    useSkiMapStore.getState().setResortLoading('genting');
    useSkiMapStore.getState().revertResortLoad('genting', '云顶打不开：没有网络。继续显示万龙');
    const s = useSkiMapStore.getState();
    expect(s.currentResortId).toBe('wanlong');
    expect(s.resortData?.id).toBe('wanlong');
    expect(s.loading).toBe(false);
    expect(s.error).toBeNull();
    expect(s.notice?.text).toBe('云顶打不开：没有网络。继续显示万龙');
    expect(s.loadFailure?.resortId).toBe('genting');
  });

  it('ignores a failure from a load the user already left', () => {
    showWanlong();
    useSkiMapStore.getState().setResortLoading('genting');
    useSkiMapStore.getState().setResortLoading('thaiwoo');
    const before = useSkiMapStore.getState().loadFailure;
    useSkiMapStore.getState().revertResortLoad('genting', 'late');
    const s = useSkiMapStore.getState();
    expect(s.currentResortId).toBe('thaiwoo');
    expect(s.loading).toBe(true);
    expect(s.loadFailure).toBe(before);
  });

  it('stops a load when the user picks the resort still on screen', () => {
    showWanlong();
    useSkiMapStore.getState().setResortLoading('genting');
    useSkiMapStore.getState().cancelResortLoad();
    const s = useSkiMapStore.getState();
    expect(s.currentResortId).toBe('wanlong');
    expect(s.loading).toBe(false);
  });

  it('keeps offline flags set while the cache scan ran', () => {
    useSkiMapStore.setState({ offlineResorts: {} });
    useSkiMapStore.getState().markResortOffline('genting', false);
    useSkiMapStore.getState().addOfflineResorts(['wanlong', 'genting']);
    expect(useSkiMapStore.getState().offlineResorts).toEqual({ wanlong: true, genting: false });
  });

  it('closes a notice only by its own nonce', () => {
    useSkiMapStore.getState().showNotice('第一条');
    const first = useSkiMapStore.getState().notice!;
    useSkiMapStore.getState().showNotice('第二条');
    useSkiMapStore.getState().dismissNotice(first.nonce);
    expect(useSkiMapStore.getState().notice?.text).toBe('第二条');
  });
});
