import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import publishedResort from '../../public/resorts/jikepulin/resort.json?raw';
import { matchesDifficultyFilter } from '../engine/colors';
import { useSkiMapStore } from '../store/useSkiMapStore';
import type { ResortData } from '../types/resort';
import { DetailBottomSheet } from './DetailBottomSheet';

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

function renderRun(nameZh: string) {
  const run = resort.runs.find((run) => run.nameZh === nameZh);
  if (!run) throw new Error(`Missing published run: ${nameZh}`);
  useSkiMapStore.setState({ resortData: resort, selectedRunId: run.id });
  return { run, html: renderToStaticMarkup(<DetailBottomSheet />) };
}

describe('published Jikepulin run specs', () => {
  it.each([
    ['吉克普林道', 5328, 35, 1340, '专家', '5.32 km', '1326 m', '30.2°'],
    ['可可托海道', 11176, 13, 1340, '中级（全线）', '7.59 km', '974 m', '26.9°'],
    ['将军山道', 3936, 25, 1015, '高级', '3.47 km', '1005 m', '23.7°'],
    ['野卡峡道', 4741, 28, 1045, '高级', '5.85 km', '1032 m', '28.5°'],
  ])('shows separate official and map values for %s', (name, length, slope, drop, grade, mapLength, mapDrop, mapSlope) => {
    const { html } = renderRun(name);
    const [official, estimate] = html.split('>地图估算</h3>');
    expect(official).toContain('>雪场标称</h3>');
    expect(official).toContain(`${length} m`);
    expect(official).toContain(`${slope}°`);
    expect(official).toContain(`${drop} m`);
    expect(official).toContain(`雪场分级：${grade}`);
    expect(official).toContain('href="https://brj.gov.cn/lybej/006006/20260415/9e62eb15-9824-455e-847a-ee128358e4a6.html"');
    expect(official).toContain('发布 2026-04-15，核对 2026-12-22');
    expect(official).toContain('分级来源：吉克普林雪场现场雪道牌（牌面未标发布日期），核对 2026-12-22');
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

  it('keeps the existing E2 map grades and labels the incomplete coverage', () => {
    const { run, html } = renderRun('可可托海道');
    expect(matchesDifficultyFilter(run, 'beginner')).toBe(true);
    expect(matchesDifficultyFilter(run, 'intermediate')).toBe(false);
    expect(run.segments.every((segment) => segment.difficulty === 'easy')).toBe(true);
    expect(html).toContain('地图分级：初级道');
    expect(html).toContain('地图线路未覆盖雪场全线');
  });

  it('does not display E3 specs on the shared Ganhu run', () => {
    const { html } = renderRun('干湖道');
    expect(html).not.toContain('雪场标称');
  });
});
