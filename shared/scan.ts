import type { ScanProgress } from '../server/flagger.ts';
import type { ScanLog } from '../server/db.ts';

/** What Scan now can look for, as the chooser lists it. */
export const SCAN_GROUPS = [
  { key: 'dups', label: 'Duplicates', reasons: ['duplicate'] },
  { key: 'shots', label: 'Screenshots and WhatsApp files', reasons: ['screenshot', 'whatsapp'] },
  { key: 'receipts', label: 'Old receipts', reasons: ['old_receipt'] },
  { key: 'saves', label: 'App saves (Snapchat, Instagram, Facebook)', reasons: ['social'] },
  { key: 'collages', label: 'Collages and frames', reasons: ['collage'] },
  { key: 'short', label: 'Very short videos', reasons: ['short_video'] },
  { key: 'big', label: 'Big videos', reasons: ['big_video'] },
  { key: 'bursts', label: 'Bursts', reasons: ['burst'] },
  { key: 'memes', label: 'Greeting cards and memes', reasons: ['meme'] },
  { key: 'docs', label: 'Documents and notes', reasons: ['document'] },
  { key: 'dark', label: 'Blurry, dark and accidental shots, dark videos', reasons: ['blurry', 'dark_photo', 'dark_video', 'accidental'] },
] as const;

/** The categories to send for the ticked groups; undefined when all are ticked (the normal full scan). */
export const onlyFor = (keys: readonly string[]): string[] | undefined =>
  SCAN_GROUPS.every((g) => keys.includes(g.key)) ? undefined : SCAN_GROUPS.filter((g) => keys.includes(g.key)).flatMap((g) => [...g.reasons]);

/** One row of the scan history: when, which scan and what it covered, the outcome, and the details. */
export function scanRow(e: ScanLog, title: (reason: string) => string, now = new Date()) {
  const start = new Date(e.startedAt), day = (d: Date) => d.toDateString();
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  const time = start.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const when = day(start) === day(now) ? `Today, ${time}` : day(start) === day(yesterday) ? `Yesterday, ${time}`
    : `${start.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}, ${time}`;
  const secs = Math.round((Date.parse(e.finishedAt) - start.getTime()) / 1000), mins = Math.round(secs / 60);
  const took = secs < 60 ? `${secs} s` : mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h ${mins % 60} min`;
  const breakdown = Object.entries(e.byReason).sort((a, b) => b[1] - a[1]).map(([r, n]) => `${title(r)} ${n.toLocaleString('en-IN')}`).join(', ');
  const outcome = e.error ? 'Stopped by an error' : e.skippedBusy ? 'Skipped: Immich was busy' : e.added ? `${e.added.toLocaleString('en-IN')} added` : 'Nothing new';
  const detail = [took, ...(e.error ? [e.error] : e.skippedBusy ? [] : [`found ${e.found.toLocaleString('en-IN')}`, ...(breakdown ? [breakdown] : [])])].join(' · ');
  return { when, what: `${e.trigger === 'daily' ? 'Daily scan' : 'Scan now'} · ${e.only ? e.only.map(title).join(', ') : 'everything'}`, outcome, detail };
}

/** Every step of the scan, ticked off as it goes. */
export const checklist = (p: ScanProgress): { label: string; state: 'done' | 'now' | 'todo' }[] =>
  (p.labels ?? [p.label]).map((label, i, all) => ({
    label, state: all.length === 1 || i + 1 === p.step ? 'now' : i + 1 < p.step ? 'done' : 'todo',
  }));

/** How full the bar is, 0–1: whole steps done, plus how far through the current one. */
export const scanShare = (p: ScanProgress): number => (p.step - 1 + (p.total ? p.done / p.total : 0)) / p.steps;

const n = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** What the "Scan now" button reports. */
export function scanText(status: number, body: { skippedBusy?: boolean; added?: number; error?: string }): string {
  if (status === 409) return 'A scan is already running. Check back in a few minutes.';
  if (status !== 200) return 'Couldn’t scan right now. Try again later.';
  if (body.skippedBusy) return 'Immich is still processing new photos. Try again when it’s done.';
  return body.added ? `Scan done: ${n(body.added, 'new suggestion')} added.` : 'Scan done. Nothing new to suggest.';
}
