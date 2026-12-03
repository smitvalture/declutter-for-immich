import { releaseVerdict } from '../../shared/zoomMath.ts';

// Vibration feedback. Chrome on Android only; elsewhere (iPhone, Firefox) it silently does nothing.
export type Verdict = 'delete' | 'keep' | 'later'; // same union as SwipeCard's; kept here so tests import no .tsx

export function tick(ms = 15): void {
  try { (globalThis.navigator as Navigator | undefined)?.vibrate?.(ms); } catch { /* unsupported */ }
}

/** True when a drag moves into or out of a decide zone (so the finger feels the line). */
export const crossed = (prev: Verdict | null, next: Verdict | null): boolean => prev !== next;

/** What letting go right now would decide — the line the vibration tick marks. Never anything while zoomed. */
export const zoneOf = (mx: number, my: number, card: { w: number; h: number }, zoomed: boolean): Verdict | null =>
  releaseVerdict({ mx, my, card, sawMultiTouch: false, zoomed }) as Verdict | null;
