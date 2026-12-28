import { useLayoutEffect, useRef } from 'react';
import { useSkiMapStore } from '../store/useSkiMapStore';
import type { DifficultyFilter } from '../types/resort';

/**
 * Fits the chips to the bar: data-fit="compact" tightens spacing when they do not fit at full size,
 * and data-more marks the sides that still have chips scrolled out of view (drawn as fades). Both
 * live on DOM attributes React does not manage, so re-renders keep them.
 */
export function fitFilterBar(bar: HTMLElement, scroller: HTMLElement): void {
  delete bar.dataset.fit;
  if (scroller.scrollWidth > scroller.clientWidth + 1) bar.dataset.fit = 'compact';
  updateScrollHints(bar, scroller);
}

export function updateScrollHints(bar: HTMLElement, scroller: HTMLElement): void {
  const left = scroller.scrollLeft > 1;
  const right = scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1;
  const more = [left && 'left', right && 'right'].filter(Boolean).join(' ');
  if (more) bar.dataset.more = more;
  else delete bar.dataset.more;
}

export function DifficultyFilterBar() {
  const resortData = useSkiMapStore((s) => s.resortData);
  const difficultyFilter = useSkiMapStore((s) => s.difficultyFilter);
  const setDifficultyFilter = useSkiMapStore((s) => s.setDifficultyFilter);
  const barRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const counts = resortData
    ? {
        all: resortData.runs.length,
        beginner: resortData.runs.filter((r) => r.difficulty === 'novice' || r.difficulty === 'easy').length,
        intermediate: resortData.runs.filter((r) => r.difficulty === 'intermediate').length,
        advanced: resortData.runs.filter((r) => r.difficulty === 'advanced').length,
        expert: resortData.runs.filter((r) => r.difficulty === 'expert').length,
        lit: resortData.runs.filter((r) => r.isLit).length,
      }
    : null;

  const items: { id: DifficultyFilter; label: string; dot?: string; count: number }[] = counts
    ? [
        { id: 'all', label: '全部', count: counts.all },
        { id: 'beginner', label: '初级', dot: '#22c55e', count: counts.beginner },
        { id: 'intermediate', label: '中级', dot: '#2563eb', count: counts.intermediate },
        { id: 'advanced', label: '高级', dot: '#18181b', count: counts.advanced },
      ]
    : [];
  if (counts && counts.expert > 0) items.push({ id: 'expert', label: '专家', dot: '#7c3aed', count: counts.expert });
  if (counts && counts.lit > 0) items.push({ id: 'lit', label: '夜场', dot: '#facc15', count: counts.lit });
  const signature = items.map((item) => `${item.id}${item.count}`).join(' ');

  // Re-fit when the chips change and whenever the available width changes (rotation, resize).
  useLayoutEffect(() => {
    const bar = barRef.current;
    const scroller = scrollRef.current;
    if (!bar || !scroller) return;
    fitFilterBar(bar, scroller);
    const host = bar.parentElement;
    if (!host || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => fitFilterBar(bar, scroller));
    observer.observe(host);
    return () => observer.disconnect();
  }, [signature]);

  // Keep the selected chip in view when the bar scrolls.
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    const active = scroller?.querySelector<HTMLElement>('.filter-chip.is-active');
    if (!scroller || !active || scroller.scrollWidth <= scroller.clientWidth) return;
    const left = active.offsetLeft - scroller.offsetLeft;
    if (left < scroller.scrollLeft) scroller.scrollLeft = left;
    else if (left + active.offsetWidth > scroller.scrollLeft + scroller.clientWidth) {
      scroller.scrollLeft = left + active.offsetWidth - scroller.clientWidth;
    }
    if (barRef.current) updateScrollHints(barRef.current, scroller);
  }, [difficultyFilter, signature]);

  if (!resortData) return null;

  return (
    <div ref={barRef} className="filter-bar lg-surface" role="group" aria-label="按雪道难度筛选">
      <div
        ref={scrollRef}
        className="filter-scroll"
        onScroll={(e) => barRef.current && updateScrollHints(barRef.current, e.currentTarget)}
      >
        {items.map((item) => {
          const active = difficultyFilter === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className={`filter-chip ${active ? 'is-active' : ''}`}
              onClick={() => setDifficultyFilter(item.id)}
            >
              {item.dot && <span className="chip-dot" style={{ backgroundColor: item.dot }} />}
              {/* One text run, so the label and the count share a baseline */}
              <span className="chip-text">
                {item.label}
                <span className="chip-count">{item.count}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
