import { useSkiMapStore } from '../store/useSkiMapStore';
import type { DifficultyFilter } from '../types/resort';

export function DifficultyFilterBar() {
  const resortData = useSkiMapStore((s) => s.resortData);
  const difficultyFilter = useSkiMapStore((s) => s.difficultyFilter);
  const setDifficultyFilter = useSkiMapStore((s) => s.setDifficultyFilter);

  if (!resortData) return null;

  const counts = {
    all: resortData.runs.length,
    beginner: resortData.runs.filter((r) => r.difficulty === 'novice' || r.difficulty === 'easy').length,
    intermediate: resortData.runs.filter((r) => r.difficulty === 'intermediate').length,
    advanced: resortData.runs.filter((r) => r.difficulty === 'advanced').length,
    expert: resortData.runs.filter((r) => r.difficulty === 'expert').length,
    lit: resortData.runs.filter((r) => r.isLit).length,
  };

  const items: { id: DifficultyFilter; label: string; dot?: string; count: number }[] = [
    { id: 'all', label: '全部雪道', count: counts.all },
    { id: 'beginner', label: '初级', dot: '#22c55e', count: counts.beginner },
    { id: 'intermediate', label: '中级', dot: '#2563eb', count: counts.intermediate },
    { id: 'advanced', label: '高级', dot: '#18181b', count: counts.advanced },
  ];

  if (counts.expert > 0) {
    items.push({ id: 'expert', label: '专家', dot: '#7c3aed', count: counts.expert });
  }

  if (counts.lit > 0) {
    items.push({ id: 'lit', label: '夜场', dot: '#facc15', count: counts.lit });
  }

  return (
    <div className="filter-bar lg-surface" role="group" aria-label="按雪道难度筛选">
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
            <span>{item.label}</span>
            <span className="chip-count">{item.count}</span>
          </button>
        );
      })}
    </div>
  );
}
