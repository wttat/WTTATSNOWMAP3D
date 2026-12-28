import type { SkiLift } from './types/resort';

/** True for lifts people can ride: the data pipeline only writes `status` for lifts that are not running. */
export function isLiftOperating(lift: Pick<SkiLift, 'status'>): boolean {
  return lift.status === undefined;
}

/** Short tag for a lift that is not running, or null when it operates. */
export function getLiftStatusLabel(lift: Pick<SkiLift, 'status'>): string | null {
  switch (lift.status) {
    case undefined:
      return null;
    case 'proposed':
    case 'planned':
      return '规划中';
    case 'construction':
      return '在建';
    default:
      return '停用';
  }
}
