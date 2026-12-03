import { fmtBytes } from './queue.ts';

// What each learnable cut-off means, in words.
const CUT: Record<string, (t: number) => string> = {
  blurry: (t) => `sharpness below ${t.toFixed(1)}`,
  dark_video: (t) => `brightness below ${Math.round(t)}`,
  dark_photo: (t) => `brightness below ${Math.round(t)}`,
  big_video: (t) => `${fmtBytes(t)} or bigger`,
  burst: (t) => `shots at least ${Math.round((1 - (t - 1) / 64) * 100)}% alike`,
};

/** A category's cut-off in words, or null for categories that don't learn one. */
export const cutText = (reason: string, threshold: number): string | null => CUT[reason]?.(threshold) ?? null;
