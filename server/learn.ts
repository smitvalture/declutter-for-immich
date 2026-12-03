// Learning from swipes: if Smit keeps most of a reason's suggestions, flag only the clearer cases.
type Decision = { score: number; action: 'delete' | 'keep' };
export const MIN_DECISIONS = 20;
export const KEEP_RATE = 0.7;

/**
 * 'below': flagged when score < threshold (blur sharpness, dark brightness, burst distance).
 * 'above': flagged when score ≥ threshold (big video size).
 * Returns a stricter threshold, or null to leave it. Never looser than the default.
 */
export function learnedThreshold(ds: Decision[], direction: 'below' | 'above', current: number, def: number): number | null {
  if (ds.length < MIN_DECISIONS) return null;
  const kept = ds.filter((d) => d.action === 'keep').length;
  if (kept / ds.length < KEEP_RATE) return null;
  const scores = [...new Set(ds.map((d) => d.score))].sort((a, b) => a - b);
  const deleteRate = (inside: Decision[]) => inside.length ? inside.filter((d) => d.action === 'delete').length / inside.length : 0;
  let best: number | null = null;
  if (direction === 'below') {
    // Largest cut t where the photos flagged (score < t) were mostly deleted.
    for (const t of scores) if (deleteRate(ds.filter((d) => d.score < t)) >= KEEP_RATE) best = t;
    if (best === null || best >= Math.min(current, def)) return null;
  } else {
    // Smallest cut t where the items flagged (score ≥ t) were mostly deleted.
    for (const t of [...scores].reverse()) if (deleteRate(ds.filter((d) => d.score >= t)) >= KEEP_RATE) best = t;
    if (best === null || best <= Math.max(current, def)) return null;
  }
  return best;
}
