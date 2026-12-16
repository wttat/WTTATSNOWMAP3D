import { describe, expect, it } from 'vitest';
import { createByteProgressTracker } from './assetLoader';

describe('createByteProgressTracker', () => {
  it('aggregates streamed byte progress monotonically across resort files and clamps before build finish', () => {
    const reports: { pct: number; loaded: number; total: number; stage: string }[] = [];
    const tracker = createByteProgressTracker(
      { 'resort.json': 200, 'terrain.glb': 800 },
      (pct, loaded, total, stage) => reports.push({ pct, loaded, total, stage })
    );

    tracker.setStage('拉取雪道数据…');
    expect(reports[reports.length - 1]).toEqual({
      pct: 0,
      loaded: 0,
      total: 1000,
      stage: '拉取雪道数据…',
    });

    tracker.update('resort.json', 200, 200);
    expect(reports[reports.length - 1].pct).toBe(19); // 20% of 94

    tracker.update('terrain.glb', 400, 800);
    expect(reports[reports.length - 1].pct).toBe(56); // 60% of 94

    tracker.finishDownloads();
    expect(reports[reports.length - 1].pct).toBe(95);
    expect(reports[reports.length - 1].loaded).toBe(1000);
  });
});
