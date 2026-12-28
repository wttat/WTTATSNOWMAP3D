import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import publishedFulong from '../../public/resorts/fulong/resort.json?raw';
import publishedResort from '../../public/resorts/jikepulin/resort.json?raw';
import publishedWanlong from '../../public/resorts/wanlong/resort.json?raw';
import { setActiveTerrainSampler } from '../engine/activeTerrainSampler';
import { matchesDifficultyFilter } from '../engine/colors';
import { useSkiMapStore } from '../store/useSkiMapStore';
import type { ResortData } from '../types/resort';
import { DetailBottomSheet } from './DetailBottomSheet';
import { InfoModal } from './InfoModal';

vi.mock('../store/useSkiMapStore', async (importOriginal) => {
  const { useSkiMapStore: store } = await importOriginal<typeof import('../store/useSkiMapStore')>();
  return {
    useSkiMapStore: Object.assign(
      <T,>(selector: (state: ReturnType<typeof store.getState>) => T) => selector(store.getState()),
      store,
    ),
  };
});

const resort: ResortData = JSON.parse(publishedResort);

function renderRun(nameZh: string, data = resort) {
  const run = data.runs.find((run) => run.nameZh === nameZh);
  if (!run) throw new Error(`Missing published run: ${nameZh}`);
  useSkiMapStore.setState({ resortData: data, selectedRunId: run.id });
  return { run, html: renderToStaticMarkup(<DetailBottomSheet />) };
}

it('omits a published trail number in both the detail heading and compact preview', () => {
  const { html } = renderRun('1 长龙道', JSON.parse(publishedWanlong));
  expect(html).toContain('class="sheet-title">长龙道</h2>');
  expect(html).toContain('class="sheet-preview-title">长龙道</strong>');
  expect(html).not.toContain('1 长龙道');
});

it('opens run details with a separate collapse control targeting the profile and metrics', () => {
  const { html } = renderRun('吉克普林道');
  const toggle = html.match(/<button[^>]*aria-label="收起雪道详情"[^>]*>/)?.[0];
  const panelId = toggle?.match(/aria-controls="([^"]+)"/)?.[1];
  const [, panel] = html.split(`<div class="sheet-content" id="${panelId}">`);
  expect(toggle).toContain('aria-expanded="true"');
  expect(html).toContain('aria-label="关闭详情"');
  expect(panel).toContain('3D 长度');
  expect(panel).toContain('海拔与坡度剖面');
});

it.each([
  ['可可托海道', '地图分级：初级道', '10.37 km', '25.4°', '7°'],
  ['山楂道', '专家道', '976 m', '30.9°', '18.2°'],
])('uses the mapped grade, length and both slopes in the compact preview of %s', (name, grade, length, max, avg) => {
  const { html } = renderRun(name);
  const preview = html.match(/<span class="sheet-preview"[^>]*hidden=""[^>]*>([\s\S]*?)<\/button>/)?.[1];
  expect(preview).toContain(`class="sheet-preview-grade">（${grade}）</span>`);
  expect(preview).toContain(`3D 长度 <strong>${length}</strong>`);
  expect(preview).toContain(`最大 <strong>${max}</strong>`);
  expect(preview).toContain(`均坡 <strong>${avg}</strong>`);
  expect(preview).not.toContain('垂直落差');
});

describe('published Jikepulin run specs', () => {
  it.each([
    ['吉克普林道', 5328, 35, 1340, '5.32 km', '1323 m', '30°'],
    ['可可托海道', 11176, 13, 1340, '10.37 km', '1254 m', '25.4°'],
    ['将军山道', 3936, 25, 1015, '4.13 km', '1004 m', '24.4°'],
    ['野卡峡道', 4741, 28, 1045, '5.85 km', '1031 m', '29°'],
  ])('shows separate official and map values for %s', (name, length, slope, drop, mapLength, mapDrop, mapSlope) => {
    const { html } = renderRun(name);
    const [official, estimate] = html.split('>3D 线路</h3>');
    expect(official).toContain('>全线数据</h3>');
    expect(official).toContain(`${length} m`);
    expect(official).toContain(`${slope}°`);
    expect(official).toContain(`${drop} m`);
    expect(html).not.toContain('参数来源');
    expect(html).not.toContain('分级来源');
    expect(estimate).toContain(mapLength);
    expect(estimate).toContain(mapDrop);
    expect(estimate).toContain(mapSlope);
  });

  it('uses the verified expert grade for the E1 map, filter, and detail badge', () => {
    const { run, html } = renderRun('吉克普林道');
    expect(matchesDifficultyFilter(run, 'expert')).toBe(true);
    expect(matchesDifficultyFilter(run, 'advanced')).toBe(false);
    expect(run.segments.every((segment) => segment.difficulty === 'expert')).toBe(true);
    expect(html).toContain('>专家道</span>');
  });

  it.each([
    ['吉克普林道', '专家道'],
    ['将军山道', '高级道'],
    ['野卡峡道', '高级道'],
  ])('does not repeat the map difficulty for %s', (name, grade) => {
    const { html } = renderRun(name);
    expect(html).toContain(`>${grade}</span>`);
    expect(html).not.toContain('全线分级：');
    expect(html).not.toContain('雪场分级：');
  });

  it('keeps the existing E2 map grades and labels the incomplete coverage', () => {
    const { run, html } = renderRun('可可托海道');
    expect(matchesDifficultyFilter(run, 'beginner')).toBe(true);
    expect(matchesDifficultyFilter(run, 'intermediate')).toBe(false);
    expect(run.segments.every((segment) => segment.difficulty === 'easy')).toBe(true);
    expect(html).toContain('地图分级：初级道');
    expect(html).toContain('全线分级：中级');
    expect(html).toContain('地图线路未覆盖雪场全线');
  });

  it('does not display E3 specs on the shared Ganhu run', () => {
    const { html } = renderRun('干湖道');
    expect(html).not.toContain('>全线数据</h3>');
  });
});

it('shows run width without extra source labels and keeps license credits', () => {
  const fulong: ResortData = JSON.parse(publishedFulong);
  useSkiMapStore.setState({
    resortData: fulong,
    currentResortId: 'fulong',
    selectedRunId: 'fulong-run-01',
    infoOpen: true,
  });
  const details = renderToStaticMarkup(<DetailBottomSheet />);
  const info = renderToStaticMarkup(<InfoModal />);
  expect(details).toContain('平均道宽 30m');
  expect(details).not.toContain('道宽来源');
  expect(info).not.toContain('道宽来源');
  expect(info).toContain('© OpenStreetMap contributors (ODbL)');
  expect(info).toContain('© Esri World Imagery');
});

describe('run sun badge', () => {
  const flatGrid = { size: 9, minX: -8000, maxX: 8000, minZ: -8000, maxZ: 8000, ys: new Float32Array(81) };

  afterEach(() => {
    vi.useRealTimers();
    setActiveTerrainSampler((_x, _z, y) => y, null);
    useSkiMapStore.setState({ sunMode: false });
  });

  it('shows how much of the run the sun reaches at the simulated hour', () => {
    setActiveTerrainSampler((_x, _z, y) => y, flatGrid);
    useSkiMapStore.setState({ sunMode: true, sunDateIso: '2026-12-28', sunHour: 14 });
    const { html } = renderRun('将军山道');
    expect(html).toContain('14:00 向阳直晒 · 100% 路段晒到');
  });

  it("uses the resort's own solar noon as the night-time reference", () => {
    setActiveTerrainSampler((_x, _z, y) => y, flatGrid);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-28T16:00:00Z')); // midnight, Beijing time
    const { html } = renderRun('将军山道');
    expect(html).toContain('正午参考 向阳直晒 · 100% 路段晒到');
  });

  it('hides the badge until the terrain has loaded', () => {
    const { html } = renderRun('将军山道');
    expect(html).not.toContain('sun-exp-badge');
  });
});

describe('lift status', () => {
  it('marks a proposed lift as not rideable on its card', () => {
    const planned = resort.lifts.find((l) => l.status === 'proposed')!;
    useSkiMapStore.setState({ resortData: resort, selectedRunId: null, selectedLiftId: planned.id });
    const html = renderToStaticMarkup(<DetailBottomSheet />);
    expect(html).toContain('<span class="seg-badge is-idle">规划中</span>');
    expect(html).toContain('目前不能乘坐');
    expect(html).toContain('尚未建成');
    expect(html).not.toContain('上站可达雪道');
  });

  it('shows working lifts without a status badge', () => {
    const built = resort.lifts.find((l) => l.status === undefined && l.servesRunIds.length > 0)!;
    useSkiMapStore.setState({ resortData: resort, selectedRunId: null, selectedLiftId: built.id });
    const html = renderToStaticMarkup(<DetailBottomSheet />);
    expect(html).not.toContain('is-idle');
    expect(html).toContain('上站可达雪道');
    useSkiMapStore.setState({ selectedLiftId: null });
  });
});
