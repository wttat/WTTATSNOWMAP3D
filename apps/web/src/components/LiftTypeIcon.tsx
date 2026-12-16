import type { LiftType } from '../types/resort';

interface LiftTypeIconProps {
  type: LiftType;
  size?: number;
}

/**
 * Distinct vector glyphs so gondola cabins, open chairlifts, mixed lifts,
 * and magic carpets are immediately recognizable across badges, lists, and legends.
 */
export function LiftTypeIcon({ type, size = 13 }: LiftTypeIconProps) {
  if (type === 'gondola') {
    // Enclosed cabin with panoramic window hanging from overhead cable
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M1.5 3.5L14.5 2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <path d="M8 2.8V5.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <rect x="3" y="5.5" width="10" height="8.5" rx="2.2" fill="currentColor" fillOpacity="0.22" stroke="currentColor" strokeWidth="1.5" />
        <path d="M3.5 9.8H12.5" stroke="currentColor" strokeWidth="1.4" />
        <path d="M8 5.8V9.8" stroke="currentColor" strokeWidth="1.2" />
      </svg>
    );
  }

  if (type === 'chair_lift') {
    // Open L-shaped hanging chair bench with backrest & footrest
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M1.5 3.5L14.5 2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <path d="M7.5 2.9V7.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <path d="M4.5 7.2V11.2H11.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M11.2 11.2V13.8H12.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }

  if (type === 'mixed_lift') {
    // Alternating enclosed cabin + open chair on the same cable
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M1.5 3.5L14.5 2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <path d="M4.8 3.1V6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        <rect x="2" y="6" width="5.5" height="6.2" rx="1.4" fill="currentColor" fillOpacity="0.25" stroke="currentColor" strokeWidth="1.4" />
        <path d="M11.2 2.4V7.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        <path d="M9.8 7.2V11.5H14" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }

  if (type === 'magic_carpet') {
    // Sloped conveyor belt with upward travel arrow
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M2.5 12.5L13.5 6" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
        <path d="M4 7.5L10.5 3.7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        <path d="M8.5 3.3L10.9 3.5L9.9 5.7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }

  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M1.5 3.5L14.5 2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <path d="M8 2.8V6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <rect x="3.5" y="6" width="9" height="7.5" rx="2" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}
