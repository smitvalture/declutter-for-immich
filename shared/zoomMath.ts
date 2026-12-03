// Pure helpers for zoom and swipe, kept out of the components so they can be tested.

export const MIN_SCALE = 1;
export const MAX_SCALE = 5;

type Box = { w: number; h: number };

export const clampScale = (s: number) => { 'worklet'; return Math.min(MAX_SCALE, Math.max(MIN_SCALE, s)); };

/** Keep a zoomed photo covering its box: the pan can't reveal empty space past the edges. */
export function clampPan(scale: number, x: number, y: number, box: Box): { x: number; y: number } {
  'worklet'; // also runs in the app's gesture handlers (UI thread); a plain string elsewhere
  const mx = ((scale - 1) * box.w) / 2, my = ((scale - 1) * box.h) / 2;
  const c = (v: number, m: number) => Math.min(m, Math.max(-m, v)) + 0; // + 0 turns -0 into 0
  return { x: c(x, mx), y: c(y, my) };
}

const SIDE = 0.3; // fraction of card width for delete/keep
const UP = 0.25; // fraction of card height for "decide later"

/** What a finished drag means: left delete, right keep, up later, anything else nothing. */
export function swipeVerdict(dx: number, dy: number, card: Box): 'delete' | 'keep' | 'later' | null {
  'worklet';
  if (Math.abs(dy) > Math.abs(dx)) return dy <= -UP * card.h ? 'later' : null;
  if (dx <= -SIDE * card.w) return 'delete';
  if (dx >= SIDE * card.w) return 'keep';
  return null;
}

// After swipeVerdict: the app's worklet build turns functions into constants, which aren't hoisted.
/** A finished drag decides nothing if two fingers were ever down during it, or while zoomed (C1). */
export function releaseVerdict(o: { mx: number; my: number; card: Box; sawMultiTouch: boolean; zoomed: boolean }) {
  'worklet';
  return o.sawMultiTouch || o.zoomed ? null : swipeVerdict(o.mx, o.my, o.card);
}

/**
 * Pan limits for a photo lifted over the whole screen (double-tap / wheel zoom): the scaled photo, centred on its card,
 * may move until its edges meet the screen's edges — bigger than the screen: no gap; smaller: never off screen.
 */
export function clampPanView(scale: number, x: number, y: number, card: Box & { left: number; top: number }, view: Box): { x: number; y: number } {
  const axis = (v: number, start: number, size: number, viewSize: number) => {
    const half = (scale * size) / 2, centre = start + size / 2;
    const a = half - centre, b = viewSize - half - centre; // edge flush with 0, edge flush with the screen's end
    return Math.min(Math.max(a, b), Math.max(Math.min(a, b), v)) + 0;
  };
  return { x: axis(x, card.left, card.w, view.w), y: axis(y, card.top, card.h, view.h) };
}
