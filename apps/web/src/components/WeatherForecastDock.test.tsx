import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import publishedWanlong from '../../public/resorts/wanlong/resort.json?raw';
import { useSkiMapStore } from '../store/useSkiMapStore';
import type { ResortData } from '../types/resort';
import { WeatherForecastDock } from './WeatherForecastDock';

vi.mock('../store/useSkiMapStore', async (importOriginal) => {
  const { useSkiMapStore: store } = await importOriginal<typeof import('../store/useSkiMapStore')>();
  return {
    useSkiMapStore: Object.assign(
      <T,>(selector: (state: ReturnType<typeof store.getState>) => T) => selector(store.getState()),
      store,
    ),
  };
});

it('opens as the collapsed pill instead of the full 7-day dock', () => {
  const wanlong: ResortData = JSON.parse(publishedWanlong);
  useSkiMapStore.setState({
    resortData: wanlong,
    selectedRunId: null,
    selectedLiftId: null,
    selectedGladeId: null,
    sunPanelOpen: false,
  });
  const html = renderToStaticMarkup(<WeatherForecastDock />);
  expect(html).toContain('class="wx-dock-collapsed"');
  expect(html).toContain('aria-label="展开未来7天天气预报"');
  expect(html).not.toContain('wx-week-strip');
  expect(html).not.toContain('class="wx-dock lg-surface"');
});
