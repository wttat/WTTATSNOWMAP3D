import type { ProfilePoint } from '../types/resort';

export interface ProfileFlythroughController {
  scrubDistance: (profile: ProfilePoint[], distM: number | null) => void;
  startFlythrough: (
    profile: ProfilePoint[],
    startDistM: number,
    onTick: (distM: number) => void,
    onStop: () => void
  ) => void;
  stopFlythrough: () => void;
}

let activeController: ProfileFlythroughController | null = null;

export function registerProfileFlythroughController(
  ctrl: ProfileFlythroughController | null
): void {
  activeController = ctrl;
}

export function scrubProfileDistance(profile: ProfilePoint[], distM: number | null): void {
  activeController?.scrubDistance(profile, distM);
}

export function startProfileFlythrough(
  profile: ProfilePoint[],
  startDistM: number,
  onTick: (distM: number) => void,
  onStop: () => void
): void {
  activeController?.startFlythrough(profile, startDistM, onTick, onStop);
}

export function stopProfileFlythrough(): void {
  activeController?.stopFlythrough();
}
