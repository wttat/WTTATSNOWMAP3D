import { describe, expect, it } from 'vitest';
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
