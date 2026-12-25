import type { DifficultyFilter, DifficultyLevel, LiftType, SkiRun } from '../types/resort';

export const DIFFICULTY_META: Record<
  DifficultyLevel,
  { label: string; short: string; hex: string; borderHex: string; order: number }
> = {
  novice: { label: '新手道', short: '新手', hex: '#10b981', borderHex: '#a7f3d0', order: 0 },
  easy: { label: '初级道', short: '初级', hex: '#22c55e', borderHex: '#bbf7d0', order: 1 },
  intermediate: { label: '中级道', short: '中级', hex: '#2563eb', borderHex: '#bfdbfe', order: 2 },
  advanced: { label: '高级道', short: '高级', hex: '#18181b', borderHex: '#f8fafc', order: 3 },
  expert: { label: '专家道', short: '专家', hex: '#7c3aed', borderHex: '#ede9fe', order: 4 },
};

export interface LiftTypeMeta {
  label: string;
  short: string;
  hex: string;
  badgeBg: string;
}

export const LIFT_TYPE_META: Record<string, LiftTypeMeta> = {
  gondola: { label: '高速箱式缆车', short: '吊厢', hex: '#ef4444', badgeBg: '#dc2626' },
  mixed_lift: { label: '箱椅混合缆车', short: '箱椅', hex: '#f59e0b', badgeBg: '#d97706' },
  chair_lift: { label: '高速吊椅缆车', short: '吊椅', hex: '#06b6d4', badgeBg: '#0891b2' },
  magic_carpet: { label: '魔毯', short: '魔毯', hex: '#8b5cf6', badgeBg: '#7c3aed' },
};

const SURFACE_TOW_TYPES = new Set(['platter', 'rope_tow', 't-bar', 'j-bar', 'drag_lift']);

export function isSurfaceLiftType(type: LiftType): boolean {
  return type === 'magic_carpet' || SURFACE_TOW_TYPES.has(type);
}

export function getLiftMeta(type: LiftType): LiftTypeMeta {
  if (SURFACE_TOW_TYPES.has(type)) {
    return { label: '地面拖牵', short: '拖牵', hex: '#8b5cf6', badgeBg: '#7c3aed' };
  }
  return LIFT_TYPE_META[type] ?? { label: '索道', short: '索道', hex: '#f59e0b', badgeBg: '#d97706' };
}

/**
 * Continuous slope angle (degrees) -> RGB in [0, 1] for 3D ribbon vertex coloring and SVG profile gradients.
 * <8° green -> 14° sky blue -> 21° amber -> 28° orange -> 35°+ crimson-purple
 */
const SLOPE_STOPS: [number, [number, number, number]][] = [
  [0, [34, 197, 94]],
  [9, [16, 185, 129]],
  [15, [14, 165, 233]],
  [21, [250, 204, 21]],
  [27, [249, 115, 22]],
  [33, [225, 29, 72]],
  [42, [147, 51, 234]],
];

export function slopeDegToRgb255(slopeDeg: number): [number, number, number] {
  const clamped = Math.max(0, Math.min(45, slopeDeg));
  for (let i = 0; i < SLOPE_STOPS.length - 1; i++) {
    const [d0, c0] = SLOPE_STOPS[i];
    const [d1, c1] = SLOPE_STOPS[i + 1];
    if (clamped >= d0 && clamped <= d1) {
      const t = (clamped - d0) / (d1 - d0);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * t),
        Math.round(c0[1] + (c1[1] - c0[1]) * t),
        Math.round(c0[2] + (c1[2] - c0[2]) * t),
      ];
    }
  }
  return SLOPE_STOPS[SLOPE_STOPS.length - 1][1];
}

export function slopeDegToHex(slopeDeg: number): string {
  const [r, g, b] = slopeDegToRgb255(slopeDeg);
  return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
}

export function getSlopeAccentColor(slopeHex: string): string {
  return `color-mix(in srgb, ${slopeHex} 40%, var(--text-primary))`;
}

export function slopeDegToRgbUnit(slopeDeg: number): [number, number, number] {
  const [r, g, b] = slopeDegToRgb255(slopeDeg);
  return [r / 255, g / 255, b / 255];
}

export function hexToRgbUnit(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function matchesDifficultyFilter(run: SkiRun, filter: DifficultyFilter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'beginner':
      return run.difficulty === 'novice' || run.difficulty === 'easy';
    case 'intermediate':
      return run.difficulty === 'intermediate';
    case 'advanced':
      return run.difficulty === 'advanced';
    case 'expert':
      return run.difficulty === 'expert';
    case 'lit':
      return run.isLit;
  }
}
