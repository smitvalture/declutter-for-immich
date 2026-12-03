// Keeps the home-screen widget's numbers current. The widget can't fetch anything itself: the app hands it
// /api/stats whenever it has fresh numbers (Review tab, background reminder check).
import { fmtFreed } from '../../../shared/queue.ts';
import Waiting from '../widgets/waiting';

export function showStats(s: { cards: number; freedBytes: number }): void {
  try {
    Waiting.updateSnapshot({ cards: s.cards, freed: s.freedBytes > 0 ? fmtFreed(s.freedBytes) : '' });
  } catch {} // no widget support on this build (web, an older install): nothing to update
}
