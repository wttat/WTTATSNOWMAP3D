import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import publishedJiangjunshan from '../../public/resorts/jiangjunshan/resort.json?raw';
import { useSkiMapStore } from '../store/useSkiMapStore';
import type { ResortData } from '../types/resort';
import { DifficultyFilterBar, fitFilterBar, updateScrollHints } from './DifficultyFilterBar';

vi.mock('../store/useSkiMapStore', async (importOriginal) => {
  const { useSkiMapStore: store } = await importOriginal<typeof import('../store/useSkiMapStore')>();
  return {
    useSkiMapStore: Object.assign(
      <T,>(selector: (state: ReturnType<typeof store.getState>) => T) => selector(store.getState()),
      store,
    ),
  };
});

/** Just the properties the fitting code reads: a scroller whose content is `full` px wide at
 * normal spacing and `compact` px wide once the bar is marked compact. */
function fakeBar(viewWidth: number, full: number, compact: number) {
  const bar = { dataset: {} as DOMStringMap };
  const scroller = {
    clientWidth: viewWidth,
    scrollLeft: 0,
    get scrollWidth() {
      return Math.max(viewWidth, bar.dataset.fit === 'compact' ? compact : full);
    },
  };
  return { bar: bar as unknown as HTMLElement, scroller: scroller as unknown as HTMLElement & { scrollLeft: number } };
}

describe('difficulty filter bar', () => {
  it('puts each label and its count in one text run, after the dot', () => {
    const resort: ResortData = JSON.parse(publishedJiangjunshan);
    useSkiMapStore.setState({ resortData: resort, difficultyFilter: 'all' });
    const html = renderToStaticMarkup(<DifficultyFilterBar />);
    expect(html).toContain('<div class="filter-scroll">');
    expect(html).toMatch(/<span class="chip-dot"[^>]*><\/span><span class="chip-text">初级<span class="chip-count">\d+<\/span><\/span>/);
    expect(html).toContain('<span class="chip-text">夜场<span class="chip-count">');
  });

  it('keeps full spacing when the chips fit', () => {
    const { bar, scroller } = fakeBar(366, 340, 300);
    fitFilterBar(bar, scroller);
    expect(bar.dataset.fit).toBeUndefined();
    expect(bar.dataset.more).toBeUndefined();
  });

  it('switches to compact spacing when the chips would not fit', () => {
    const { bar, scroller } = fakeBar(366, 397, 342);
    fitFilterBar(bar, scroller);
    expect(bar.dataset.fit).toBe('compact');
    expect(bar.dataset.more).toBeUndefined();
  });

  it('fades the edges that still hide chips, and re-measures from full spacing', () => {
    const { bar, scroller } = fakeBar(300, 397, 342);
    fitFilterBar(bar, scroller);
    expect(bar.dataset.fit).toBe('compact');
    expect(bar.dataset.more).toBe('right');
    scroller.scrollLeft = 20;
    updateScrollHints(bar, scroller);
    expect(bar.dataset.more).toBe('left right');
    scroller.scrollLeft = 42;
    updateScrollHints(bar, scroller);
    expect(bar.dataset.more).toBe('left');

    // A wider screen (rotation): measured again at full spacing, the chips now fit.
    const wide = fakeBar(420, 397, 342);
    wide.bar.dataset.fit = 'compact';
    fitFilterBar(wide.bar, wide.scroller);
    expect(wide.bar.dataset.fit).toBeUndefined();
  });
});
