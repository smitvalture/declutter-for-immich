import type { Store } from './db.ts';
import { LEARNABLE } from './flagger.ts';
import { localClock } from './schedule.ts';

const DAY = 86_400_000;
// Calendar arithmetic on YYYY-MM-DD dates (as UTC midnights, so no DST surprises).
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const mondayOf = (date: string) => addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));

/** Space freed per week (Monday start, in `tz`), the last `weeks` weeks, oldest first. */
export function weeklyFreed(deletions: { at: string; sizeBytes: number }[], now: Date, tz: string, weeks = 12) {
  const last = mondayOf(localClock(now, tz).date);
  const out = Array.from({ length: weeks }, (_, i) => ({ week: addDays(last, (i - weeks + 1) * 7), bytes: 0 }));
  const byWeek = new Map(out.map((w) => [w.week, w]));
  for (const d of deletions) {
    const w = byWeek.get(mondayOf(localClock(new Date(d.at), tz).date));
    if (w) w.bytes += d.sizeBytes;
  }
  return out;
}

export function progress(store: Store, now: Date, tz: string) {
  const { deleted, kept, later, freedBytes } = store.stats(now);
  const th = store.thresholds();
  const reasons = store.reasonCounts().map(({ reason, suggestions }) => {
    const ds = store.decisionsFor(reason, { all: true }); // history; learning uses only post-reset ones
    const keepRate = ds.length ? ds.filter((d) => d.action === 'keep').length / ds.length : null;
    const l = LEARNABLE[reason];
    return { reason, suggestions, decisions: ds.length, keepRate,
      ...(l && { threshold: th[reason] ?? l.def, defaultThreshold: l.def, learned: reason in th }) };
  });
  return { weeks: weeklyFreed(store.deletions(), now, tz), totals: { deleted, kept, later, freedBytes }, reasons };
}
